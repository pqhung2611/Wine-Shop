"""Staff admin CRUD: products (+variants/images), masterdata, recipes.

All endpoints require IsStaff (except the public recipe list) and use the
ApiResponse envelope. Deletes are soft (deleted_at/deleted_by + is_active
off where the model has it); rows are never hard-deleted here.

Product payloads accept nested ``variants[]`` / ``images[]`` upserts:
an item with ``id`` updates that row (it must belong to the product),
without ``id`` it creates one, and ``{"id": .., "deleted": true}``
soft-deletes it. ``variants[]`` is the full variant list when present:
existing variants omitted from it are soft-deleted (the admin form
removes a variant by dropping its row). ``images[]`` is upsert-only;
delete images via DELETE admin/product-images/<id>/.
"""

import io
import re
from decimal import Decimal, InvalidOperation

from django.core.validators import URLValidator, validate_email
from django.core.exceptions import ValidationError as DjangoValidationError
from django.db import transaction
from django.db.models import Min, Prefetch, Q
from django.shortcuts import get_object_or_404
from django.utils import timezone
from django.utils.text import slugify as django_slugify
from rest_framework import serializers, status
from rest_framework.parsers import FormParser, JSONParser, MultiPartParser
from rest_framework.permissions import AllowAny
from drf_spectacular.utils import extend_schema
from rest_framework.views import APIView

from api.serializers import (
    AdminProductSerializer, BrandSerializer, CategorySerializer,
    ProductImageSerializer, RecipeSerializer, SupplierSerializer,
    UnitSerializer, WarehouseSerializer,
)
from api import querying
from api.views import (
    PRODUCT_SORTS, apply_category_filter, audit, paginate,
    variant_prefetches,
)
from apps.catalog.models import (
    Brand, Category, Country, Product, ProductImage, ProductStatus,
    ProductVariant, Recipe, Unit,
)
from apps.purchase.models import Supplier, SupplierType
from apps.staff.models import Staff
from apps.combo.models import ComboItem
from apps.warehouse.models import Warehouse, WarehouseInventory
from shared.permissions.permissions import IsStaff
from shared.responses.responses import ApiResponse

MAX_IMAGE_BYTES = 5 * 1024 * 1024
IMAGE_FORMATS = {".jpg": "JPEG", ".jpeg": "JPEG", ".png": "PNG",
                 ".webp": "WEBP"}


# ---------------------------------------------------------------------------
# Small parsing / validation helpers
# ---------------------------------------------------------------------------
def slugify_vi(value):
    value = (value or "").replace("đ", "d").replace("Đ", "D")
    return django_slugify(value)


def _errors(**kwargs):
    return {k: v for k, v in kwargs.items() if v}


def parse_bool(value, field, errors):
    if isinstance(value, bool):
        return value
    if isinstance(value, (int, float)) and value in (0, 1):
        return bool(value)
    if isinstance(value, str) and value.strip().lower() in (
            "true", "1", "yes", "on", "false", "0", "no", "off", ""):
        return value.strip().lower() in ("true", "1", "yes", "on")
    errors[field] = "Must be a boolean."
    return None


def parse_int(value, field, errors, minimum=None):
    if value in (None, ""):
        return None
    try:
        parsed = int(value)
    except (TypeError, ValueError):
        errors[field] = "Must be an integer."
        return None
    if isinstance(value, float) and not value.is_integer():
        errors[field] = "Must be an integer."
        return None
    if minimum is not None and parsed < minimum:
        errors[field] = f"Must be >= {minimum}."
        return None
    return parsed


def parse_decimal(value, field, errors, minimum=Decimal("0")):
    if value in (None, ""):
        return None
    try:
        parsed = Decimal(str(value))
    except (InvalidOperation, ValueError):
        errors[field] = "Must be a number."
        return None
    if minimum is not None and parsed < minimum:
        errors[field] = f"Must be >= {minimum}."
        return None
    return parsed


def clean_str(value, field, errors, max_length=None, required=False):
    if value is None:
        value = ""
    if not isinstance(value, str):
        value = str(value)
    value = value.strip()
    if required and not value:
        errors[field] = "This field is required."
    if max_length and len(value) > max_length:
        errors[field] = f"Must be at most {max_length} characters."
    return value


def check_unique(model, field, value, errors, exclude_pk=None):
    """Case-insensitive duplicate check incl. soft-deleted rows (the DB
    unique constraint covers those too, so resurrecting a code/slug of a
    deleted row must be rejected with a clean 400, not an IntegrityError).
    """
    if not value:
        return
    qs = model.objects.filter(**{f"{field}__iexact": value})
    if exclude_pk:
        qs = qs.exclude(pk=exclude_pk)
    if qs.exists():
        errors[field] = f"Already exists: {value}"


def soft_delete(obj, user):
    obj.deleted_at = timezone.now()
    if getattr(user, "pk", None):
        obj.deleted_by = user
        obj.updated_by = user
    fields = ["deleted_at", "deleted_by", "updated_by", "updated_at"]
    if hasattr(obj, "is_active"):
        obj.is_active = False
        fields.append("is_active")
    obj.save(update_fields=fields)


def validate_image_upload(uploaded, field="image"):
    """jpg/png/webp only, <= 5MB, and the bytes must really be that image
    format (extension/content-type alone are client-controlled)."""
    if uploaded is None:
        raise serializers.ValidationError({field: "This field is required."})
    name = (getattr(uploaded, "name", "") or "").lower()
    ext = "." + name.rsplit(".", 1)[-1] if "." in name else ""
    if ext not in IMAGE_FORMATS:
        raise serializers.ValidationError(
            {field: "Only .jpg, .jpeg, .png or .webp images are allowed."})
    if uploaded.size > MAX_IMAGE_BYTES:
        raise serializers.ValidationError(
            {field: "Image must be at most 5MB."})
    try:
        from PIL import Image
        uploaded.seek(0)
        with Image.open(io.BytesIO(uploaded.read())) as img:
            img.verify()
            detected = img.format
    except Exception:
        raise serializers.ValidationError(
            {field: "File is not a valid image."})
    finally:
        try:
            uploaded.seek(0)
        except Exception:
            pass
    if detected != IMAGE_FORMATS[ext]:
        raise serializers.ValidationError(
            {field: "Image content does not match its extension."})
    return uploaded


def valid_image_url(value):
    """Absolute http(s) URL or a site-relative path (e.g. /media/...)."""
    if value.startswith("/") and not value.startswith("//"):
        return True
    try:
        URLValidator(schemes=["http", "https"])(value)
        return True
    except DjangoValidationError:
        return False


