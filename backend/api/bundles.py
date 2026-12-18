"""Admin bundle CRUD: combo / gift-box (and starter) products.

A bundle is a Product with is_bundle=True plus one default variant
(is_track_inventory=False, holds price/image) and ComboItem rows for
its components. It has no stock of its own — orders deduct components
(see api.services.expand_requirements).

Endpoints (IsStaff, ApiResponse envelope):
  GET    /api/admin/bundles/            ?q=&category=combo|gift-box
                                        &is_active=&page=&page_size=&sort=
  POST   /api/admin/bundles/            JSON or multipart (image upload)
  GET    /api/admin/bundles/<id>/
  PATCH  /api/admin/bundles/<id>/       partial; components[] full-replace
  DELETE /api/admin/bundles/<id>/       soft delete
  POST   /api/admin/bundles/<id>/images/  multipart field "image"

Create/update fields: name, slug, category ("combo" | "gift-box",
also category_id/category_code), description, short_description,
image_url, image (upload), price (sale_price alias), compare_price,
cost_price, is_active, is_featured, sort_order (sort alias),
brand_id/brand_code (default Jagermeister brand),
components: [{variant_id, quantity}] (required on create).
"""

import re

from django.db import transaction
from django.db.models import Prefetch, Q
from django.shortcuts import get_object_or_404
from django.utils import timezone
from rest_framework import serializers, status
from rest_framework.parsers import FormParser, JSONParser, MultiPartParser
from drf_spectacular.utils import extend_schema
from rest_framework.views import APIView

from api import querying
from api.admin_crud import (
    _default_variant, _get_lookup, check_unique, clean_str,
    parse_bool, parse_components, parse_decimal, parse_int,
    price_changes, product_audit_snapshot, save_components, slugify_vi,
    soft_delete, valid_image_url, validate_image_upload,
)
from api.serializers import AdminProductSerializer
from api.views import audit, variant_prefetches
from apps.catalog.models import (
    Brand, Category, Product, ProductImage, ProductStatus, ProductVariant,
    Unit,
)
from apps.combo.models import ComboItem
from apps.warehouse.models import WarehouseInventory
from shared.permissions.permissions import IsStaff
from shared.responses.responses import ApiResponse

CATEGORY_ALIASES = {
    "combo": "COMBO", "combos": "COMBO",
    "gift-box": "GIFT_BOX", "gift_box": "GIFT_BOX",
    "giftbox": "GIFT_BOX", "gift box": "GIFT_BOX",
    "starter": "MIXER", "starter-pack": "MIXER",
}


class BundleSerializer(serializers.Serializer):
    """Schema placeholder; payload is AdminProductSerializer plus
    flattened bundle fields (variant_id, price, category slug...)."""

    id = serializers.IntegerField(read_only=True)
    variant_id = serializers.IntegerField(read_only=True)
    name = serializers.CharField(read_only=True)
    slug = serializers.CharField(read_only=True, allow_null=True)
    category = serializers.CharField(read_only=True)
    category_id = serializers.IntegerField(read_only=True)
    category_code = serializers.CharField(read_only=True)
    description = serializers.CharField(read_only=True, allow_null=True)
    image_url = serializers.CharField(read_only=True, allow_null=True)
    price = serializers.CharField(read_only=True, allow_null=True)
    is_bundle = serializers.BooleanField(read_only=True)
    is_active = serializers.BooleanField(read_only=True)
    sort_order = serializers.IntegerField(read_only=True)
    components = serializers.ListField(read_only=True)


def bundles_queryset():
    variants = (
        ProductVariant.objects.filter(deleted_at__isnull=True)
        .select_related("unit", "status", "product")
        .prefetch_related(*variant_prefetches())
        .order_by("sort_order", "id"))
    return (
        Product.objects.filter(deleted_at__isnull=True, is_bundle=True)
        .select_related("category", "brand", "origin_country", "status")
        .prefetch_related(Prefetch("variants", queryset=variants))
        .order_by("sort_order", "-is_featured", "name", "id"))


def serialize_bundle(product, request):
    data = AdminProductSerializer(
        product, context={"request": request}).data
    variant = _default_variant(product)
    data["variant_id"] = variant.id if variant else None
    data["sku"] = variant.sku if variant else None
    data["price"] = (str(variant.sale_price)
                     if variant and variant.sale_price is not None
                     else data.get("price"))
    data["sale_price"] = data["price"]
    data["compare_price"] = (str(variant.compare_price)
                             if variant
                             and variant.compare_price is not None
                             else None)
    # category as the slug string the form sends back ("combo"...),
    # with the nested object kept under category_detail.
    data["category_detail"] = data.get("category")
    data["category"] = product.category.slug
    data["is_bundle"] = True
    return data


