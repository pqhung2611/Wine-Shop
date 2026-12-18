"""DRF serializers for public catalog/order and staff admin endpoints."""

import re
from decimal import Decimal

from drf_spectacular.utils import extend_schema_field
from rest_framework import serializers

from apps.catalog.models import (
    Brand, Category, Product, ProductImage, ProductVariant, Recipe, Unit,
)
from apps.purchase.models import Supplier
from apps.warehouse.models import Warehouse
from apps.inventory.models import StockAdjustment
from apps.orders.models import Order, OrderItem
from apps.customer.models import (
    Customer, canonical_contact_platform, normalize_contact_handle,
    normalize_phone_value,
)
from apps.purchase.models import Purchase
from apps.system.models import MoneyBagTransaction
from apps.transfer.models import Transfer

PHONE_RE = re.compile(r"^\+?[0-9\s.\-()]{8,20}$")


def normalize_phone(value):
    return normalize_phone_value(value) or ""


class CustomerIdentityFieldsMixin(serializers.Serializer):
    """customer_id / customer_phone / contact_platform+contact_handle
    identity inputs shared by public + admin order creation.

    All optional: no identity at all means a guest order
    (customer=null, no points).  Platform aliases FB/TT are accepted;
    handles are normalised here so resolution sees canonical values."""

    customer_id = serializers.IntegerField(required=False, allow_null=True)
    contact_platform = serializers.CharField(
        max_length=30, required=False, allow_blank=True, allow_null=True)
    platform = serializers.CharField(
        max_length=30, required=False, allow_blank=True, allow_null=True)
    contact_handle = serializers.CharField(
        max_length=255, required=False, allow_blank=True, allow_null=True)
    handle = serializers.CharField(
        max_length=255, required=False, allow_blank=True, allow_null=True)
    contact_value = serializers.CharField(
        max_length=255, required=False, allow_blank=True, allow_null=True)

    def resolve_identity(self, attrs, pick):
        platform = pick("contact_platform", "platform")
        handle = pick("contact_handle", "handle", "contact_value")
        code = canonical_contact_platform(platform) if platform else None
        errors = {}
        if platform and not code:
            errors["contact_platform"] = \
                "Use FACEBOOK, TIKTOK or ZALO."
        normalized = normalize_contact_handle(code, handle) if code else ""
        if bool(code) != bool(normalized) and not errors:
            errors["contact_platform" if not code else "contact_handle"] = \
                "contact_platform and contact_handle must be given together."
        if errors:
            raise serializers.ValidationError(errors)
        return {
            "customer_id": attrs.get("customer_id"),
            "contact_platform": code,
            "contact_handle": normalized or None,
        }


class CategorySerializer(serializers.ModelSerializer):
    parent_id = serializers.IntegerField(read_only=True)

    class Meta:
        model = Category
        fields = ["id", "parent_id", "code", "name", "slug", "description",
                  "image_url", "meta_title", "meta_description", "sort_order",
                  "is_active"]


class BrandSerializer(serializers.ModelSerializer):
    country_code = serializers.CharField(source="country.code", read_only=True, default=None)
    country_name = serializers.CharField(source="country.name", read_only=True, default=None)

    class Meta:
        model = Brand
        fields = ["id", "code", "name", "slug", "manufacturer_name",
                  "country_id", "country_code", "country_name", "website",
                  "logo_url", "description", "meta_title", "meta_description",
                  "founded_year", "is_featured", "is_active"]


def _file_url(serializer, obj):
    """Absolute (when a request is in context) URL of an uploaded file."""
    image = getattr(obj, "image", None)
    if not image:
        return None
    try:
        url = image.url
    except ValueError:
        return None
    request = serializer.context.get("request") if serializer.context else None
    return request.build_absolute_uri(url) if request is not None else url


class ProductImageSerializer(serializers.ModelSerializer):
    image_type_code = serializers.CharField(
        source="image_type.code", read_only=True, default=None)
    # Uploaded file wins over the legacy external image_url.
    image_url = serializers.SerializerMethodField()
    image_file_url = serializers.SerializerMethodField()

    class Meta:
        model = ProductImage
        fields = ["id", "product_variant_id", "image_url", "image_file_url",
                  "title", "alt_text", "caption", "image_type_code",
                  "display_order", "is_thumbnail"]

    @extend_schema_field(serializers.CharField(allow_null=True))
    def get_image_url(self, obj):
        return _file_url(self, obj) or obj.image_url

    @extend_schema_field(serializers.CharField(allow_null=True))
    def get_image_file_url(self, obj):
        return _file_url(self, obj)


def _live_combo_items(variant):
    """Non-deleted ComboItems of a variant (uses prefetch cache if any)."""
    try:
        items = list(variant.combo_items.all())
    except Exception:
        return []
    items = [i for i in items if i.deleted_at is None]
    items.sort(key=lambda i: (i.display_order or 0, i.id))
    return items


def _variant_stock_total(variant):
    """Total quantity across warehouses (prefetch cache when available)."""
    rows = list(variant.inventory_rows.all())
    return sum((row.quantity or Decimal("0")) for row in rows)


def serialize_component(item):
    component = item.component_variant
    product = component.product if component else None
    return {
        "id": item.id,
        "combo_item_id": item.id,
        "combo_variant_id": item.combo_variant_id,
        "variant_id": item.component_variant_id,
        "component_variant_id": item.component_variant_id,
        "product_id": product.id if product else None,
        "product_name": product.name if product else None,
        "product_slug": product.slug if product else None,
        "sku": component.sku if component else None,
        "volume_ml": component.volume_ml if component else None,
        "quantity": str(item.quantity),
        "is_required": item.is_required,
        "display_order": item.display_order,
        "note": item.note,
        "sale_price": (str(component.sale_price)
                       if component and component.sale_price is not None
                       else None),
        "available_quantity": (str(_variant_stock_total(component))
                               if component else None),
    }