def _get_lookup(model, code, name):
    obj, _ = model.objects.get_or_create(
        code=code, defaults={"name": name, "is_active": True})
    return obj


# ---------------------------------------------------------------------------
# Products
# ---------------------------------------------------------------------------
def admin_products_queryset():
    variants = (
        ProductVariant.objects.filter(deleted_at__isnull=True)
        .select_related("unit", "status", "product")
        .prefetch_related(*variant_prefetches())
        .order_by("sort_order", "id"))
    return (
        Product.objects.filter(deleted_at__isnull=True)
        .select_related("category", "brand", "origin_country", "status")
        .prefetch_related(Prefetch("variants", queryset=variants))
        .order_by("sort_order", "-is_featured", "name", "id"))


def _resolve_fk(model, data, id_field, code_field, errors, required=False):
    """Resolve ``<x>_id`` or ``<x>_code`` to a live row; None if absent."""
    pk = data.get(id_field)
    code = data.get(code_field)
    if pk in (None, "") and not code:
        if required:
            errors[id_field] = "This field is required."
        return None
    qs = model.objects.filter(deleted_at__isnull=True)
    obj = None
    if pk not in (None, ""):
        obj = qs.filter(pk=pk).first() if str(pk).isdigit() else None
    elif code:
        obj = qs.filter(code=code).first()
    if obj is None:
        errors[id_field] = "Not found."
    return obj


def _auto_sku(product, volume_ml, taken):
    base = re.sub(r"[^A-Z0-9]+", "-", (product.code or "SKU").upper())
    base = base.strip("-") or "SKU"
    candidate = f"{base}-{volume_ml}" if volume_ml else base
    sku, suffix = candidate, 2
    while sku in taken or ProductVariant.objects.filter(
            sku__iexact=sku).exists():
        sku = f"{candidate}-{suffix}"
        suffix += 1
    taken.add(sku)
    return sku


def _save_variants(request, product, variants_data):
    if variants_data is None:
        return
    if not isinstance(variants_data, list):
        raise serializers.ValidationError(
            {"variants": "Must be a list."})
    errors = {}
    existing = {v.id: v for v in product.variants.filter(
        deleted_at__isnull=True)}
    taken_skus = set()
    seen_ids = set()
    new_ids = set()
    default_variant = None
    for index, item in enumerate(variants_data):
        prefix = f"variants[{index}]"
        if not isinstance(item, dict):
            errors[prefix] = "Must be an object."
            continue
        variant_id = item.get("id")
        variant = None
        if variant_id not in (None, ""):
            variant = existing.get(int(variant_id)) \
                if str(variant_id).isdigit() else None
            if variant is None:
                errors[f"{prefix}.id"] = "Variant does not belong to product."
                continue
            if variant.id in seen_ids:
                errors[f"{prefix}.id"] = "Duplicate variant in payload."
                continue
            seen_ids.add(variant.id)
        if item.get("deleted") or item.get("_delete"):
            if variant is not None:
                soft_delete(variant, request.user)
            continue

        item_errors = {}
        values = {}
        if "sku" in item:
            values["sku"] = clean_str(item.get("sku"), "sku", item_errors,
                                      max_length=50)
        volume = item.get("volume_ml", item.get("volume"))
        if "volume_ml" in item or "volume" in item:
            values["volume_ml"] = parse_int(volume, "volume_ml", item_errors,
                                            minimum=1)
        for field, aliases in (
                ("sale_price", ("sale_price", "price")),
                ("cost_price", ("cost_price", "cost")),
                ("compare_price", ("compare_price",))):
            for alias in aliases:
                if alias in item:
                    values[field] = parse_decimal(item[alias], field,
                                                  item_errors)
                    break
        if "barcode" in item:
            values["barcode"] = clean_str(item.get("barcode"), "barcode",
                                          item_errors, max_length=100) or None
        if "weight_gram" in item:
            values["weight_gram"] = parse_int(item["weight_gram"],
                                              "weight_gram", item_errors,
                                              minimum=0)
        if "stock_alert" in item:
            values["stock_alert"] = parse_int(item["stock_alert"],
                                              "stock_alert", item_errors,
                                              minimum=0) or 0
        for field in ("is_active", "is_default", "is_track_inventory"):
            if field in item:
                values[field] = parse_bool(item[field], field, item_errors)
        if product.is_bundle:
            values["is_track_inventory"] = False
        sort_value = item.get("sort_order", item.get("sort"))
        if "sort_order" in item or "sort" in item:
            values["sort_order"] = parse_int(sort_value, "sort_order",
                                             item_errors) or 0
        else:
            # Full-list payload: list position is the display order.
            values["sort_order"] = index
        if "unit_id" in item or "unit_code" in item:
            unit = _resolve_fk(Unit, item, "unit_id", "unit_code",
                               item_errors)
            values["unit"] = unit
        sku = values.get("sku", variant.sku if variant else "")
        if sku:
            if sku.lower() in {s.lower() for s in taken_skus}:
                item_errors["sku"] = "Duplicate SKU in payload."
            check_unique(ProductVariant, "sku", sku, item_errors,
                         exclude_pk=variant.pk if variant else None)
            taken_skus.add(sku)
        if item_errors:
            errors.update({f"{prefix}.{k}": v
                           for k, v in item_errors.items()})
            continue

        if variant is None:
            if not values.get("sku"):
                values["sku"] = _auto_sku(product, values.get("volume_ml"),
                                          taken_skus)
            values.setdefault("sort_order", index)
            values.setdefault("is_active", True)
            if "unit" not in values:
                values["unit"] = Unit.objects.filter(
                    code="BOTTLE", deleted_at__isnull=True).first()
            variant = ProductVariant(
                product=product,
                status=_get_lookup(ProductStatus, "ACTIVE", "Đang bán"),
                created_by=request.user, updated_by=request.user, **values)
            variant.save()
            existing[variant.id] = variant
            new_ids.add(variant.id)
        else:
            if not values.get("sku", variant.sku):
                values["sku"] = _auto_sku(
                    product,
                    values.get("volume_ml", variant.volume_ml), taken_skus)
            for field, value in values.items():
                setattr(variant, field, value)
            variant.updated_by = request.user
            variant.save()
        if variant.is_default:
            default_variant = variant
    if errors:
        raise serializers.ValidationError(errors)
    # Full-sync: variants omitted from the payload are soft-deleted.
    kept_ids = seen_ids | new_ids
    for variant in list(existing.values()):
        if variant.id not in kept_ids and variant.deleted_at is None:
            soft_delete(variant, request.user)
    remaining = product.variants.filter(deleted_at__isnull=True) \
        .order_by("sort_order", "id")
    if default_variant is not None and default_variant.deleted_at is None:
        remaining.exclude(pk=default_variant.pk).update(is_default=False)
    elif remaining.exists() and not remaining.filter(
            is_default=True).exists():
        first = remaining.first()
        first.is_default = True
        first.save(update_fields=["is_default", "updated_at"])