def _resolve_category(data, errors, required):
    raw = data.get("category")
    if raw not in (None, ""):
        if isinstance(raw, dict):
            raw = raw.get("slug") or raw.get("code") or raw.get("id")
        code = CATEGORY_ALIASES.get(str(raw).strip().lower())
        category = None
        if code:
            category = Category.objects.filter(
                code=code, deleted_at__isnull=True).first()
        if category is None:
            category = Category.objects.filter(
                Q(slug=str(raw)) | Q(code=str(raw).upper()),
                deleted_at__isnull=True).first()
        if category is None:
            errors["category"] = (
                "Must be 'combo' or 'gift-box' (existing category).")
        return category
    if data.get("category_id") not in (None, ""):
        category = Category.objects.filter(
            pk=data["category_id"], deleted_at__isnull=True).first() \
            if str(data["category_id"]).isdigit() else None
        if category is None:
            errors["category_id"] = "Not found."
        return category
    if data.get("category_code"):
        category = Category.objects.filter(
            code=data["category_code"], deleted_at__isnull=True).first()
        if category is None:
            errors["category_code"] = "Not found."
        return category
    if required:
        errors["category"] = "This field is required (combo|gift-box)."
    return None


def _resolve_brand(data, errors):
    if data.get("brand_id") not in (None, ""):
        brand = Brand.objects.filter(
            pk=data["brand_id"], deleted_at__isnull=True).first() \
            if str(data["brand_id"]).isdigit() else None
        if brand is None:
            errors["brand_id"] = "Not found."
        return brand
    if data.get("brand_code"):
        brand = Brand.objects.filter(
            code=data["brand_code"], deleted_at__isnull=True).first()
        if brand is None:
            errors["brand_code"] = "Not found."
        return brand
    return (Brand.objects.filter(code="JAGERMEISTER",
                                 deleted_at__isnull=True).first()
            or Brand.objects.filter(deleted_at__isnull=True)
            .order_by("id").first())


def _unique_code(slug, exclude_pk=None):
    base = re.sub(r"[^A-Z0-9]+", "-", (slug or "BUNDLE").upper())
    base = base.strip("-")[:30] or "BUNDLE"
    candidate, suffix = base, 2
    while Product.objects.filter(code__iexact=candidate).exclude(
            pk=exclude_pk).exists():
        tail = f"-{suffix}"
        candidate = base[:30 - len(tail)] + tail
        suffix += 1
    return candidate


def _unique_sku(code, exclude_pk=None):
    candidate, suffix = code[:50], 2
    while ProductVariant.objects.filter(sku__iexact=candidate).exclude(
            pk=exclude_pk).exists():
        tail = f"-{suffix}"
        candidate = code[:50 - len(tail)] + tail
        suffix += 1
    return candidate