def variant_available_quantity(variant):
    """Sellable quantity: own stock, or for a bundle the scarcest
    component (floor(total / per-bundle quantity)). None when the
    variant does not track inventory and is not a bundle."""
    items = _live_combo_items(variant)
    is_bundle = bool(getattr(variant.product, "is_bundle", False)) or bool(items)
    if is_bundle:
        if not items:
            return Decimal("0")
        available = None
        for item in items:
            component = item.component_variant
            if component is not None and not component.is_track_inventory \
                    and not _live_combo_items(component):
                continue
            per_bundle = Decimal(item.quantity or 1)
            if per_bundle <= 0:
                continue
            can_make = int(_variant_stock_total(component) // per_bundle)
            available = can_make if available is None else min(available,
                                                               can_make)
        return Decimal(available if available is not None else 0)
    if not variant.is_track_inventory:
        return None
    return _variant_stock_total(variant)


class ProductVariantSerializer(serializers.ModelSerializer):
    unit_code = serializers.CharField(source="unit.code", read_only=True, default=None)
    unit_name = serializers.CharField(source="unit.name", read_only=True, default=None)
    status_code = serializers.CharField(source="status.code", read_only=True, default=None)
    images = ProductImageSerializer(many=True, read_only=True)
    is_bundle = serializers.SerializerMethodField()
    components = serializers.SerializerMethodField()
    available_quantity = serializers.SerializerMethodField()
    in_stock = serializers.SerializerMethodField()

    class Meta:
        model = ProductVariant
        fields = ["id", "product_id", "sku", "barcode", "volume_ml",
                  "unit_id", "unit_code", "unit_name", "sale_price",
                  "compare_price", "weight_gram", "is_default", "status_code",
                  "sort_order", "is_active", "is_track_inventory",
                  "is_bundle", "components", "available_quantity",
                  "in_stock", "images"]

    @extend_schema_field(serializers.BooleanField())
    def get_is_bundle(self, obj):
        return bool(getattr(obj.product, "is_bundle", False)) \
            or bool(_live_combo_items(obj))

    @extend_schema_field(serializers.ListField(
        child=serializers.DictField()))
    def get_components(self, obj):
        return [serialize_component(item)
                for item in _live_combo_items(obj)]

    @extend_schema_field(serializers.CharField(allow_null=True))
    def get_available_quantity(self, obj):
        available = variant_available_quantity(obj)
        return str(available) if available is not None else None

    @extend_schema_field(serializers.BooleanField())
    def get_in_stock(self, obj):
        available = variant_available_quantity(obj)
        return available is None or available > 0


class ProductSerializer(serializers.ModelSerializer):
    category_code = serializers.CharField(source="category.code", read_only=True)
    category_name = serializers.CharField(source="category.name", read_only=True)
    category_slug = serializers.CharField(source="category.slug", read_only=True)
    # Nested shapes the storefront reads (nameOf(product.category));
    # flat *_code/*_name fields above are kept for older consumers.
    category = serializers.SerializerMethodField()
    brand_code = serializers.CharField(source="brand.code", read_only=True)
    brand_name = serializers.CharField(source="brand.name", read_only=True)
    brand_slug = serializers.CharField(source="brand.slug", read_only=True,
                                       default=None)
    brand = serializers.SerializerMethodField()
    origin_country_code = serializers.CharField(
        source="origin_country.code", read_only=True, default=None)
    status_code = serializers.CharField(source="status.code", read_only=True, default=None)
    variants = ProductVariantSerializer(many=True, read_only=True)
    images = serializers.SerializerMethodField()
    image_url = serializers.SerializerMethodField()
    components = serializers.SerializerMethodField()
    price = serializers.SerializerMethodField()
    min_price = serializers.SerializerMethodField()
    max_price = serializers.SerializerMethodField()

    class Meta:
        model = Product
        fields = ["id", "category_id", "category_code", "category_name",
                  "category_slug", "category",
                  "brand_id", "brand_code", "brand_name", "brand_slug",
                  "brand",
                  "code", "name",
                  "slug", "short_description", "description",
                  "origin_country_id", "origin_country_code",
                  "alcohol_percentage", "meta_title", "meta_description",
                  "status_code", "is_featured", "is_active", "is_bundle",
                  "sort_order", "price", "min_price", "max_price",
                  "components", "variants", "images", "image_url"]

    @extend_schema_field(serializers.DictField())
    def get_category(self, obj):
        category = obj.category
        return {"id": category.id, "code": category.code,
                "name": category.name, "slug": category.slug,
                "parent_id": category.parent_id}

    @extend_schema_field(serializers.DictField())
    def get_brand(self, obj):
        brand = obj.brand
        return {"id": brand.id, "code": brand.code, "name": brand.name,
                "slug": brand.slug}

    @extend_schema_field(ProductImageSerializer(many=True))
    def get_images(self, obj):
        images = []
        for variant in obj.variants.all():
            images.extend(variant.images.all())
        images = [i for i in images if i.deleted_at is None]
        images.sort(key=lambda i: (not i.is_thumbnail, i.display_order, i.id))
        return ProductImageSerializer(images, many=True,
                                      context=self.context).data

    @extend_schema_field(serializers.CharField(allow_null=True))
    def get_image_url(self, obj):
        for image in self.get_images(obj):
            if image.get("image_url"):
                return image["image_url"]
        return None

    @extend_schema_field(serializers.ListField(
        child=serializers.DictField()))
    def get_components(self, obj):
        components = []
        for variant in obj.variants.all():
            if variant.deleted_at is not None:
                continue
            components.extend(serialize_component(item)
                              for item in _live_combo_items(variant))
        return components

    def _prices(self, obj):
        return [v.sale_price for v in obj.variants.all()
                if v.deleted_at is None and v.is_active
                and v.sale_price is not None]

    @extend_schema_field(serializers.CharField(allow_null=True))
    def get_price(self, obj):
        prices = self._prices(obj)
        return str(min(prices)) if prices else None

    @extend_schema_field(serializers.CharField(allow_null=True))
    def get_min_price(self, obj):
        return self.get_price(obj)

    @extend_schema_field(serializers.CharField(allow_null=True))
    def get_max_price(self, obj):
        prices = self._prices(obj)
        return str(max(prices)) if prices else None


class AdminProductVariantSerializer(ProductVariantSerializer):
    """Staff-only variant shape — cost_price must not leak publicly."""

    class Meta(ProductVariantSerializer.Meta):
        fields = ["id", "product_id", "sku", "barcode", "volume_ml",
                  "unit_id", "unit_code", "unit_name", "cost_price",
                  "sale_price", "compare_price", "weight_gram",
                  "stock_alert", "is_track_inventory", "is_default",
                  "status_code", "sort_order", "is_active", "is_bundle",
                  "components", "available_quantity", "in_stock", "images"]


class AdminProductSerializer(ProductSerializer):
    variants = AdminProductVariantSerializer(many=True, read_only=True)


class OrderItemSerializer(serializers.ModelSerializer):
    class Meta:
        model = OrderItem
        fields = ["id", "product_variant_id", "sku_snapshot",
                  "product_name_snapshot", "quantity", "unit_price",
                  "discount_amount", "subtotal", "points_earned", "note"]


class OrderSerializer(serializers.ModelSerializer):
    status_code = serializers.CharField(source="order_status.code", read_only=True)
    status_name = serializers.CharField(source="order_status.name", read_only=True)
    source_code = serializers.CharField(
        source="order_source.code", read_only=True, default=None)
    source_name = serializers.CharField(
        source="order_source.name", read_only=True, default=None)
    items = OrderItemSerializer(many=True, read_only=True)
    sale_staff_name = serializers.CharField(
        source="sale_staff.full_name", read_only=True, default=None)
    delivery_staff_name = serializers.CharField(
        source="delivery_staff.full_name", read_only=True, default=None)
    cash_collector_staff_name = serializers.CharField(
        source="cash_collector_staff.full_name", read_only=True,
        default=None)
    # Người cầm tiền alias kept for older clients.
    cash_holder_id = serializers.IntegerField(
        source="cash_collector_staff_id", read_only=True)
    cash_holder_name = serializers.CharField(
        source="cash_collector_staff.full_name", read_only=True,
        default=None)
    # Points actually credited for this order (COMPLETED only;
    # guests and unfinished orders are 0).
    points_earned = serializers.IntegerField(
        source="loyalty_points_awarded", read_only=True)
    is_guest = serializers.SerializerMethodField()
    contact_platform = serializers.SerializerMethodField()
    contact_handle = serializers.SerializerMethodField()
    allowed_transitions = serializers.SerializerMethodField()

    @extend_schema_field(serializers.BooleanField())
    def get_is_guest(self, obj):
        return obj.customer_id is None

    def _primary_contact(self, obj):
        customer = getattr(obj, "customer", None)
        if customer is None:
            return None
        contacts = [c for c in customer.contacts.all()
                    if c.deleted_at is None]
        contacts.sort(key=lambda c: (not c.is_primary, c.id))
        return contacts[0] if contacts else None

    @extend_schema_field(serializers.CharField(allow_null=True))
    def get_contact_platform(self, obj):
        contact = self._primary_contact(obj)
        return contact.contact_platform.code if contact else None

    @extend_schema_field(serializers.CharField(allow_null=True))
    def get_contact_handle(self, obj):
        contact = self._primary_contact(obj)
        return contact.contact_value if contact else None

    @extend_schema_field(serializers.ListField(
        child=serializers.CharField()))
    def get_allowed_transitions(self, obj):
        from api.services import allowed_transitions
        return allowed_transitions(obj.order_status.code)

    class Meta:
        model = Order
        fields = ["id", "order_no", "customer_id", "is_guest",
                  "contact_platform", "contact_handle", "status_code",
                  "status_name", "allowed_transitions",
                  "source_code", "source_name", "customer_name",
                  "customer_phone", "shipping_receiver_name",
                  "shipping_receiver_phone", "shipping_address",
                  "order_date", "delivery_date", "completed_at",
                  "stock_deducted_at", "stock_deducted_warehouse_id",
                  "sale_staff_id", "sale_staff_name",
                  "delivery_staff_id", "delivery_staff_name",
                  "cash_collector_staff_id", "cash_collector_staff_name",
                  "cash_holder_id", "cash_holder_name",
                  "batch_code", "points_earned", "loyalty_points_awarded",
                  "product_subtotal", "discount_amount", "product_total",
                  "shipping_fee", "order_total", "customer_note",
                  "internal_note", "is_active", "created_at",
                  "updated_at", "items"]


class PublicOrderItemInputSerializer(serializers.Serializer):
    # Accept a few id aliases; any client-sent price fields are accepted and
    # deliberately ignored — pricing is always computed server-side.
    product_variant_id = serializers.IntegerField(required=False)
    variant_id = serializers.IntegerField(required=False)
    id = serializers.IntegerField(required=False)
    quantity = serializers.DecimalField(max_digits=10, decimal_places=2,
                                        min_value=Decimal("0.01"),
                                        max_value=Decimal("9999"))
    unit_price = serializers.DecimalField(max_digits=14, decimal_places=2,
                                          required=False, write_only=True)
    sale_price = serializers.DecimalField(max_digits=14, decimal_places=2,
                                          required=False, write_only=True)
    price = serializers.DecimalField(max_digits=14, decimal_places=2,
                                     required=False, write_only=True)
    subtotal = serializers.DecimalField(max_digits=14, decimal_places=2,
                                        required=False, write_only=True)

    def validate(self, attrs):
        variant_id = (attrs.get("product_variant_id") or attrs.get("variant_id")
                      or attrs.get("id"))
        if not variant_id:
            raise serializers.ValidationError(
                {"product_variant_id": "This field is required."})
        attrs["resolved_variant_id"] = variant_id
        return attrs


class PublicOrderCreateSerializer(CustomerIdentityFieldsMixin):
    customer_name = serializers.CharField(max_length=200, required=False, allow_blank=True, allow_null=True)
    full_name = serializers.CharField(max_length=200, required=False, allow_blank=True, allow_null=True)
    name = serializers.CharField(max_length=200, required=False, allow_blank=True, allow_null=True)
    customer_phone = serializers.CharField(max_length=20, required=False, allow_blank=True, allow_null=True)
    phone = serializers.CharField(max_length=20, required=False, allow_blank=True, allow_null=True)
    customer_email = serializers.EmailField(required=False, allow_blank=True)
    email = serializers.EmailField(required=False, allow_blank=True)
    shipping_receiver_name = serializers.CharField(max_length=200, required=False, allow_blank=True, allow_null=True)
    receiver_name = serializers.CharField(max_length=200, required=False, allow_blank=True, allow_null=True)
    shipping_receiver_phone = serializers.CharField(max_length=20, required=False, allow_blank=True, allow_null=True)
    receiver_phone = serializers.CharField(max_length=20, required=False, allow_blank=True, allow_null=True)
    shipping_address = serializers.CharField(required=False, allow_blank=True, allow_null=True)
    address = serializers.CharField(required=False, allow_blank=True, allow_null=True)
    customer_note = serializers.CharField(required=False, allow_blank=True)
    note = serializers.CharField(required=False, allow_blank=True)
    items = PublicOrderItemInputSerializer(many=True)
    # Honeypot: real users never fill these hidden fields.
    website = serializers.CharField(required=False, allow_blank=True, write_only=True)
    honeypot = serializers.CharField(required=False, allow_blank=True, write_only=True)
    company_website = serializers.CharField(required=False, allow_blank=True,
                                            write_only=True)
    captcha_token = serializers.CharField(required=False, allow_blank=True,
                                          write_only=True)
    turnstile_token = serializers.CharField(required=False, allow_blank=True,
                                            write_only=True)
    # Accepted-and-ignored client totals (server recomputes everything).
    order_total = serializers.DecimalField(max_digits=14, decimal_places=2,
                                           required=False, write_only=True)
    batch_code = serializers.CharField(max_length=50, required=False,
                                       allow_blank=True, allow_null=True)
    batch = serializers.CharField(max_length=50, required=False,
                                  allow_blank=True)
    shipping_fee = serializers.DecimalField(max_digits=14, decimal_places=2,
                                            required=False, write_only=True)
    discount_amount = serializers.DecimalField(max_digits=14, decimal_places=2,
                                               required=False, write_only=True)

    def validate(self, attrs):
        def pick(*keys):
            for key in keys:
                value = attrs.get(key)
                if value not in (None, ""):
                    return value.strip() if isinstance(value, str) else value
            return None

        if pick("website", "honeypot", "company_website"):
            raise serializers.ValidationError({"detail": "Invalid submission."})
        resolved = {
            **self.resolve_identity(attrs, pick),
            "customer_name": pick("customer_name", "full_name", "name"),
            "customer_phone": pick("customer_phone", "phone"),
            "customer_email": pick("customer_email", "email"),
            "shipping_receiver_name": pick("shipping_receiver_name", "receiver_name"),
            "shipping_receiver_phone": pick("shipping_receiver_phone", "receiver_phone"),
            "shipping_address": pick("shipping_address", "address"),
            "customer_note": pick("customer_note", "note"),
            "items": attrs.get("items") or [],
            "captcha_token": pick("captcha_token", "turnstile_token"),
        }
        errors = {}
        has_identity = bool(resolved["customer_id"]
                            or resolved["customer_phone"]
                            or resolved["contact_platform"])
        if not resolved["customer_name"] and not resolved["customer_id"]:
            errors["customer_name"] = "This field is required."
        # No phone/contact/id = guest checkout (no profile, no points);
        # a phone, when given, resolves/creates the profile.
        if resolved["customer_phone"] and not PHONE_RE.match(
                resolved["customer_phone"]):
            errors["customer_phone"] = "Enter a valid phone number."
        if not resolved["shipping_address"] and not has_identity:
            errors["shipping_address"] = "This field is required."
        if not resolved["items"]:
            errors["items"] = "At least one item is required."
        receiver_phone = resolved["shipping_receiver_phone"]
        if receiver_phone and not PHONE_RE.match(receiver_phone):
            errors["shipping_receiver_phone"] = "Enter a valid phone number."
        if errors:
            raise serializers.ValidationError(errors)
        resolved["customer_phone"] = normalize_phone_value(
            resolved["customer_phone"])
        resolved["shipping_receiver_name"] = (
            resolved["shipping_receiver_name"] or resolved["customer_name"])
        resolved["shipping_receiver_phone"] = normalize_phone_value(
            receiver_phone or resolved["customer_phone"])
        attrs["resolved"] = resolved
        return attrs


class LoginSerializer(serializers.Serializer):
    username = serializers.CharField(max_length=100)
    password = serializers.CharField(write_only=True, trim_whitespace=False)


class UserSerializer(serializers.Serializer):
    id = serializers.IntegerField(read_only=True)
    username = serializers.CharField(read_only=True)
    full_name = serializers.SerializerMethodField()
    staff_id = serializers.IntegerField(read_only=True)
    default_warehouse_id = serializers.SerializerMethodField()
    default_warehouse_name = serializers.SerializerMethodField()
    default_warehouse_code = serializers.SerializerMethodField()
    staff_code = serializers.CharField(source="staff.staff_code", read_only=True,
                                       default=None)
    position_code = serializers.CharField(
        source="staff.staff_position.code", read_only=True, default=None)
    status_code = serializers.CharField(source="user_status.code", read_only=True,
                                        default=None)
    is_staff = serializers.BooleanField(read_only=True)
    is_superuser = serializers.BooleanField(read_only=True)
    must_change_password = serializers.BooleanField(read_only=True)
    last_login_at = serializers.DateTimeField(source="last_login", read_only=True)

    @extend_schema_field(serializers.CharField())
    def get_full_name(self, obj):
        return obj.get_full_name()

    def _warehouse(self, obj):
        staff = getattr(obj, "staff", None)
        if staff is None:
            return None
        wh = getattr(staff, "default_warehouse", None)
        if wh is not None and wh.is_active and wh.deleted_at is None:
            return wh
        return staff.managed_warehouses.filter(
            is_active=True, deleted_at__isnull=True).order_by("id").first()

    @extend_schema_field(serializers.IntegerField(allow_null=True))
    def get_default_warehouse_id(self, obj):
        wh = self._warehouse(obj)
        return wh.id if wh else None

    @extend_schema_field(serializers.CharField(allow_null=True))
    def get_default_warehouse_name(self, obj):
        wh = self._warehouse(obj)
        return wh.warehouse_name if wh else None

    @extend_schema_field(serializers.CharField(allow_null=True))
    def get_default_warehouse_code(self, obj):
        wh = self._warehouse(obj)
        return wh.warehouse_code if wh else None


class AdminOrderItemInputSerializer(serializers.Serializer):
    product_variant_id = serializers.IntegerField(required=False)
    variant_id = serializers.IntegerField(required=False)
    id = serializers.IntegerField(required=False)
    quantity = serializers.DecimalField(
        max_digits=10, decimal_places=2, min_value=Decimal("0.01"),
        max_value=Decimal("9999"))
    # Admin may override the selling price (offline negotiated price);
    # omitted -> variant sale_price.
    unit_price = serializers.DecimalField(
        max_digits=14, decimal_places=2, min_value=Decimal("0"),
        required=False)
    discount_amount = serializers.DecimalField(
        max_digits=14, decimal_places=2, min_value=Decimal("0"),
        required=False, default=Decimal("0"))
    note = serializers.CharField(required=False, allow_blank=True,
                                 allow_null=True)

    def validate(self, attrs):
        variant_id = (attrs.get("product_variant_id")
                      or attrs.get("variant_id") or attrs.get("id"))
        if not variant_id:
            raise serializers.ValidationError(
                {"product_variant_id": "This field is required."})
        attrs["resolved_variant_id"] = variant_id
        return attrs


class AdminOrderCreateSerializer(CustomerIdentityFieldsMixin):
    """Offline/store order created by staff. Stock is NOT deducted at
    creation; it is deducted when the order reaches COMPLETED.
    No customer_id/phone/contact = guest (khách lẻ) order."""

    customer_name = serializers.CharField(max_length=200, required=False, allow_blank=True, allow_null=True)
    full_name = serializers.CharField(max_length=200, required=False, allow_blank=True, allow_null=True)
    customer_phone = serializers.CharField(max_length=20, required=False, allow_blank=True, allow_null=True)
    phone = serializers.CharField(max_length=20, required=False, allow_blank=True, allow_null=True)
    customer_email = serializers.EmailField(required=False,
                                            allow_blank=True)
    shipping_receiver_name = serializers.CharField(max_length=200,
                                                   required=False, allow_blank=True, allow_null=True)
    receiver_name = serializers.CharField(max_length=200, required=False, allow_blank=True, allow_null=True)
    shipping_receiver_phone = serializers.CharField(max_length=20,
                                                    required=False, allow_blank=True, allow_null=True)
    receiver_phone = serializers.CharField(max_length=20, required=False, allow_blank=True, allow_null=True)
    shipping_address = serializers.CharField(required=False,
                                             allow_blank=True)
    address = serializers.CharField(required=False, allow_blank=True)
    source_code = serializers.CharField(max_length=30, required=False)
    source = serializers.CharField(max_length=30, required=False)
    status_code = serializers.CharField(max_length=30, required=False)
    batch_code = serializers.CharField(max_length=50, required=False,
                                       allow_blank=True, allow_null=True)
    batch = serializers.CharField(max_length=50, required=False,
                                  allow_blank=True)
    sale_staff_id = serializers.IntegerField(required=False,
                                             allow_null=True)
    delivery_staff_id = serializers.IntegerField(required=False,
                                                 allow_null=True)
    cash_collector_staff_id = serializers.IntegerField(required=False,
                                                       allow_null=True)
    cash_holder_id = serializers.IntegerField(required=False,
                                              allow_null=True)
    # Staff may also be referenced by exact full name (Excel habit).
    sale_staff_name = serializers.CharField(required=False,
                                            allow_blank=True)
    delivery_staff_name = serializers.CharField(required=False,
                                                allow_blank=True)
    cash_collector_staff_name = serializers.CharField(required=False,
                                                      allow_blank=True)
    cash_holder_name = serializers.CharField(required=False,
                                             allow_blank=True)
    shipping_fee = serializers.DecimalField(
        max_digits=14, decimal_places=2, min_value=Decimal("0"),
        required=False, default=Decimal("0"))
    discount_amount = serializers.DecimalField(
        max_digits=14, decimal_places=2, min_value=Decimal("0"),
        required=False, default=Decimal("0"))
    customer_note = serializers.CharField(required=False, allow_blank=True,
                                          allow_null=True)
    internal_note = serializers.CharField(required=False, allow_blank=True,
                                          allow_null=True)
    note = serializers.CharField(required=False, allow_blank=True,
                                 allow_null=True)
    order_date = serializers.DateTimeField(required=False)
    delivery_date = serializers.DateTimeField(required=False,
                                              allow_null=True)
    items = AdminOrderItemInputSerializer(many=True)

    def validate(self, attrs):
        def pick(*keys):
            for key in keys:
                value = attrs.get(key)
                if value not in (None, ""):
                    return value.strip() if isinstance(value, str) else value
            return None

        resolved = {
            **self.resolve_identity(attrs, pick),
            "customer_name": pick("customer_name", "full_name"),
            "customer_phone": pick("customer_phone", "phone"),
            "customer_email": pick("customer_email"),
            "shipping_receiver_name": pick("shipping_receiver_name",
                                           "receiver_name"),
            "shipping_receiver_phone": pick("shipping_receiver_phone",
                                            "receiver_phone"),
            "shipping_address": pick("shipping_address", "address") or "",
            "source_code": (pick("source_code", "source") or "STORE")
            .upper(),
            "status_code": (pick("status_code") or "NEW").upper(),
            "batch_code": pick("batch_code", "batch"),
            "sale_staff_id": attrs.get("sale_staff_id"),
            "delivery_staff_id": attrs.get("delivery_staff_id"),
            "cash_collector_staff_id": (
                attrs.get("cash_collector_staff_id")
                if attrs.get("cash_collector_staff_id") is not None
                else attrs.get("cash_holder_id")),
            "sale_staff_name": pick("sale_staff_name"),
            "delivery_staff_name": pick("delivery_staff_name"),
            "cash_collector_staff_name": pick(
                "cash_collector_staff_name", "cash_holder_name"),
            "shipping_fee": attrs.get("shipping_fee") or Decimal("0"),
            "discount_amount": attrs.get("discount_amount")
            or Decimal("0"),
            "customer_note": pick("customer_note"),
            "internal_note": pick("internal_note", "note"),
            "order_date": attrs.get("order_date"),
            "delivery_date": attrs.get("delivery_date"),
            "items": attrs.get("items") or [],
        }
        errors = {}
        # Name/phone are optional: contact-only profiles and guest
        # walk-in orders are both valid.
        if resolved["customer_phone"] and not PHONE_RE.match(
                resolved["customer_phone"]):
            errors["customer_phone"] = "Enter a valid phone number."
        if resolved["shipping_receiver_phone"] and not PHONE_RE.match(
                resolved["shipping_receiver_phone"]):
            errors["shipping_receiver_phone"] = \
                "Enter a valid phone number."
        if not resolved["items"]:
            errors["items"] = "At least one item is required."
        if resolved["status_code"] not in ("NEW", "CONFIRMED"):
            errors["status_code"] = (
                "Đơn tạo mới chỉ ở trạng thái NEW hoặc CONFIRMED; "
                "chuyển trạng thái tiếp theo bằng PATCH.")
        if errors:
            raise serializers.ValidationError(errors)
        resolved["customer_phone"] = normalize_phone_value(
            resolved["customer_phone"])
        resolved["shipping_receiver_name"] = (
            resolved["shipping_receiver_name"]
            or resolved["customer_name"])
        resolved["shipping_receiver_phone"] = normalize_phone_value(
            resolved["shipping_receiver_phone"]
            or resolved["customer_phone"])
        attrs["resolved"] = resolved
        return attrs


class AdminOrderUpdateSerializer(CustomerIdentityFieldsMixin):
    status_code = serializers.CharField(max_length=30, required=False)
    order_status_id = serializers.IntegerField(required=False)
    customer_name = serializers.CharField(max_length=200, required=False, allow_blank=True, allow_null=True)
    customer_phone = serializers.CharField(max_length=20, required=False, allow_blank=True, allow_null=True)
    shipping_receiver_name = serializers.CharField(max_length=200,
                                                   required=False, allow_blank=True, allow_null=True)
    shipping_receiver_phone = serializers.CharField(max_length=20,
                                                    required=False, allow_blank=True, allow_null=True)
    shipping_address = serializers.CharField(required=False,
                                             allow_blank=True)
    address = serializers.CharField(required=False, allow_blank=True)
    customer_note = serializers.CharField(required=False, allow_blank=True,
                                          allow_null=True)
    internal_note = serializers.CharField(required=False, allow_blank=True,
                                          allow_null=True)
    note = serializers.CharField(required=False, allow_blank=True,
                                 allow_null=True)
    delivery_date = serializers.DateTimeField(required=False,
                                              allow_null=True)
    order_date = serializers.DateTimeField(required=False)
    sale_staff_id = serializers.IntegerField(required=False,
                                             allow_null=True)
    delivery_staff_id = serializers.IntegerField(required=False,
                                                 allow_null=True)
    cash_collector_staff_id = serializers.IntegerField(required=False,
                                                       allow_null=True)
    cash_holder_id = serializers.IntegerField(required=False,
                                              allow_null=True)
    sale_staff_name = serializers.CharField(required=False,
                                            allow_blank=True)
    delivery_staff_name = serializers.CharField(required=False,
                                                allow_blank=True)
    cash_collector_staff_name = serializers.CharField(required=False,
                                                      allow_blank=True)
    cash_holder_name = serializers.CharField(required=False,
                                             allow_blank=True)
    batch_code = serializers.CharField(max_length=50, required=False,
                                       allow_blank=True, allow_null=True)
    batch = serializers.CharField(max_length=50, required=False,
                                  allow_blank=True)
    source_code = serializers.CharField(max_length=30, required=False)
    source = serializers.CharField(max_length=30, required=False)
    shipping_fee = serializers.DecimalField(
        max_digits=14, decimal_places=2, min_value=Decimal("0"),
        required=False)
    discount_amount = serializers.DecimalField(
        max_digits=14, decimal_places=2, min_value=Decimal("0"),
        required=False)
    # Replace-all order lines when present.
    items = AdminOrderItemInputSerializer(many=True, required=False)
    # Deprecated Excel flags: accepted so old clients do not break,
    # but ignored — status_code is the only workflow input now.
    chot_don = serializers.BooleanField(required=False, write_only=True)
    is_confirmed = serializers.BooleanField(required=False, write_only=True)
    da_giao = serializers.BooleanField(required=False, write_only=True)
    is_delivered = serializers.BooleanField(required=False, write_only=True)
    da_chuyen_quy = serializers.BooleanField(required=False, write_only=True)
    is_cash_remitted = serializers.BooleanField(required=False,
                                                write_only=True)

    def validate(self, attrs):
        if "items" in attrs and not attrs["items"]:
            raise serializers.ValidationError(
                {"items": "At least one item is required."})
        for field in ("customer_phone", "shipping_receiver_phone"):
            value = attrs.get(field)
            if value:
                if not PHONE_RE.match(value):
                    raise serializers.ValidationError(
                        {field: "Enter a valid phone number."})
                attrs[field] = normalize_phone_value(value)
        # Normalise contact identity inputs in place; presence of
        # customer_id (incl. null = back to guest) or a contact pair
        # reassigns the order's customer.
        def pick(*keys):
            for key in keys:
                value = attrs.get(key)
                if value not in (None, ""):
                    return value.strip() if isinstance(value, str) else value
            return None

        if pick("contact_platform", "platform") or pick(
                "contact_handle", "handle", "contact_value"):
            identity = self.resolve_identity(attrs, pick)
            attrs["contact_platform"] = identity["contact_platform"]
            attrs["contact_handle"] = identity["contact_handle"]
        return attrs


class PurchaseItemInputSerializer(serializers.Serializer):
    product_variant_id = serializers.IntegerField(required=False)
    variant_id = serializers.IntegerField(required=False)
    quantity = serializers.DecimalField(max_digits=12, decimal_places=2,
                                        min_value=Decimal("0.01"))
    unit_cost = serializers.DecimalField(max_digits=14, decimal_places=2,
                                         min_value=Decimal("0"))
    discount_amount = serializers.DecimalField(
        max_digits=14, decimal_places=2, min_value=Decimal("0"),
        required=False, default=Decimal("0"))

    def validate(self, attrs):
        variant_id = attrs.get("product_variant_id") or attrs.get("variant_id")
        if not variant_id:
            raise serializers.ValidationError(
                {"product_variant_id": "This field is required."})
        attrs["resolved_variant_id"] = variant_id
        return attrs


class PurchaseCreateSerializer(serializers.Serializer):
    # The admin UI sends a free-text supplier_name (optional) and may
    # omit warehouse_id; ids stay supported for API clients.
    supplier_id = serializers.IntegerField(required=False, allow_null=True)
    supplier_name = serializers.CharField(max_length=255, required=False,
                                          allow_blank=True)
    warehouse_id = serializers.IntegerField(required=False, allow_null=True)
    warehouse_name = serializers.CharField(max_length=255, required=False,
                                           allow_blank=True)
    discount_amount = serializers.DecimalField(
        max_digits=14, decimal_places=2, required=False, min_value=0)
    imported_by_id = serializers.IntegerField(required=False,
                                              allow_null=True)
    imported_by_name = serializers.CharField(max_length=255, required=False,
                                             allow_blank=True)
    purchase_batch = serializers.CharField(max_length=50, required=False,
                                           allow_blank=True)
    restock_lot_id = serializers.IntegerField(required=False, allow_null=True)
    items = PurchaseItemInputSerializer(many=True)
    status_code = serializers.CharField(max_length=30, required=False)
    batch_code = serializers.CharField(max_length=50, required=False,
                                       allow_blank=True)
    batch = serializers.CharField(max_length=50, required=False,
                                  allow_blank=True)
    purchase_staff_id = serializers.IntegerField(required=False,
                                                 allow_null=True)
    is_cash_returned = serializers.BooleanField(required=False)
    da_chuyen_lai = serializers.BooleanField(required=False)
    purchase_date = serializers.DateTimeField(required=False)
    received_date = serializers.DateTimeField(required=False, allow_null=True)
    note = serializers.CharField(required=False, allow_blank=True)

    def validate_items(self, value):
        if not value:
            raise serializers.ValidationError("At least one item is required.")
        return value


class PurchaseSerializer(serializers.ModelSerializer):
    status_code = serializers.CharField(source="purchase_status.code",
                                        read_only=True)
    purchase_staff_name = serializers.CharField(
        source="purchase_staff.full_name", read_only=True, default=None)
    is_cash_returned = serializers.SerializerMethodField()
    # Money split for the admin UI: product_subtotal is the gross
    # sum(quantity * unit_cost); discount_amount is everything taken
    # off it (per-line discounts + order-level discount), i.e.
    # product_subtotal - total_amount.
    product_subtotal = serializers.SerializerMethodField()
    discount_amount = serializers.SerializerMethodField()
    total_quantity = serializers.SerializerMethodField()
    items = serializers.SerializerMethodField()
    restock_lot_code = serializers.CharField(
        source="restock_lot.code", read_only=True, default=None)
    restock_lot_source_batch_code = serializers.CharField(
        source="restock_lot.source_batch.code", read_only=True,
        default=None)

    @extend_schema_field(serializers.BooleanField())
    def get_is_cash_returned(self, obj):
        return obj.cash_returned_at is not None

    def _live_items(self, obj):
        return [item for item in obj.items.all()
                if item.deleted_at is None]

    def _product_subtotal(self, obj):
        gross = sum((Decimal(item.quantity) * Decimal(item.unit_cost)
                     for item in self._live_items(obj)), Decimal("0"))
        return gross.quantize(Decimal("0.01"))

    @extend_schema_field(serializers.CharField())
    def get_product_subtotal(self, obj):
        return str(self._product_subtotal(obj))

    @extend_schema_field(serializers.CharField())
    def get_discount_amount(self, obj):
        discount = self._product_subtotal(obj) \
            - Decimal(obj.total_amount or 0)
        return str(discount.quantize(Decimal("0.01")))

    @extend_schema_field(serializers.CharField())
    def get_total_quantity(self, obj):
        total = sum((Decimal(item.quantity)
                     for item in self._live_items(obj)), Decimal("0"))
        return str(total)

    class Meta:
        model = Purchase
        fields = ["id", "purchase_no", "supplier_id", "warehouse_id",
                  "purchase_staff_id", "purchase_staff_name", "status_code",
                  "inventory_transaction_id",
                  "supplier_name_snapshot", "warehouse_name_snapshot",
                  "purchase_date", "received_date", "total_amount",
                  "product_subtotal", "discount_amount", "total_quantity",
                  "batch_code", "restock_lot_id", "restock_lot_code",
                  "restock_lot_source_batch_code",
                  "cash_returned_at", "is_cash_returned",
                  "note", "created_at", "items"]

    @extend_schema_field(serializers.ListField(child=serializers.DictField()))
    def get_items(self, obj):
        return [{
            "id": item.id,
            "product_variant_id": item.product_variant_id,
            "sku_snapshot": item.sku_snapshot,
            "product_name_snapshot": item.product_name_snapshot,
            "quantity": str(item.quantity),
            "unit_cost": str(item.unit_cost),
            "discount_amount": str(item.discount_amount),
            "subtotal": str(item.subtotal),
        } for item in self._live_items(obj)]


class AdjustmentItemInputSerializer(serializers.Serializer):
    product_variant_id = serializers.IntegerField(required=False)
    variant_id = serializers.IntegerField(required=False)
    actual_quantity = serializers.DecimalField(max_digits=12, decimal_places=2,
                                               min_value=Decimal("0"))

    def validate(self, attrs):
        variant_id = attrs.get("product_variant_id") or attrs.get("variant_id")
        if not variant_id:
            raise serializers.ValidationError(
                {"product_variant_id": "This field is required."})
        attrs["resolved_variant_id"] = variant_id
        return attrs


class AdjustmentCreateSerializer(serializers.Serializer):
    warehouse_id = serializers.IntegerField()
    adjustment_reason_id = serializers.IntegerField(required=False)
    reason_code = serializers.CharField(max_length=30, required=False)
    items = AdjustmentItemInputSerializer(many=True)
    note = serializers.CharField(required=False, allow_blank=True)

    def validate_items(self, value):
        if not value:
            raise serializers.ValidationError("At least one item is required.")
        return value


class StockAdjustmentSerializer(serializers.ModelSerializer):
    reason_code = serializers.CharField(source="adjustment_reason.code",
                                        read_only=True)
    items = serializers.SerializerMethodField()

    class Meta:
        model = StockAdjustment
        fields = ["id", "adjustment_no", "warehouse_id", "adjustment_staff_id",
                  "reason_code", "inventory_transaction_id", "adjustment_date",
                  "note", "created_at", "items"]

    @extend_schema_field(serializers.ListField(child=serializers.DictField()))
    def get_items(self, obj):
        return [{
            "id": item.id,
            "product_variant_id": item.product_variant_id,
            "sku_snapshot": item.sku_snapshot,
            "product_name_snapshot": item.product_name_snapshot,
            "system_quantity": str(item.system_quantity),
            "actual_quantity": str(item.actual_quantity),
            "adjustment_quantity": str(item.adjustment_quantity),
        } for item in obj.items.all()]


class InventoryRowSerializer(serializers.Serializer):
    id = serializers.IntegerField(read_only=True)
    warehouse_id = serializers.IntegerField(read_only=True)
    warehouse_code = serializers.CharField(source="warehouse.warehouse_code",
                                           read_only=True)
    warehouse_name = serializers.CharField(source="warehouse.warehouse_name",
                                           read_only=True)
    # Stock is held per person: the warehouse manager is that person.
    staff_id = serializers.IntegerField(
        source="warehouse.manager_staff_id", read_only=True, default=None)
    staff_name = serializers.CharField(
        source="warehouse.manager_staff.full_name", read_only=True,
        default=None)
    person_id = serializers.IntegerField(
        source="warehouse.manager_staff_id", read_only=True, default=None)
    person_name = serializers.CharField(
        source="warehouse.manager_staff.full_name", read_only=True,
        default=None)
    product_variant_id = serializers.IntegerField(read_only=True)
    variant_id = serializers.IntegerField(source="product_variant_id",
                                          read_only=True)
    sku = serializers.CharField(source="product_variant.sku", read_only=True)
    product_id = serializers.IntegerField(source="product_variant.product_id",
                                         read_only=True)
    product_name = serializers.CharField(source="product_variant.product.name",
                                         read_only=True)
    product_slug = serializers.CharField(source="product_variant.product.slug",
                                         read_only=True, default=None)
    category_id = serializers.IntegerField(
        source="product_variant.product.category_id", read_only=True)
    category_code = serializers.CharField(
        source="product_variant.product.category.code", read_only=True)
    category_name = serializers.CharField(
        source="product_variant.product.category.name", read_only=True)
    volume_ml = serializers.IntegerField(
        source="product_variant.volume_ml", read_only=True, default=None)
    is_bundle = serializers.BooleanField(
        source="product_variant.product.is_bundle", read_only=True)
    is_track_inventory = serializers.BooleanField(
        source="product_variant.is_track_inventory", read_only=True)
    quantity = serializers.DecimalField(max_digits=12, decimal_places=2,
                                        read_only=True)
    stock_alert = serializers.IntegerField(source="product_variant.stock_alert",
                                           read_only=True)
    is_low_stock = serializers.SerializerMethodField()
    updated_at = serializers.DateTimeField(read_only=True)

    @extend_schema_field(serializers.BooleanField())
    def get_is_low_stock(self, obj):
        return (obj.quantity or Decimal("0")) <= Decimal(
            obj.product_variant.stock_alert or 0)


class InventoryHistorySerializer(serializers.Serializer):
    """One ledger line; quantity/delta are signed (+in / -out)."""

    id = serializers.IntegerField(read_only=True)
    transaction_no = serializers.CharField(
        source="inventory_transaction.transaction_no", read_only=True)
    transaction_date = serializers.DateTimeField(
        source="inventory_transaction.transaction_date", read_only=True)
    type_code = serializers.CharField(
        source="inventory_transaction.inventory_transaction_type.code",
        read_only=True)
    type_name = serializers.CharField(
        source="inventory_transaction.inventory_transaction_type.name",
        read_only=True)
    reference_type = serializers.CharField(
        source="inventory_transaction.reference_type", read_only=True)
    reference_id = serializers.IntegerField(
        source="inventory_transaction.reference_id", read_only=True)
    warehouse_id = serializers.IntegerField(read_only=True)
    warehouse_code = serializers.CharField(
        source="warehouse.warehouse_code", read_only=True)
    warehouse_name = serializers.CharField(
        source="warehouse.warehouse_name", read_only=True)
    staff_id = serializers.IntegerField(
        source="warehouse.manager_staff_id", read_only=True, default=None)
    staff_name = serializers.CharField(
        source="warehouse.manager_staff.full_name", read_only=True,
        default=None)
    product_variant_id = serializers.IntegerField(read_only=True)
    product_id = serializers.IntegerField(
        source="product_variant.product_id", read_only=True)
    product_name = serializers.CharField(
        source="product_variant.product.name", read_only=True)
    sku = serializers.CharField(source="product_variant.sku",
                                read_only=True)
    quantity = serializers.SerializerMethodField()
    delta = serializers.SerializerMethodField()
    movement_code = serializers.CharField(
        source="inventory_movement.code", read_only=True)
    note = serializers.SerializerMethodField()

    def _signed(self, obj):
        quantity = obj.quantity or Decimal("0")
        signed = quantity if obj.inventory_movement.code == "IN" \
            else -quantity
        return str(signed)

    @extend_schema_field(serializers.CharField())
    def get_quantity(self, obj):
        return self._signed(obj)

    @extend_schema_field(serializers.CharField())
    def get_delta(self, obj):
        return self._signed(obj)

    @extend_schema_field(serializers.CharField(allow_null=True))
    def get_note(self, obj):
        return obj.note or obj.inventory_transaction.note


class BatchOptionSerializer(serializers.Serializer):
    batch_code = serializers.CharField(read_only=True)
    orders_count = serializers.IntegerField(read_only=True)
    completed_orders_count = serializers.IntegerField(read_only=True)


class HealthSerializer(serializers.Serializer):
    status = serializers.CharField(read_only=True)
    service = serializers.CharField(read_only=True)
    time = serializers.DateTimeField(read_only=True)


class CsrfSerializer(serializers.Serializer):
    csrf_token = serializers.CharField(read_only=True)


class SalesReportSerializer(serializers.Serializer):
    period = serializers.CharField(read_only=True)
    date_from = serializers.DateField(read_only=True)
    date_to = serializers.DateField(read_only=True)
    totals = serializers.DictField(read_only=True)
    by_product = serializers.ListField(read_only=True)
    by_status = serializers.ListField(read_only=True)


class PurchaseUpdateSerializer(serializers.Serializer):
    """PATCH /admin/purchases/<id>/ — every field optional.

    ``discount_amount`` is the order-level discount (same meaning as
    POST): total = sum(line subtotals) - discount_amount, where each
    line subtotal is quantity * unit_cost - line discount. When
    ``items`` is sent it replaces all lines; stock is adjusted by
    the delta (see AdminPurchaseDetailView.patch).
    """

    status_code = serializers.CharField(max_length=30, required=False)
    supplier_id = serializers.IntegerField(required=False, allow_null=True)
    supplier_name = serializers.CharField(max_length=255, required=False,
                                          allow_blank=True)
    warehouse_id = serializers.IntegerField(required=False, allow_null=True)
    discount_amount = serializers.DecimalField(
        max_digits=14, decimal_places=2, required=False,
        min_value=Decimal("0"))
    purchase_date = serializers.DateTimeField(required=False)
    received_date = serializers.DateTimeField(required=False,
                                              allow_null=True)
    items = PurchaseItemInputSerializer(many=True, required=False)
    batch_code = serializers.CharField(max_length=50, required=False,
                                       allow_blank=True, allow_null=True)
    batch = serializers.CharField(max_length=50, required=False,
                                  allow_blank=True)
    restock_lot_id = serializers.IntegerField(required=False, allow_null=True)
    note = serializers.CharField(required=False, allow_blank=True,
                                 allow_null=True)
    is_cash_returned = serializers.BooleanField(required=False)
    da_chuyen_lai = serializers.BooleanField(required=False)
    purchase_staff_id = serializers.IntegerField(required=False,
                                                 allow_null=True)

    def validate_items(self, value):
        if not value:
            raise serializers.ValidationError("At least one item is required.")
        return value


class TransferItemInputSerializer(serializers.Serializer):
    product_variant_id = serializers.IntegerField(required=False)
    variant_id = serializers.IntegerField(required=False)
    quantity = serializers.DecimalField(max_digits=12, decimal_places=2,
                                        min_value=Decimal("0.01"))

    def validate(self, attrs):
        variant_id = attrs.get("product_variant_id") or attrs.get("variant_id")
        if not variant_id:
            raise serializers.ValidationError(
                {"product_variant_id": "This field is required."})
        attrs["resolved_variant_id"] = variant_id
        return attrs


class TransferCreateSerializer(serializers.Serializer):
    # Chia hàng is by person in Excel: either warehouse ids or staff ids
    # (resolved to each staff member's default/person warehouse).
    source_warehouse_id = serializers.IntegerField(required=False,
                                                   allow_null=True)
    destination_warehouse_id = serializers.IntegerField(required=False,
                                                        allow_null=True)
    from_staff_id = serializers.IntegerField(required=False, allow_null=True)
    to_staff_id = serializers.IntegerField(required=False, allow_null=True)
    source_staff_id = serializers.IntegerField(required=False,
                                               allow_null=True)
    destination_staff_id = serializers.IntegerField(required=False,
                                                    allow_null=True)
    items = TransferItemInputSerializer(many=True, required=False)
    # Admin UI single-line form aliases.
    from_warehouse_id = serializers.IntegerField(required=False,
                                                 allow_null=True)
    to_warehouse_id = serializers.IntegerField(required=False,
                                               allow_null=True)
    from_staff_name = serializers.CharField(required=False, allow_blank=True)
    to_staff_name = serializers.CharField(required=False, allow_blank=True)
    product_variant_id = serializers.IntegerField(required=False,
                                                  allow_null=True)
    variant_id = serializers.IntegerField(required=False, allow_null=True)
    quantity = serializers.DecimalField(max_digits=12, decimal_places=2,
                                        required=False,
                                        min_value=Decimal("0.01"))
    reason_code = serializers.CharField(max_length=30, required=False)
    transfer_reason_id = serializers.IntegerField(required=False)
    received_staff_id = serializers.IntegerField(required=False,
                                                 allow_null=True)
    transfer_date = serializers.DateTimeField(required=False)
    note = serializers.CharField(required=False, allow_blank=True)

    def validate(self, attrs):
        attrs["source_warehouse_id"] = (
            attrs.get("source_warehouse_id")
            or attrs.get("from_warehouse_id"))
        attrs["destination_warehouse_id"] = (
            attrs.get("destination_warehouse_id")
            or attrs.get("to_warehouse_id"))
        if (attrs.get("source_warehouse_id")
                and attrs.get("source_warehouse_id")
                == attrs.get("destination_warehouse_id")):
            raise serializers.ValidationError(
                {"destination_warehouse_id":
                 "Source and destination warehouses must differ."})
        if not attrs.get("items"):
            variant_id = (attrs.get("product_variant_id")
                          or attrs.get("variant_id"))
            if variant_id and attrs.get("quantity"):
                attrs["items"] = [{
                    "product_variant_id": variant_id,
                    "quantity": attrs["quantity"],
                    "resolved_variant_id": variant_id,
                }]
            else:
                raise serializers.ValidationError(
                    {"items": "At least one item is required."})
        return attrs


class TransferUpdateSerializer(serializers.Serializer):
    """PATCH /admin/transfers/<id>/ — every field optional.

    When ``items`` is sent it replaces all lines; stock is adjusted
    by the delta on both warehouses (see
    AdminTransferDetailView.patch). ``status_code`` CANCELLED
    reverses the stock move, leaving CANCELLED re-applies it.
    """

    status_code = serializers.CharField(max_length=30, required=False)
    note = serializers.CharField(required=False, allow_blank=True,
                                 allow_null=True)
    items = TransferItemInputSerializer(many=True, required=False)
    source_warehouse_id = serializers.IntegerField(required=False,
                                                   allow_null=True)
    destination_warehouse_id = serializers.IntegerField(required=False,
                                                        allow_null=True)
    transfer_date = serializers.DateTimeField(required=False)
    received_staff_id = serializers.IntegerField(required=False,
                                                 allow_null=True)
    transfer_staff_id = serializers.IntegerField(required=False,
                                                 allow_null=True)

    def validate_items(self, value):
        if not value:
            raise serializers.ValidationError("At least one item is required.")
        return value


class TransferSerializer(serializers.ModelSerializer):
    status_code = serializers.CharField(source="transfer_status.code",
                                        read_only=True)
    reason_code = serializers.CharField(source="transfer_reason.code",
                                        read_only=True, default=None)
    # Chia hàng is per person: source/destination staff are the
    # managers of the two warehouses.
    source_staff_id = serializers.IntegerField(
        source="source_warehouse.manager_staff_id", read_only=True,
        default=None)
    source_staff_name = serializers.CharField(
        source="source_warehouse.manager_staff.full_name", read_only=True,
        default=None)
    destination_staff_id = serializers.IntegerField(
        source="destination_warehouse.manager_staff_id", read_only=True,
        default=None)
    destination_staff_name = serializers.CharField(
        source="destination_warehouse.manager_staff.full_name",
        read_only=True, default=None)
    transfer_staff_name = serializers.CharField(
        source="transfer_staff.full_name", read_only=True, default=None)
    received_staff_name = serializers.CharField(
        source="received_staff.full_name", read_only=True, default=None)
    total_quantity = serializers.SerializerMethodField()
    items = serializers.SerializerMethodField()

    def _live_items(self, obj):
        return [item for item in obj.items.all()
                if item.deleted_at is None]

    @extend_schema_field(serializers.CharField())
    def get_total_quantity(self, obj):
        total = sum((Decimal(item.quantity)
                     for item in self._live_items(obj)), Decimal("0"))
        return str(total)

    class Meta:
        model = Transfer
        fields = ["id", "transfer_no", "source_warehouse_id",
                  "destination_warehouse_id", "source_staff_id",
                  "source_staff_name", "destination_staff_id",
                  "destination_staff_name", "transfer_staff_id",
                  "transfer_staff_name", "received_staff_id",
                  "received_staff_name", "reason_code", "status_code",
                  "inventory_transaction_id",
                  "source_warehouse_snapshot",
                  "destination_warehouse_snapshot", "transfer_date",
                  "total_quantity", "note", "created_at", "items"]

    @extend_schema_field(serializers.ListField(
        child=serializers.DictField()))
    def get_items(self, obj):
        return [{
            "id": item.id,
            "product_variant_id": item.product_variant_id,
            "sku_snapshot": item.sku_snapshot,
            "product_name_snapshot": item.product_name_snapshot,
            "quantity": str(item.quantity),
        } for item in self._live_items(obj)]


class MoneyBagTransactionSerializer(serializers.ModelSerializer):
    from_staff_name = serializers.CharField(source="from_staff.full_name",
                                            read_only=True, default=None)
    to_staff_name = serializers.CharField(source="to_staff.full_name",
                                          read_only=True, default=None)

    class Meta:
        model = MoneyBagTransaction
        fields = ["id", "transaction_no", "transaction_type", "amount",
                  "from_staff_id", "from_staff_name", "to_staff_id",
                  "to_staff_name", "batch_code", "transaction_date",
                  "note", "created_at"]


class MoneyBagCreateSerializer(serializers.Serializer):
    transaction_type = serializers.ChoiceField(
        choices=["CAPITAL", "WITHDRAWAL", "FUND_TRANSFER"])
    amount = serializers.DecimalField(max_digits=14, decimal_places=2,
                                      min_value=Decimal("0.01"))
    from_staff_id = serializers.IntegerField(required=False, allow_null=True)
    to_staff_id = serializers.IntegerField(required=False, allow_null=True)
    transaction_date = serializers.DateTimeField(required=False)
    batch_code = serializers.CharField(max_length=50, required=False,
                                       allow_blank=True, allow_null=True)
    batch = serializers.CharField(max_length=50, required=False,
                                  allow_blank=True)
    note = serializers.CharField(required=False, allow_blank=True)

    def validate(self, attrs):
        attrs["batch_code"] = (attrs.get("batch_code")
                               or attrs.get("batch") or None)
        if (attrs["transaction_type"] == "FUND_TRANSFER"
                and not attrs.get("from_staff_id")):
            raise serializers.ValidationError(
                {"from_staff_id":
                 "Required for FUND_TRANSFER (chuyển quỹ)."})
        return attrs


class CustomerSerializer(serializers.ModelSerializer):
    """Admin customer shape.  Stats/tier come from completed orders
    (attached in bulk by api.customer_services.attach_stats; computed
    on the fly for single objects)."""

    contacts = serializers.SerializerMethodField()
    tier = serializers.SerializerMethodField()
    tier_label = serializers.SerializerMethodField()
    completed_orders = serializers.SerializerMethodField()
    total_product_amount = serializers.SerializerMethodField()
    total_items = serializers.SerializerMethodField()
    first_order_at = serializers.SerializerMethodField()
    last_order_at = serializers.SerializerMethodField()
    latest_address = serializers.SerializerMethodField()
    possible_duplicates = serializers.SerializerMethodField()
    is_guest = serializers.SerializerMethodField()

    def _ensure(self, obj):
        if not hasattr(obj, "_stats"):
            from api import customer_services
            customer_services.attach_stats([obj])
            customer_services.attach_duplicates([obj])
        return obj

    @extend_schema_field(serializers.ListField(
        child=serializers.DictField()))
    def get_contacts(self, obj):
        from api import customer_services
        return customer_services.contacts_payload(self._ensure(obj))

    @extend_schema_field(serializers.CharField())
    def get_tier(self, obj):
        return self._ensure(obj)._tier

    @extend_schema_field(serializers.CharField())
    def get_tier_label(self, obj):
        from api.customer_services import TIER_LABELS
        return TIER_LABELS[self._ensure(obj)._tier]

    @extend_schema_field(serializers.IntegerField())
    def get_completed_orders(self, obj):
        return self._ensure(obj)._stats["completed_orders"]

    @extend_schema_field(serializers.DecimalField(
        max_digits=14, decimal_places=2))
    def get_total_product_amount(self, obj):
        return str(self._ensure(obj)._stats["total_product_amount"])

    @extend_schema_field(serializers.FloatField())
    def get_total_items(self, obj):
        qty = self._ensure(obj)._stats["total_items"]
        return int(qty) if qty == int(qty) else float(qty)

    @extend_schema_field(serializers.DateTimeField(allow_null=True))
    def get_first_order_at(self, obj):
        value = self._ensure(obj)._stats["first_order_at"]
        return value.isoformat() if value else None

    @extend_schema_field(serializers.DateTimeField(allow_null=True))
    def get_last_order_at(self, obj):
        value = self._ensure(obj)._stats["last_order_at"]
        return value.isoformat() if value else None

    @extend_schema_field(serializers.CharField(allow_null=True))
    def get_latest_address(self, obj):
        return self._ensure(obj)._stats["latest_address"]

    @extend_schema_field(serializers.ListField(
        child=serializers.DictField()))
    def get_possible_duplicates(self, obj):
        self._ensure(obj)
        return getattr(obj, "_possible_duplicates", [])

    @extend_schema_field(serializers.BooleanField())
    def get_is_guest(self, obj):
        return False

    class Meta:
        model = Customer
        fields = ["id", "customer_code", "full_name", "phone", "email",
                  "contacts", "tier", "tier_label", "completed_orders",
                  "total_product_amount", "total_items", "loyalty_points",
                  "note", "offer_note", "first_order_at", "last_order_at",
                  "latest_address", "possible_duplicates", "is_guest",
                  "total_orders", "total_spent", "is_active", "created_at",
                  "updated_at"]


class RedeemPointsSerializer(serializers.Serializer):
    points = serializers.IntegerField(min_value=1)
    product_variant_id = serializers.IntegerField(required=False,
                                                  allow_null=True)
    variant_id = serializers.IntegerField(required=False, allow_null=True)
    quantity = serializers.DecimalField(max_digits=10, decimal_places=2,
                                        min_value=Decimal("0.01"),
                                        required=False,
                                        default=Decimal("1"))
    note = serializers.CharField(required=False, allow_blank=True)


class RecipeSerializer(serializers.ModelSerializer):
    image_url = serializers.SerializerMethodField()
    image_file_url = serializers.SerializerMethodField()
    product_slug = serializers.CharField(source="product.slug",
                                         read_only=True, default=None)
    product_name = serializers.CharField(source="product.name",
                                         read_only=True, default=None)

    class Meta:
        model = Recipe
        fields = ["id", "name", "slug", "description", "ingredients",
                  "instructions", "image_url", "image_file_url",
                  "is_active", "sort_order", "product_id", "product_slug",
                  "product_name"]

    @extend_schema_field(serializers.CharField(allow_null=True))
    def get_image_url(self, obj):
        return _file_url(self, obj) or obj.image_url

    @extend_schema_field(serializers.CharField(allow_null=True))
    def get_image_file_url(self, obj):
        return _file_url(self, obj)


class UnitSerializer(serializers.ModelSerializer):
    class Meta:
        model = Unit
        fields = ["id", "code", "name", "description", "sort_order",
                  "is_active"]


class WarehouseSerializer(serializers.ModelSerializer):
    code = serializers.CharField(source="warehouse_code", read_only=True)
    name = serializers.CharField(source="warehouse_name", read_only=True)
    manager_staff_name = serializers.CharField(
        source="manager_staff.full_name", read_only=True, default=None)
    manager_staff_code = serializers.CharField(
        source="manager_staff.staff_code", read_only=True, default=None)

    class Meta:
        model = Warehouse
        fields = ["id", "warehouse_code", "warehouse_name", "code", "name",
                  "manager_staff_id", "manager_staff_name",
                  "manager_staff_code", "phone", "address", "description",
                  "is_active"]


class SupplierSerializer(serializers.ModelSerializer):
    code = serializers.CharField(source="supplier_code", read_only=True)
    name = serializers.CharField(source="supplier_name", read_only=True)

    class Meta:
        model = Supplier
        fields = ["id", "supplier_code", "supplier_name", "code", "name",
                  "supplier_type_id", "contact_name", "phone", "email",
                  "address", "tax_code", "note", "is_active"]