def _default_variant(product):
    variants = product.variants.filter(deleted_at__isnull=True)
    return (variants.filter(is_default=True).first()
            or variants.filter(is_active=True)
            .order_by("sort_order", "id").first()
            or variants.order_by("sort_order", "id").first())


def _save_images(request, product, images_data):
    if images_data is None:
        return
    if not isinstance(images_data, list):
        raise serializers.ValidationError({"images": "Must be a list."})
    errors = {}
    existing = {img.id: img for img in ProductImage.objects.filter(
        product_variant__product=product, deleted_at__isnull=True)}
    thumbnail = None
    for index, item in enumerate(images_data):
        prefix = f"images[{index}]"
        if not isinstance(item, dict):
            errors[prefix] = "Must be an object."
            continue
        image_id = item.get("id")
        image = None
        if image_id not in (None, ""):
            image = existing.get(int(image_id)) \
                if str(image_id).isdigit() else None
            if image is None:
                errors[f"{prefix}.id"] = "Image does not belong to product."
                continue
        if item.get("deleted") or item.get("_delete"):
            if image is not None:
                soft_delete(image, request.user)
            continue
        item_errors = {}
        values = {}
        url = item.get("image_url", item.get("url"))
        if "image_url" in item or "url" in item:
            values["image_url"] = clean_str(url, "image_url", item_errors)
            if values["image_url"] and not valid_image_url(
                    values["image_url"]):
                item_errors["image_url"] = "Enter a valid URL."
        for field in ("title", "alt_text", "caption"):
            if field in item:
                values[field] = clean_str(
                    item[field], field, item_errors,
                    max_length=255 if field != "caption" else None) or None
        order_value = item.get("display_order", item.get("sort_order"))
        if "display_order" in item or "sort_order" in item:
            values["display_order"] = parse_int(
                order_value, "display_order", item_errors, minimum=0) or 0
        if "is_thumbnail" in item:
            values["is_thumbnail"] = parse_bool(item["is_thumbnail"],
                                                "is_thumbnail", item_errors)
        variant_id = item.get("product_variant_id", item.get("variant_id"))
        if variant_id not in (None, ""):
            variant = product.variants.filter(
                pk=variant_id, deleted_at__isnull=True).first() \
                if str(variant_id).isdigit() else None
            if variant is None:
                item_errors["variant_id"] = \
                    "Variant does not belong to product."
            else:
                values["product_variant"] = variant
        if image is None and not values.get("image_url"):
            item_errors["image_url"] = \
                "image_url is required (or upload via /images/)."
        if item_errors:
            errors.update({f"{prefix}.{k}": v
                           for k, v in item_errors.items()})
            continue
        if image is None:
            variant = values.pop("product_variant", None) \
                or _default_variant(product)
            if variant is None:
                errors[f"{prefix}.variant_id"] = \
                    "Product has no variant to attach the image to."
                continue
            values.setdefault("display_order", index)
            image = ProductImage(product_variant=variant,
                                 created_by=request.user,
                                 updated_by=request.user, **values)
            image.save()
        else:
            for field, value in values.items():
                setattr(image, field, value)
            image.updated_by = request.user
            image.save()
        if image.is_thumbnail:
            thumbnail = image
    if errors:
        raise serializers.ValidationError(errors)
    if thumbnail is not None:
        ProductImage.objects.filter(
            product_variant__product=product, deleted_at__isnull=True,
        ).exclude(pk=thumbnail.pk).update(is_thumbnail=False)


def parse_components(raw, *, bundle_product=None, required=False):
    """Validate components[{variant_id, quantity}] -> [(variant, qty)].

    Accepts a list or a JSON string (multipart forms). Component
    variants must exist, must not themselves be bundles (no nesting),
    and must not belong to the bundle product itself.
    """
    import json as _json

    if raw in (None, ""):
        if required:
            raise serializers.ValidationError(
                {"components": "At least one component is required."})
        return None
    if isinstance(raw, str):
        try:
            raw = _json.loads(raw)
        except ValueError:
            raise serializers.ValidationError(
                {"components": "Must be a JSON list."})
    if not isinstance(raw, list) or (required and not raw):
        raise serializers.ValidationError(
            {"components": "Must be a non-empty list."})
    errors = {}
    parsed = []
    seen = set()
    for index, item in enumerate(raw):
        prefix = f"components[{index}]"
        if not isinstance(item, dict):
            errors[prefix] = "Must be an object."
            continue
        variant_id = (item.get("variant_id")
                      or item.get("product_variant_id")
                      or item.get("component_variant_id")
                      or item.get("id"))
        if variant_id in (None, "") or not str(variant_id).isdigit():
            errors[f"{prefix}.variant_id"] = "This field is required."
            continue
        variant_id = int(variant_id)
        if variant_id in seen:
            errors[f"{prefix}.variant_id"] = "Duplicate component."
            continue
        seen.add(variant_id)
        item_errors = {}
        quantity = parse_decimal(
            item.get("quantity", 1), "quantity", item_errors,
            minimum=Decimal("0.01"))
        if item_errors:
            errors.update({f"{prefix}.{k}": v
                           for k, v in item_errors.items()})
            continue
        variant = (ProductVariant.objects
                   .select_related("product")
                   .filter(pk=variant_id, deleted_at__isnull=True,
                           product__deleted_at__isnull=True).first())
        if variant is None:
            errors[f"{prefix}.variant_id"] = "Variant not found."
            continue
        if variant.product.is_bundle:
            errors[f"{prefix}.variant_id"] = \
                "Component cannot itself be a bundle."
            continue
        if bundle_product is not None and \
                variant.product_id == bundle_product.id:
            errors[f"{prefix}.variant_id"] = \
                "Bundle cannot contain its own variant."
            continue
        parsed.append((variant, quantity))
    if errors:
        raise serializers.ValidationError(errors)
    return parsed