def _save_bundle(request, product, data):
    creating = product is None
    errors = {}
    values = {}

    def present(*keys):
        return any(k in data for k in keys)

    if creating or present("name"):
        values["name"] = clean_str(data.get("name"), "name", errors,
                                   max_length=200, required=creating)
    if creating or present("slug", "name"):
        slug = clean_str(data.get("slug"), "slug", errors, max_length=255)
        if not slug:
            slug = slugify_vi(values.get("name")
                              or (product.name if product else ""))
        if slug:
            values["slug"] = slug
        elif creating:
            errors["slug"] = "This field is required."
    check_unique(Product, "slug", values.get("slug"), errors,
                 exclude_pk=product.pk if product else None)
    if creating or present("code"):
        code = clean_str(data.get("code"), "code", errors, max_length=30)
        values["code"] = code or _unique_code(
            values.get("slug") or (product.slug if product else None),
            exclude_pk=product.pk if product else None)
        check_unique(Product, "code", values["code"], errors,
                     exclude_pk=product.pk if product else None)
    if creating or present("category", "category_id", "category_code"):
        category = _resolve_category(data, errors, required=creating)
        if category:
            values["category"] = category
    if creating or present("brand_id", "brand_code"):
        brand = _resolve_brand(data, errors)
        if brand:
            values["brand"] = brand
        elif creating:
            errors["brand_id"] = "No brand exists yet; create one first."
    for field in ("description", "short_description"):
        if present(field):
            values[field] = clean_str(data[field], field, errors) or None
    if creating and not values.get("description"):
        values["description"] = values.get("short_description")
    if creating and not values.get("short_description"):
        values["short_description"] = values.get("description")
    for field in ("is_active", "is_featured"):
        if present(field):
            values[field] = parse_bool(data[field], field, errors)
    if present("sort_order", "sort"):
        values["sort_order"] = parse_int(
            data.get("sort_order", data.get("sort")), "sort_order",
            errors) or 0

    price = None
    if creating or present("price", "sale_price"):
        price = parse_decimal(data.get("price", data.get("sale_price")),
                              "price", errors)
        if creating and price is None and "price" not in errors:
            errors["price"] = "This field is required."
    compare_price = parse_decimal(data["compare_price"], "compare_price",
                                  errors) \
        if present("compare_price") else None
    cost_price = parse_decimal(data["cost_price"], "cost_price", errors) \
        if present("cost_price") else None

    image_url = None
    if present("image_url", "url"):
        image_url = clean_str(data.get("image_url", data.get("url")),
                              "image_url", errors)
        if image_url and not valid_image_url(image_url):
            errors["image_url"] = "Enter a valid URL."
    uploaded = None
    if hasattr(request, "FILES"):
        uploaded = request.FILES.get("image") or request.FILES.get("file")
    if uploaded is not None:
        uploaded = validate_image_upload(uploaded)

    components = None
    if creating or present("components"):
        components = parse_components(
            data.get("components"), bundle_product=product,
            required=creating)
    if errors:
        raise serializers.ValidationError(errors)

    with transaction.atomic():
        if creating:
            values.setdefault("status", _get_lookup(
                ProductStatus, "ACTIVE", "Đang bán"))
            values.setdefault("is_active", True)
            product = Product(is_bundle=True, created_by=request.user,
                              updated_by=request.user, **values)
            product.save()
            variant = ProductVariant(
                product=product, sku=_unique_sku(product.code),
                unit=Unit.objects.filter(code="PIECE",
                                         deleted_at__isnull=True).first(),
                sale_price=price, compare_price=compare_price,
                cost_price=cost_price, stock_alert=0,
                is_track_inventory=False, is_default=True,
                status=_get_lookup(ProductStatus, "ACTIVE", "Đang bán"),
                sort_order=0, is_active=values.get("is_active", True),
                created_by=request.user, updated_by=request.user)
            variant.save()
        else:
            for field, value in values.items():
                setattr(product, field, value)
            product.is_bundle = True
            product.updated_by = request.user
            product.save()
            variant = _default_variant(product)
            if variant is None:
                variant = ProductVariant(
                    product=product, sku=_unique_sku(product.code),
                    is_track_inventory=False, is_default=True,
                    status=_get_lookup(ProductStatus, "ACTIVE", "Đang bán"),
                    created_by=request.user, updated_by=request.user)
                variant.save()
            variant_updates = {"is_track_inventory": False,
                               "updated_by": request.user}
            if price is not None:
                variant_updates["sale_price"] = price
            if present("compare_price"):
                variant_updates["compare_price"] = compare_price
            if present("cost_price"):
                variant_updates["cost_price"] = cost_price
            if present("is_active"):
                variant_updates["is_active"] = values["is_active"]
            for field, value in variant_updates.items():
                setattr(variant, field, value)
            variant.save()
        # Any extra variants of a bundle also stop tracking stock.
        product.variants.filter(deleted_at__isnull=True).update(
            is_track_inventory=False)
        WarehouseInventory.objects.filter(
            product_variant__product=product, quantity=0).delete()
        if components is not None:
            save_components(request, variant, components)
        if uploaded is not None or image_url is not None:
            image = (ProductImage.objects.filter(
                product_variant=variant, deleted_at__isnull=True)
                .order_by("-is_thumbnail", "display_order", "id").first())
            if image is None:
                image = ProductImage(
                    product_variant=variant, title=product.name,
                    alt_text=product.name, display_order=0,
                    is_thumbnail=True, created_by=request.user,
                    updated_by=request.user)
            if uploaded is not None:
                image.image = uploaded
                image.image_url = ""
            else:
                image.image_url = image_url
                image.image = None
            image.is_thumbnail = True
            image.updated_by = request.user
            image.save()
            ProductImage.objects.filter(
                product_variant__product=product, deleted_at__isnull=True,
            ).exclude(pk=image.pk).update(is_thumbnail=False)
    return product