def save_components(request, bundle_variant, components):
    """Full-replace ComboItems of a bundle variant (soft-delete rest)."""
    desired_ids = []
    for index, (component, quantity) in enumerate(components):
        desired_ids.append(component.id)
        ComboItem.objects.update_or_create(
            combo_variant=bundle_variant, component_variant=component,
            defaults={"quantity": quantity, "is_required": True,
                      "display_order": index + 1,
                      "deleted_at": None, "deleted_by": None,
                      "updated_by": request.user})
    ComboItem.objects.filter(
        combo_variant=bundle_variant, deleted_at__isnull=True,
    ).exclude(component_variant_id__in=desired_ids).update(
        deleted_at=timezone.now(), deleted_by=request.user)


def _save_product(request, product, data):
    creating = product is None
    errors = {}
    values = {}

    def present(*keys):
        return any(k in data for k in keys)

    if creating or present("name"):
        values["name"] = clean_str(data.get("name"), "name", errors,
                                   max_length=200, required=creating)
    if creating or present("slug"):
        slug = clean_str(data.get("slug"), "slug", errors, max_length=255)
        if not slug and values.get("name"):
            slug = slugify_vi(values["name"])
        values["slug"] = slug or None
    if creating or present("code"):
        code = clean_str(data.get("code"), "code", errors, max_length=30)
        if not code:
            base = re.sub(r"[^A-Z0-9]+", "-",
                          (values.get("slug") or "").upper()).strip("-")
            code = (base or "PRODUCT")[:30]
            candidate, suffix = code, 2
            while Product.objects.filter(code__iexact=candidate).exists():
                tail = f"-{suffix}"
                candidate = code[:30 - len(tail)] + tail
                suffix += 1
            code = candidate
        values["code"] = code
    check_unique(Product, "code", values.get("code"), errors,
                 exclude_pk=product.pk if product else None)
    check_unique(Product, "slug", values.get("slug"), errors,
                 exclude_pk=product.pk if product else None)

    if creating or present("category_id", "category_code"):
        category = _resolve_fk(Category, data, "category_id",
                               "category_code", errors, required=creating)
        if category:
            values["category"] = category
    if creating or present("brand_id", "brand_code"):
        brand = _resolve_fk(Brand, data, "brand_id", "brand_code", errors,
                            required=creating)
        if brand:
            values["brand"] = brand
    if present("origin_country_id", "origin_country_code"):
        if data.get("origin_country_id") in (None, "") and \
                not data.get("origin_country_code"):
            values["origin_country"] = None
        else:
            country = _resolve_fk(Country, data, "origin_country_id",
                                  "origin_country_code", errors)
            if country:
                values["origin_country"] = country
    if present("status_id", "status_code"):
        if data.get("status_id") in (None, "") and \
                not data.get("status_code"):
            values["status"] = None
        else:
            status_obj = _resolve_fk(ProductStatus, data, "status_id",
                                     "status_code", errors)
            if status_obj:
                values["status"] = status_obj
    for field in ("short_description", "description", "meta_description"):
        if present(field):
            values[field] = clean_str(data.get(field), field, errors) or None
    if present("meta_title"):
        values["meta_title"] = clean_str(data.get("meta_title"), "meta_title",
                                         errors, max_length=255) or None
    if present("alcohol_percentage"):
        alcohol = parse_decimal(data["alcohol_percentage"],
                                "alcohol_percentage", errors)
        if alcohol is not None and alcohol > 100:
            errors["alcohol_percentage"] = "Must be <= 100."
        values["alcohol_percentage"] = alcohol
    for field in ("is_featured", "is_active", "is_bundle"):
        if present(field):
            values[field] = parse_bool(data[field], field, errors)
    if present("sort_order", "sort"):
        values["sort_order"] = parse_int(
            data.get("sort_order", data.get("sort")), "sort_order",
            errors) or 0
    if errors:
        raise serializers.ValidationError(errors)

    with transaction.atomic():
        if creating:
            values.setdefault("status", _get_lookup(
                ProductStatus, "ACTIVE", "Đang bán"))
            values.setdefault("is_active", True)
            product = Product(created_by=request.user,
                              updated_by=request.user, **values)
            product.save()
        else:
            for field, value in values.items():
                setattr(product, field, value)
            product.updated_by = request.user
            product.save()
        # Combo/Gift Box category (or a components payload) implies a
        # bundle unless is_bundle was explicitly sent.
        category = values.get("category") or product.category
        if "is_bundle" not in values and (
                category.code in ("COMBO", "GIFT_BOX")
                or data.get("components")):
            product.is_bundle = True
            product.save(update_fields=["is_bundle", "updated_at"])
        _save_variants(request, product, data.get("variants"))
        _save_images(request, product, data.get("images"))
        if data.get("components") is not None:
            components = parse_components(
                data.get("components"), bundle_product=product,
                required=bool(product.is_bundle))
            if components is not None:
                bundle_variant = _default_variant(product)
                if bundle_variant is None:
                    raise serializers.ValidationError(
                        {"components":
                         "Product has no variant to attach components to."})
                if not product.is_bundle:
                    product.is_bundle = True
                    product.save(update_fields=["is_bundle", "updated_at"])
                save_components(request, bundle_variant, components)
        if product.is_bundle:
            product.variants.filter(deleted_at__isnull=True).update(
                is_track_inventory=False)
            WarehouseInventory.objects.filter(
                product_variant__product=product, quantity=0).delete()
    return product


def product_audit_snapshot(product):
    """Price/state snapshot for the audit trail (old_data/new_data)."""
    return {
        "code": product.code, "name": product.name,
        "is_active": product.is_active,
        "is_bundle": bool(getattr(product, "is_bundle", False)),
        "variants": [{
            "id": v.id, "sku": v.sku,
            "sale_price": str(v.sale_price)
            if v.sale_price is not None else None,
            "cost_price": str(v.cost_price)
            if v.cost_price is not None else None,
            "compare_price": str(v.compare_price)
            if v.compare_price is not None else None,
            "stock_alert": v.stock_alert, "is_active": v.is_active,
        } for v in product.variants.filter(
            deleted_at__isnull=True).order_by("sort_order", "id")],
    }


def price_changes(old_snapshot, new_snapshot):
    """[{sku, field, old, new}] for variant price edits in a PATCH."""
    old_by_sku = {v["sku"]: v for v in (old_snapshot or {}).get(
        "variants", [])}
    changes = []
    for variant in (new_snapshot or {}).get("variants", []):
        old = old_by_sku.get(variant["sku"])
        if old is None:
            continue
        for field in ("sale_price", "cost_price", "compare_price"):
            if old.get(field) != variant.get(field):
                changes.append({"sku": variant["sku"], "field": field,
                                "old": old.get(field),
                                "new": variant.get(field)})
    return changes


class AdminProductListCreateView(APIView):
    serializer_class = AdminProductSerializer
    permission_classes = [IsStaff]
    parser_classes = [JSONParser, MultiPartParser, FormParser]

    @extend_schema(operation_id="admin_products_list")
    def get(self, request):
        qs = admin_products_queryset()
        search = querying.search_term(request)
        if search:
            qs = qs.filter(Q(name__icontains=search)
                           | Q(code__icontains=search)
                           | Q(slug__icontains=search)
                           | Q(variants__sku__icontains=search)).distinct()
        qs = apply_category_filter(qs, request)
        brand = querying.param(request, "brand", "brand_id")
        if brand:
            qs = qs.filter(Q(brand__slug=brand) | Q(brand__code=brand)
                           | (Q(brand_id=brand)
                              if str(brand).isdigit() else Q()))
        for field in ("is_active", "is_featured", "is_bundle"):
            value = querying.bool_param(request, field)
            if value is not None:
                qs = qs.filter(**{field: value})
        status_code = querying.param(request, "status", "status_code")
        if status_code:
            qs = qs.filter(status__code=status_code.upper())
        qs = querying.apply_date_range(qs, request, "created_at")
        sort = querying.param(request, "sort", "ordering",
                              "order_by") or ""
        if "price" in sort:
            qs = qs.annotate(_min_price=Min(
                "variants__sale_price",
                filter=Q(variants__deleted_at__isnull=True)))
        qs = querying.apply_sort(
            qs, request, PRODUCT_SORTS,
            default=["sort_order", "-is_featured", "name", "id"])
        return paginate(request, self, qs, AdminProductSerializer)

    def post(self, request):
        product = _save_product(request, None, request.data)
        audit(request, "CATALOG", "products", product.id, "CREATE",
              product_audit_snapshot(product))
        product = admin_products_queryset().get(pk=product.pk)
        return ApiResponse.success(
            data=AdminProductSerializer(
                product, context={"request": request}).data,
            message="Product created.", status_code=status.HTTP_201_CREATED)


class AdminProductDetailView(APIView):
    serializer_class = AdminProductSerializer
    permission_classes = [IsStaff]
    parser_classes = [JSONParser, MultiPartParser, FormParser]

    def _product(self, pk):
        return get_object_or_404(admin_products_queryset(), pk=pk)

    @extend_schema(operation_id="admin_products_detail")
    def get(self, request, pk):
        return ApiResponse.success(data=AdminProductSerializer(
            self._product(pk), context={"request": request}).data)

    def patch(self, request, pk):
        product = get_object_or_404(
            Product.objects.filter(deleted_at__isnull=True), pk=pk)
        old_snapshot = product_audit_snapshot(product)
        product = _save_product(request, product, request.data)
        new_snapshot = product_audit_snapshot(product)
        new_snapshot["changed_fields"] = sorted(
            request.data.keys()) if hasattr(request.data, "keys") else []
        new_snapshot["price_changes"] = price_changes(
            old_snapshot, new_snapshot)
        audit(request, "CATALOG", "products", product.id, "UPDATE",
              new_snapshot, old_data=old_snapshot)
        return ApiResponse.success(
            data=AdminProductSerializer(
                self._product(pk), context={"request": request}).data,
            message="Product updated.")

    def delete(self, request, pk):
        product = get_object_or_404(
            Product.objects.filter(deleted_at__isnull=True), pk=pk)
        soft_delete(product, request.user)
        audit(request, "CATALOG", "products", product.id, "DELETE",
              {"code": product.code, "name": product.name})
        return ApiResponse.success(data=None, message="Product deleted.")


class AdminProductImageUploadView(APIView):
    serializer_class = ProductImageSerializer
    permission_classes = [IsStaff]
    parser_classes = [MultiPartParser, FormParser]

    def post(self, request, pk):
        product = get_object_or_404(
            Product.objects.filter(deleted_at__isnull=True), pk=pk)
        uploaded = validate_image_upload(
            request.FILES.get("image") or request.FILES.get("file"))
        errors = {}
        variant_id = request.data.get("variant_id") \
            or request.data.get("product_variant_id")
        variant = None
        if variant_id not in (None, ""):
            variant = product.variants.filter(
                pk=variant_id, deleted_at__isnull=True).first() \
                if str(variant_id).isdigit() else None
            if variant is None:
                errors["variant_id"] = "Variant does not belong to product."
        else:
            variant = _default_variant(product)
            if variant is None:
                errors["variant_id"] = \
                    "Product has no variant to attach the image to."
        is_thumbnail = False
        if "is_thumbnail" in request.data:
            is_thumbnail = parse_bool(request.data["is_thumbnail"],
                                      "is_thumbnail", errors)
        display_order = 0
        if "display_order" in request.data:
            display_order = parse_int(request.data["display_order"],
                                      "display_order", errors,
                                      minimum=0) or 0
        if errors:
            raise serializers.ValidationError(errors)
        with transaction.atomic():
            image = ProductImage.objects.create(
                product_variant=variant, image=uploaded, image_url="",
                title=clean_str(request.data.get("title"), "title", {})
                or product.name,
                alt_text=clean_str(request.data.get("alt_text"),
                                   "alt_text", {}) or product.name,
                caption=clean_str(request.data.get("caption"),
                                  "caption", {}) or None,
                display_order=display_order, is_thumbnail=is_thumbnail,
                created_by=request.user, updated_by=request.user)
            if is_thumbnail:
                ProductImage.objects.filter(
                    product_variant__product=product,
                    deleted_at__isnull=True,
                ).exclude(pk=image.pk).update(is_thumbnail=False)
        audit(request, "CATALOG", "product_images", image.id, "CREATE",
              {"product_id": product.id, "variant_id": variant.id})
        return ApiResponse.success(
            data=ProductImageSerializer(
                image, context={"request": request}).data,
            message="Image uploaded.", status_code=status.HTTP_201_CREATED)