class AdminBundleListCreateView(APIView):
    serializer_class = BundleSerializer
    permission_classes = [IsStaff]
    parser_classes = [JSONParser, MultiPartParser, FormParser]

    @extend_schema(operation_id="admin_bundles_list")
    def get(self, request):
        qs = bundles_queryset()
        search = querying.search_term(request)
        if search:
            qs = qs.filter(Q(name__icontains=search)
                           | Q(code__icontains=search)
                           | Q(slug__icontains=search)
                           | Q(variants__sku__icontains=search)).distinct()
        category = querying.param(request, "category", "category_id",
                                  "category_code")
        if category:
            code = CATEGORY_ALIASES.get(str(category).strip().lower())
            if code:
                qs = qs.filter(category__code=code)
            elif str(category).isdigit():
                qs = qs.filter(category_id=int(category))
            else:
                qs = qs.filter(Q(category__slug=category)
                               | Q(category__code=str(category).upper()))
        is_active = querying.bool_param(request, "is_active")
        if is_active is not None:
            qs = qs.filter(is_active=is_active)
        qs = querying.apply_date_range(qs, request, "created_at")
        qs = querying.apply_sort(
            qs, request,
            {"sort_order": "sort_order", "name": "name",
             "created_at": "created_at", "updated_at": "updated_at",
             "id": "id"},
            default=["sort_order", "-is_featured", "name", "id"])
        # Custom serialization (flattened bundle shape) with the same
        # pagination envelope as every other list.
        from shared.pagination.pagination import StandardPagination
        paginator = StandardPagination()
        page = paginator.paginate_queryset(qs, request, view=self)
        if page is not None:
            return paginator.get_paginated_response(
                [serialize_bundle(p, request) for p in page])
        return ApiResponse.success(
            data=[serialize_bundle(p, request) for p in qs])

    def post(self, request):
        product = _save_bundle(request, None, request.data)
        audit(request, "CATALOG", "products", product.id, "CREATE",
              product_audit_snapshot(product))
        product = bundles_queryset().get(pk=product.pk)
        return ApiResponse.success(
            data=serialize_bundle(product, request),
            message="Bundle created.", status_code=status.HTTP_201_CREATED)


class AdminBundleDetailView(APIView):
    serializer_class = BundleSerializer
    permission_classes = [IsStaff]
    parser_classes = [JSONParser, MultiPartParser, FormParser]

    def _bundle(self, pk):
        return get_object_or_404(bundles_queryset(), pk=pk)

    @extend_schema(operation_id="admin_bundles_detail")
    def get(self, request, pk):
        return ApiResponse.success(
            data=serialize_bundle(self._bundle(pk), request))

    def patch(self, request, pk):
        product = get_object_or_404(
            Product.objects.filter(deleted_at__isnull=True,
                                   is_bundle=True), pk=pk)
        old_snapshot = product_audit_snapshot(product)
        product = _save_bundle(request, product, request.data)
        new_snapshot = product_audit_snapshot(product)
        new_snapshot["changed_fields"] = sorted(
            request.data.keys()) if hasattr(request.data, "keys") else []
        new_snapshot["price_changes"] = price_changes(
            old_snapshot, new_snapshot)
        audit(request, "CATALOG", "products", product.id, "UPDATE",
              new_snapshot, old_data=old_snapshot)
        return ApiResponse.success(
            data=serialize_bundle(self._bundle(pk), request),
            message="Bundle updated.")

    # PUT behaves like PATCH (partial payloads accepted).
    put = patch

    def delete(self, request, pk):
        product = get_object_or_404(
            Product.objects.filter(deleted_at__isnull=True,
                                   is_bundle=True), pk=pk)
        with transaction.atomic():
            ComboItem.objects.filter(
                combo_variant__product=product,
                deleted_at__isnull=True).update(
                deleted_at=timezone.now(), deleted_by=request.user)
            for variant in product.variants.filter(
                    deleted_at__isnull=True):
                soft_delete(variant, request.user)
            soft_delete(product, request.user)
        audit(request, "CATALOG", "products", product.id, "DELETE",
              {"code": product.code, "name": product.name,
               "is_bundle": True})
        return ApiResponse.success(data=None, message="Bundle deleted.")


class AdminBundleImageUploadView(APIView):
    serializer_class = BundleSerializer
    permission_classes = [IsStaff]
    parser_classes = [MultiPartParser, FormParser]

    def post(self, request, pk):
        product = get_object_or_404(
            Product.objects.filter(deleted_at__isnull=True,
                                   is_bundle=True), pk=pk)
        uploaded = validate_image_upload(
            request.FILES.get("image") or request.FILES.get("file"))
        variant = _default_variant(product)
        if variant is None:
            raise serializers.ValidationError(
                {"variant_id": "Bundle has no variant."})
        with transaction.atomic():
            image = ProductImage.objects.create(
                product_variant=variant, image=uploaded, image_url="",
                title=product.name, alt_text=product.name,
                display_order=0, is_thumbnail=True,
                created_by=request.user, updated_by=request.user)
            ProductImage.objects.filter(
                product_variant__product=product, deleted_at__isnull=True,
            ).exclude(pk=image.pk).update(is_thumbnail=False)
        audit(request, "CATALOG", "product_images", image.id, "CREATE",
              {"product_id": product.id, "is_bundle": True})
        bundle = bundles_queryset().get(pk=product.pk)
        return ApiResponse.success(
            data=serialize_bundle(bundle, request),
            message="Image uploaded.", status_code=status.HTTP_201_CREATED)