class AdminProductImageDetailView(APIView):
    serializer_class = ProductImageSerializer
    permission_classes = [IsStaff]
    parser_classes = [JSONParser, MultiPartParser, FormParser]

    def _image(self, pk):
        return get_object_or_404(
            ProductImage.objects.select_related("product_variant",
                                                "image_type"),
            pk=pk, deleted_at__isnull=True)

    def get(self, request, pk):
        return ApiResponse.success(data=ProductImageSerializer(
            self._image(pk), context={"request": request}).data)

    def patch(self, request, pk):
        image = self._image(pk)
        data = request.data
        errors = {}
        values = {}
        uploaded = request.FILES.get("image") or request.FILES.get("file")
        if uploaded is not None:
            values["image"] = validate_image_upload(uploaded)
        if "image_url" in data or "url" in data:
            values["image_url"] = clean_str(
                data.get("image_url", data.get("url")), "image_url", errors)
            if values["image_url"] and not valid_image_url(
                    values["image_url"]):
                errors["image_url"] = "Enter a valid URL."
        for field in ("title", "alt_text", "caption"):
            if field in data:
                values[field] = clean_str(data[field], field, errors) or None
        if "display_order" in data or "sort_order" in data:
            values["display_order"] = parse_int(
                data.get("display_order", data.get("sort_order")),
                "display_order", errors, minimum=0) or 0
        if "is_thumbnail" in data:
            values["is_thumbnail"] = parse_bool(data["is_thumbnail"],
                                                "is_thumbnail", errors)
        variant_id = data.get("variant_id", data.get("product_variant_id"))
        if variant_id not in (None, ""):
            variant = ProductVariant.objects.filter(
                pk=variant_id, deleted_at__isnull=True).first() \
                if str(variant_id).isdigit() else None
            if variant is None:
                errors["variant_id"] = "Variant not found."
            elif image.product_variant_id and \
                    variant.product_id != image.product_variant.product_id:
                errors["variant_id"] = "Variant does not belong to product."
            else:
                values["product_variant"] = variant
        if errors:
            raise serializers.ValidationError(errors)
        with transaction.atomic():
            for field, value in values.items():
                setattr(image, field, value)
            image.updated_by = request.user
            image.save()
            if image.is_thumbnail and image.product_variant_id:
                ProductImage.objects.filter(
                    product_variant__product_id=
                    image.product_variant.product_id,
                    deleted_at__isnull=True,
                ).exclude(pk=image.pk).update(is_thumbnail=False)
        audit(request, "CATALOG", "product_images", image.id, "UPDATE", {})
        return ApiResponse.success(
            data=ProductImageSerializer(
                self._image(pk), context={"request": request}).data,
            message="Image updated.")

    def delete(self, request, pk):
        image = self._image(pk)
        soft_delete(image, request.user)
        audit(request, "CATALOG", "product_images", image.id, "DELETE", {})
        return ApiResponse.success(data=None, message="Image deleted.")


# ---------------------------------------------------------------------------
# Masterdata (categories / brands / units / warehouses / suppliers)
# ---------------------------------------------------------------------------
MASTERDATA = {
    "categories": {
        "model": Category, "serializer": CategorySerializer,
        "fields": ["parent_id", "code", "name", "slug", "description",
                   "image_url", "meta_title", "meta_description",
                   "sort_order", "is_active"],
        "required": ["code", "name"], "unique": ["code", "slug"],
        "search": ["code", "name", "slug"], "slug_from": "name",
        "order": ["sort_order", "id"],
    },
    "brands": {
        "model": Brand, "serializer": BrandSerializer,
        "fields": ["code", "name", "slug", "manufacturer_name",
                   "country_id", "website", "logo_url", "description",
                   "meta_title", "meta_description", "founded_year",
                   "is_featured", "is_active"],
        "required": ["code", "name"], "unique": ["code", "slug"],
        "search": ["code", "name", "slug"], "slug_from": "name",
        "order": ["name", "id"],
    },
    "units": {
        "model": Unit, "serializer": UnitSerializer,
        "fields": ["code", "name", "description", "sort_order",
                   "is_active"],
        "required": ["code", "name"], "unique": ["code"],
        "search": ["code", "name"], "order": ["sort_order", "id"],
    },
    "warehouses": {
        "model": Warehouse, "serializer": WarehouseSerializer,
        "fields": ["warehouse_code", "warehouse_name", "manager_staff_id",
                   "phone", "address", "description", "is_active"],
        "aliases": {"code": "warehouse_code", "name": "warehouse_name"},
        "required": ["warehouse_code", "warehouse_name"],
        "unique": ["warehouse_code"],
        "search": ["warehouse_code", "warehouse_name",
                   "manager_staff__full_name"],
        "order": ["warehouse_name", "id"],
    },
    "suppliers": {
        "model": Supplier, "serializer": SupplierSerializer,
        "fields": ["supplier_code", "supplier_name", "supplier_type_id",
                   "contact_name", "phone", "email", "address", "tax_code",
                   "note", "is_active"],
        "aliases": {"code": "supplier_code", "name": "supplier_name"},
        "required": ["supplier_code", "supplier_name"],
        "unique": ["supplier_code"],
        "search": ["supplier_code", "supplier_name", "phone", "email"],
        "order": ["supplier_name", "id"],
    },
}
MASTERDATA_ALIASES = {"category": "categories", "brand": "brands",
                      "unit": "units", "warehouse": "warehouses",
                      "supplier": "suppliers"}

# FK field -> (model, allow_null); validated for existence when set.
MASTERDATA_FKS = {
    "parent_id": (Category, True),
    "country_id": (Country, True),
    "manager_staff_id": (Staff, True),
    "supplier_type_id": (SupplierType, True),
}
MASTERDATA_INT_FIELDS = {"sort_order", "founded_year"}
MASTERDATA_BOOL_FIELDS = {"is_active", "is_featured"}


def _masterdata_config(kind):
    kind = MASTERDATA_ALIASES.get(kind, kind)
    config = MASTERDATA.get(kind)
    if config is None:
        raise serializers.ValidationError(
            {"kind": f"Unknown masterdata kind: {kind}"})
    return kind, config


def _save_masterdata(request, kind, config, obj, data):
    model = config["model"]
    creating = obj is None
    # Normalise aliases (code/name for warehouses/suppliers).
    data = dict(data)
    for alias, field in config.get("aliases", {}).items():
        if alias in data and field not in data:
            data[field] = data[alias]
    errors = {}
    values = {}
    for field in config["fields"]:
        if field not in data:
            continue
        raw = data[field]
        model_field = model._meta.get_field(
            field[:-3] if field.endswith("_id") else field)
        if field in MASTERDATA_FKS:
            fk_model, _ = MASTERDATA_FKS[field]
            if raw in (None, ""):
                values[field] = None
            elif not str(raw).isdigit() or not fk_model.objects.filter(
                    pk=raw, deleted_at__isnull=True).exists():
                errors[field] = "Not found."
            else:
                values[field] = int(raw)
        elif field in MASTERDATA_BOOL_FIELDS:
            values[field] = parse_bool(raw, field, errors)
        elif field in MASTERDATA_INT_FIELDS:
            parsed = parse_int(raw, field, errors)
            if field == "founded_year" and parsed is not None and \
                    not (0 <= parsed <= 2100):
                errors[field] = "Must be between 0 and 2100."
            values[field] = parsed if field == "founded_year" \
                else (parsed or 0)
        else:
            max_length = getattr(model_field, "max_length", None)
            values[field] = clean_str(raw, field, errors,
                                      max_length=max_length)
            if field in ("description", "image_url", "logo_url",
                         "meta_description", "manufacturer_name", "website",
                         "meta_title", "phone", "address", "contact_name",
                         "email", "tax_code", "note", "slug"):
                values[field] = values[field] or None
    # Slug auto-generation (categories require one at DB level).
    if config.get("slug_from") and not values.get("slug") and (
            creating or "slug" in data or "name" in data):
        name = values.get("name") or (obj.name if obj else "")
        values["slug"] = slugify_vi(name) or None
    for field in config["required"]:
        value = values.get(field, getattr(obj, field, None) if obj else None)
        if value in (None, ""):
            errors[field] = "This field is required."
    if kind == "categories" and not (
            values.get("slug") or (obj.slug if obj else None)):
        errors["slug"] = "This field is required."
    for field in config["unique"]:
        if field in values:
            check_unique(model, field, values[field], errors,
                         exclude_pk=obj.pk if obj else None)
    if values.get("email"):
        try:
            validate_email(values["email"])
        except DjangoValidationError:
            errors["email"] = "Enter a valid email address."
    if values.get("website"):
        try:
            URLValidator()(values["website"])
        except DjangoValidationError:
            errors["website"] = "Enter a valid URL."
    # Category parent: no self-reference / cycles.
    if kind == "categories" and values.get("parent_id"):
        parent_id = values["parent_id"]
        if obj is not None and parent_id == obj.pk:
            errors["parent_id"] = "A category cannot be its own parent."
        else:
            seen, cursor = set(), parent_id
            while cursor and cursor not in seen:
                seen.add(cursor)
                if obj is not None and cursor == obj.pk:
                    errors["parent_id"] = \
                        "Parent would create a category cycle."
                    break
                cursor = Category.objects.filter(pk=cursor).values_list(
                    "parent_id", flat=True).first()
    if errors:
        raise serializers.ValidationError(errors)
    if creating:
        values.setdefault("is_active", True)
        obj = model(created_by=request.user, updated_by=request.user,
                    **values)
        obj.save()
    else:
        for field, value in values.items():
            setattr(obj, field, value)
        obj.updated_by = request.user
        obj.save()
    if kind == "warehouses" and obj.manager_staff_id:
        # Keep both sides of warehouse<->staff in sync: the manager's
        # default warehouse is this warehouse.
        Staff.objects.filter(pk=obj.manager_staff_id).exclude(
            default_warehouse_id=obj.pk).update(
                default_warehouse_id=obj.pk)
    return obj


class MasterdataSerializer(serializers.Serializer):
    """Schema placeholder: actual fields depend on the masterdata kind
    (categories/brands/units/warehouses/suppliers)."""

    id = serializers.IntegerField(read_only=True)
    code = serializers.CharField(read_only=True, required=False)
    name = serializers.CharField(read_only=True, required=False)
    slug = serializers.CharField(read_only=True, required=False,
                                 allow_null=True)
    parent_id = serializers.IntegerField(read_only=True, required=False,
                                         allow_null=True)
    is_active = serializers.BooleanField(read_only=True, required=False)


class AdminMasterdataListCreateView(APIView):
    serializer_class = MasterdataSerializer
    permission_classes = [IsStaff]
    parser_classes = [JSONParser, MultiPartParser, FormParser]

    @extend_schema(operation_id="admin_masterdata_list")
    def get(self, request, kind):
        kind, config = _masterdata_config(kind)
        qs = config["model"].objects.filter(deleted_at__isnull=True)
        if kind == "brands":
            qs = qs.select_related("country")
        search = request.query_params.get("search") \
            or request.query_params.get("q")
        if search:
            query = Q()
            for field in config["search"]:
                query |= Q(**{f"{field}__icontains": search})
            qs = qs.filter(query)
        is_active = request.query_params.get("is_active")
        if is_active not in (None, ""):
            errors = {}
            parsed = parse_bool(is_active, "is_active", errors)
            if errors:
                raise serializers.ValidationError(errors)
            qs = qs.filter(is_active=parsed)
        if kind == "categories" and \
                request.query_params.get("parent_id") not in (None, ""):
            parent_id = request.query_params["parent_id"]
            qs = qs.filter(parent_id=None) if parent_id in (
                "null", "none", "0") else qs.filter(parent_id=parent_id)
        sort_whitelist = {"id": "id", "created_at": "created_at",
                          "updated_at": "updated_at"}
        model_fields = {f.name for f in config["model"]._meta.fields}
        for alias in ("name", "code", "slug", "sort_order",
                      "warehouse_name", "supplier_name"):
            if alias in model_fields:
                sort_whitelist[alias] = alias
        if "warehouse_name" in model_fields:
            sort_whitelist["name"] = "warehouse_name"
        if "supplier_name" in model_fields:
            sort_whitelist["name"] = "supplier_name"
        qs = querying.apply_date_range(qs, request, "created_at")
        qs = querying.apply_sort(qs, request, sort_whitelist,
                                 default=config["order"] + ["id"]
                                 if "id" not in config["order"]
                                 else config["order"])
        self.serializer_class = config["serializer"]
        return paginate(request, self, qs, config["serializer"])

    def post(self, request, kind):
        kind, config = _masterdata_config(kind)
        obj = _save_masterdata(request, kind, config, None, request.data)
        audit(request, "MASTERDATA", config["model"]._meta.db_table,
              obj.id, "CREATE", {"kind": kind})
        return ApiResponse.success(
            data=config["serializer"](obj).data,
            message="Created.", status_code=status.HTTP_201_CREATED)


class AdminMasterdataDetailView(APIView):
    serializer_class = MasterdataSerializer
    permission_classes = [IsStaff]
    parser_classes = [JSONParser, MultiPartParser, FormParser]

    def _obj(self, config, pk):
        qs = config["model"].objects.filter(deleted_at__isnull=True)
        if config["model"] is Brand:
            qs = qs.select_related("country")
        return get_object_or_404(qs, pk=pk)

    @extend_schema(operation_id="admin_masterdata_detail")
    def get(self, request, kind, pk):
        kind, config = _masterdata_config(kind)
        return ApiResponse.success(
            data=config["serializer"](self._obj(config, pk)).data)

    def patch(self, request, kind, pk):
        kind, config = _masterdata_config(kind)
        obj = _save_masterdata(request, kind, config,
                               self._obj(config, pk), request.data)
        audit(request, "MASTERDATA", config["model"]._meta.db_table,
              obj.id, "UPDATE", {"kind": kind})
        return ApiResponse.success(
            data=config["serializer"](self._obj(config, pk)).data,
            message="Updated.")

    def delete(self, request, kind, pk):
        kind, config = _masterdata_config(kind)
        obj = self._obj(config, pk)
        soft_delete(obj, request.user)
        audit(request, "MASTERDATA", config["model"]._meta.db_table,
              obj.id, "DELETE", {"kind": kind})
        return ApiResponse.success(data=None, message="Deleted.")


# ---------------------------------------------------------------------------
# Recipes
# ---------------------------------------------------------------------------
def _save_recipe(request, recipe, data):
    creating = recipe is None
    errors = {}
    values = {}
    if creating or "name" in data:
        values["name"] = clean_str(data.get("name"), "name", errors,
                                   max_length=200, required=creating)
    if creating or "slug" in data or "name" in data:
        slug = clean_str(data.get("slug"), "slug", errors, max_length=255)
        if not slug:
            slug = slugify_vi(values.get("name")
                              or (recipe.name if recipe else ""))
        if slug:
            values["slug"] = slug
        elif creating:
            errors["slug"] = "This field is required."
    check_unique(Recipe, "slug", values.get("slug"), errors,
                 exclude_pk=recipe.pk if recipe else None)
    for field in ("description", "ingredients", "instructions",
                  "image_url"):
        if field in data:
            values[field] = clean_str(data[field], field, errors) or None
    if values.get("image_url") and not valid_image_url(values["image_url"]):
        errors["image_url"] = "Enter a valid URL."
    if "is_active" in data:
        values["is_active"] = parse_bool(data["is_active"], "is_active",
                                         errors)
    if "sort_order" in data or "sort" in data:
        values["sort_order"] = parse_int(
            data.get("sort_order", data.get("sort")), "sort_order",
            errors) or 0
    if "product_id" in data:
        product_id = data["product_id"]
        if product_id in (None, ""):
            values["product_id"] = None
        elif not str(product_id).isdigit() or not Product.objects.filter(
                pk=product_id, deleted_at__isnull=True).exists():
            errors["product_id"] = "Not found."
        else:
            values["product_id"] = int(product_id)
    uploaded = request.FILES.get("image") or request.FILES.get("file") \
        if hasattr(request, "FILES") else None
    if uploaded is not None:
        values["image"] = validate_image_upload(uploaded)
    if errors:
        raise serializers.ValidationError(errors)
    if creating:
        values.setdefault("is_active", True)
        recipe = Recipe(created_by=request.user, updated_by=request.user,
                        **values)
        recipe.save()
    else:
        for field, value in values.items():
            setattr(recipe, field, value)
        recipe.updated_by = request.user
        recipe.save()
    return recipe


class PublicRecipeListView(APIView):
    serializer_class = RecipeSerializer
    permission_classes = [AllowAny]

    @extend_schema(operation_id="recipes_list")
    def get(self, request):
        qs = (Recipe.objects.filter(is_active=True, deleted_at__isnull=True)
              .select_related("product").order_by("sort_order", "id"))
        search = request.query_params.get("search") \
            or request.query_params.get("q")
        if search:
            qs = qs.filter(Q(name__icontains=search)
                           | Q(slug__icontains=search))
        return paginate(request, self, qs, RecipeSerializer)


class PublicRecipeDetailView(APIView):
    serializer_class = RecipeSerializer
    permission_classes = [AllowAny]

    @extend_schema(operation_id="recipes_detail")
    def get(self, request, slug):
        recipe = get_object_or_404(
            Recipe.objects.select_related("product"),
            slug=slug, is_active=True, deleted_at__isnull=True)
        return ApiResponse.success(data=RecipeSerializer(
            recipe, context={"request": request}).data)


class AdminRecipeListCreateView(APIView):
    serializer_class = RecipeSerializer
    permission_classes = [IsStaff]
    parser_classes = [JSONParser, MultiPartParser, FormParser]

    @extend_schema(operation_id="admin_recipes_list")
    def get(self, request):
        qs = (Recipe.objects.filter(deleted_at__isnull=True)
              .select_related("product").order_by("sort_order", "id"))
        search = request.query_params.get("search") \
            or request.query_params.get("q")
        if search:
            qs = qs.filter(Q(name__icontains=search)
                           | Q(slug__icontains=search))
        is_active = request.query_params.get("is_active")
        if is_active not in (None, ""):
            errors = {}
            parsed = parse_bool(is_active, "is_active", errors)
            if errors:
                raise serializers.ValidationError(errors)
            qs = qs.filter(is_active=parsed)
        qs = querying.apply_sort(
            qs, request,
            {"sort_order": "sort_order", "name": "name",
             "created_at": "created_at", "id": "id"},
            default=["sort_order", "id"])
        return paginate(request, self, qs, RecipeSerializer)

    def post(self, request):
        recipe = _save_recipe(request, None, request.data)
        audit(request, "CATALOG", "recipes", recipe.id, "CREATE",
              {"slug": recipe.slug, "name": recipe.name})
        return ApiResponse.success(
            data=RecipeSerializer(recipe,
                                  context={"request": request}).data,
            message="Recipe created.", status_code=status.HTTP_201_CREATED)


class AdminRecipeDetailView(APIView):
    serializer_class = RecipeSerializer
    permission_classes = [IsStaff]
    parser_classes = [JSONParser, MultiPartParser, FormParser]

    def _recipe(self, pk):
        return get_object_or_404(
            Recipe.objects.select_related("product"),
            pk=pk, deleted_at__isnull=True)

    @extend_schema(operation_id="admin_recipes_detail")
    def get(self, request, pk):
        return ApiResponse.success(data=RecipeSerializer(
            self._recipe(pk), context={"request": request}).data)

    def patch(self, request, pk):
        recipe = _save_recipe(request, self._recipe(pk), request.data)
        audit(request, "CATALOG", "recipes", recipe.id, "UPDATE",
              {"slug": recipe.slug, "name": recipe.name})
        return ApiResponse.success(
            data=RecipeSerializer(self._recipe(pk),
                                  context={"request": request}).data,
            message="Recipe updated.")

    def delete(self, request, pk):
        recipe = self._recipe(pk)
        soft_delete(recipe, request.user)
        audit(request, "CATALOG", "recipes", recipe.id, "DELETE",
              {"slug": recipe.slug, "name": recipe.name})
        return ApiResponse.success(data=None, message="Recipe deleted.")
