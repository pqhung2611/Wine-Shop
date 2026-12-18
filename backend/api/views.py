"""API views: public catalog/order, session auth, staff admin.

All responses use the ApiResponse envelope ({success, message, data}).
Public endpoints are AllowAny + throttled; admin endpoints require an
authenticated active staff account (shared.permissions.IsStaff).
"""

import logging
from datetime import datetime, time, timedelta
from decimal import Decimal

from django.conf import settings
from django.contrib.auth import authenticate, get_user_model, login, logout
from django.db import connection, transaction
from django.db.models import Count, F, Min, Prefetch, Q, Sum
from django.db.models.functions import ExtractMonth, ExtractYear
from django.shortcuts import get_object_or_404
from django.utils import timezone
from django.views.decorators.csrf import ensure_csrf_cookie
from rest_framework import status
from rest_framework.permissions import AllowAny, IsAuthenticated
from rest_framework.throttling import ScopedRateThrottle
from drf_spectacular.utils import extend_schema
from rest_framework.views import APIView

from api import batches, customer_services, querying, services
from api.audit import write_audit as audit
from api.serializers import (
    AdjustmentCreateSerializer,
    TransferSerializer,
    TransferCreateSerializer,
    TransferUpdateSerializer,
    RedeemPointsSerializer,
    PurchaseUpdateSerializer,
    MoneyBagTransactionSerializer,
    MoneyBagCreateSerializer,
    CustomerSerializer,
    AdminOrderCreateSerializer,
    AdminOrderUpdateSerializer,
    BrandSerializer,
    CsrfSerializer,
    HealthSerializer,
    CategorySerializer,
    InventoryRowSerializer,
    LoginSerializer,
    OrderSerializer,
    ProductSerializer,
    PublicOrderCreateSerializer,
    PurchaseCreateSerializer,
    PurchaseSerializer,
    SalesReportSerializer,
    StockAdjustmentSerializer,
    UserSerializer,
)
from apps.catalog.models import Brand, Category, Product, ProductImage, ProductVariant
from apps.combo.models import ComboItem
from apps.customer.models import Customer
from apps.inventory.models import AdjustmentReason, StockAdjustment, StockAdjustmentItem
from apps.orders.models import Order, OrderItem, OrderSource, OrderStatus
from apps.purchase.models import Purchase, PurchaseItem, PurchaseStatus, Supplier
from apps.staff.models import Staff
from apps.users.models import LoginHistory
from apps.system.models import MoneyBagTransaction, RestockLot
from apps.transfer.models import Transfer, TransferItem, TransferReason, TransferStatus
from apps.warehouse.models import Warehouse, WarehouseInventory
from shared.pagination.pagination import StandardPagination
from shared.permissions.permissions import IsStaff
from shared.responses.responses import ApiResponse

logger = logging.getLogger(__name__)
User = get_user_model()


def paginate(request, view, queryset, serializer_class):
    paginator = StandardPagination()
    page = paginator.paginate_queryset(queryset, request, view=view)
    if page is not None:
        return paginator.get_paginated_response(
            serializer_class(page, many=True,
                             context={"request": request}).data)
    return ApiResponse.success(
        data=serializer_class(queryset, many=True,
                              context={"request": request}).data)


def variant_prefetches():
    """Prefetches serializers need: images, bundle components (+their
    stock) and own stock rows — keeps product lists N+1-free."""
    return [
        Prefetch(
            "images",
            queryset=ProductImage.objects.filter(deleted_at__isnull=True)
            .select_related("image_type")
            .order_by("-is_thumbnail", "display_order", "id")),
        Prefetch(
            "combo_items",
            queryset=ComboItem.objects.filter(deleted_at__isnull=True)
            .select_related("component_variant",
                            "component_variant__product")
            .prefetch_related("component_variant__inventory_rows")
            .order_by("display_order", "id")),
        Prefetch("inventory_rows",
                 queryset=WarehouseInventory.objects.all()),
    ]


def category_ids_with_children(value):
    """Category ids matching slug/code/id plus all descendants, so
    filtering by the parent 'jagermeister' includes combo/gift-box/..."""
    query = Q(slug=value) | Q(code=value)
    if str(value).isdigit():
        query |= Q(pk=int(value))
    matched = list(Category.objects.filter(
        query, deleted_at__isnull=True).values_list("id", flat=True))
    if not matched:
        return []
    ids = set(matched)
    frontier = matched
    while frontier:
        children = list(Category.objects.filter(
            parent_id__in=frontier, deleted_at__isnull=True)
            .exclude(id__in=ids).values_list("id", flat=True))
        ids.update(children)
        frontier = children
    return list(ids)


def apply_category_filter(qs, request, field="category_id"):
    value = querying.param(request, "category", "category_id",
                           "category_slug", "category_code")
    if value:
        qs = qs.filter(**{f"{field}__in": category_ids_with_children(value)})
    return qs


def insufficient_stock_response(exc):
    return ApiResponse.error(
        message=str(exc),
        errors={"items": str(exc),
                "insufficient_stock": exc.details},
        status_code=status.HTTP_400_BAD_REQUEST)


def bundle_configuration_response(exc):
    return ApiResponse.error(
        message=str(exc), errors={"items": str(exc)},
        status_code=status.HTTP_400_BAD_REQUEST)


def points_for_subtotal(subtotal):
    # Kept for compatibility; points are credited on COMPLETED based
    # on product_total via customer_services.
    return customer_services.points_for_product_total(subtotal)


# Canonical order sources; offline aliases collapse to STORE.
ORDER_SOURCE_NAMES = {"WEBSITE": "Website", "STORE": "Tại cửa hàng",
                      "FACEBOOK": "Facebook", "ZALO": "Zalo",
                      "PHONE": "Điện thoại"}
ORDER_SOURCE_ALIASES = {"OFFLINE": "STORE", "IN_STORE": "STORE",
                        "ADMIN": "STORE", "WALK_IN": "STORE"}


def canonical_source_code(code):
    code = (code or "STORE").strip().upper()
    return ORDER_SOURCE_ALIASES.get(code, code)


def resolve_order_source(code):
    """OrderSource for a code/alias, or None when unknown."""
    code = canonical_source_code(code)
    if code not in ORDER_SOURCE_NAMES:
        return None
    return services.get_or_create_lookup(
        OrderSource, code, ORDER_SOURCE_NAMES[code])


def order_queryset():
    return (Order.objects.filter(deleted_at__isnull=True)
            .select_related("order_status", "order_source", "customer",
                            "sale_staff", "delivery_staff",
                            "cash_collector_staff")
            .prefetch_related(
                Prefetch(
                    "items",
                    queryset=OrderItem.objects.filter(
                        deleted_at__isnull=True).order_by("id")),
                Prefetch(
                    "customer__contacts",
                    queryset=customer_services.CustomerContact.objects
                    .filter(deleted_at__isnull=True)
                    .select_related("contact_platform")
                    .order_by("-is_primary", "id"))))


def fetch_order_variants(variant_ids, public=False):
    qs = (ProductVariant.objects.filter(
        id__in=variant_ids, deleted_at__isnull=True,
        product__deleted_at__isnull=True)
        .select_related("product")
        .prefetch_related(Prefetch(
            "combo_items",
            queryset=ComboItem.objects.filter(deleted_at__isnull=True)
            .select_related("component_variant",
                            "component_variant__product")
            .order_by("display_order", "id"))))
    if public:
        qs = qs.filter(
            is_active=True, product__is_active=True).filter(
            Q(product__status__isnull=True)
            | Q(product__status__code="ACTIVE")).filter(
            Q(status__isnull=True) | Q(status__code="ACTIVE"))
    return {v.id: v for v in qs}


def build_order_lines(items_data, variants,
                      allow_price_override=False):
    """Validate lines + bundle config; return (lines, subtotal,
    line_discount_total). Each line is a dict ready for OrderItem.
    Raises BundleConfigurationError for unconfigured bundles and
    OrderWorkflowError for a line discount above its gross."""
    lines = []
    subtotal = Decimal("0")
    line_discount_total = Decimal("0")
    for item in items_data:
        variant = variants[item["resolved_variant_id"]]
        quantity = Decimal(item["quantity"])
        if allow_price_override and item.get("unit_price") is not None:
            unit_price = services.money(item["unit_price"])
        else:
            # Public orders always price server-side.
            unit_price = services.money(variant.sale_price or 0)
        gross = services.money(unit_price * quantity)
        discount = services.money(item.get("discount_amount") or 0)
        if discount > gross:
            raise services.OrderWorkflowError(
                f"Giảm giá dòng {variant.sku} vượt quá thành tiền.",
                field="items")
        line_subtotal = services.money(gross - discount)
        subtotal += gross
        line_discount_total += discount
        bundle_note = services.bundle_snapshot_note(variant, quantity)
        note = item.get("note") or None
        if bundle_note:
            note = f"{note} | {bundle_note}" if note else bundle_note
        lines.append({
            "variant": variant, "quantity": quantity,
            "unit_price": unit_price, "discount_amount": discount,
            "subtotal": line_subtotal,
            # Credited only when the order completes.
            "points_earned": 0,
            "note": note,
        })
    # Bundle lines must have components configured (stock itself is
    # only checked/deducted when the order completes).
    services.expand_requirements(
        [(line["variant"], line["quantity"]) for line in lines])
    return lines, services.money(subtotal), services.money(
        line_discount_total)


def order_totals(subtotal, line_discount_total, discount_amount,
                 shipping_fee):
    discount_amount = services.money(discount_amount or 0)
    shipping_fee = services.money(shipping_fee or 0)
    product_total = services.money(
        subtotal - line_discount_total - discount_amount)
    if product_total < 0:
        raise services.OrderWorkflowError(
            "Giảm giá vượt quá tổng tiền sản phẩm.",
            field="discount_amount")
    return product_total, services.money(product_total + shipping_fee)


def workflow_error_response(exc):
    return ApiResponse.error(
        message=str(exc), errors={exc.field: str(exc)},
        status_code=status.HTTP_400_BAD_REQUEST)


class HealthView(APIView):
    serializer_class = HealthSerializer
    permission_classes = [AllowAny]
    authentication_classes = []

    def get(self, request):
        try:
            with connection.cursor() as cursor:
                cursor.execute("SELECT 1")
        except Exception:
            logger.exception("Health check database failure")
            return ApiResponse.error(message="Database unavailable.",
                                     status_code=status.HTTP_503_SERVICE_UNAVAILABLE)
        return ApiResponse.success(data={
            "status": "ok", "service": "wine-shop-api",
            "time": timezone.now().isoformat(),
        })


# ---------------------------------------------------------------------------
# Public catalog
# ---------------------------------------------------------------------------
class CategoryListView(APIView):
    serializer_class = CategorySerializer
    permission_classes = [AllowAny]

    def get(self, request):
        qs = Category.objects.filter(is_active=True, deleted_at__isnull=True)
        return paginate(request, self, qs, CategorySerializer)


class BrandListView(APIView):
    serializer_class = BrandSerializer
    permission_classes = [AllowAny]

    def get(self, request):
        qs = (Brand.objects.filter(is_active=True, deleted_at__isnull=True)
              .select_related("country"))
        return paginate(request, self, qs, BrandSerializer)


def public_products_queryset():
    active_variants = (
        ProductVariant.objects.filter(is_active=True, deleted_at__isnull=True)
        .filter(Q(status__isnull=True) | Q(status__code="ACTIVE"))
        .select_related("unit", "status", "product")
        .prefetch_related(*variant_prefetches())
        .order_by("sort_order", "id")
    )
    return (
        Product.objects.filter(
            deleted_at__isnull=True, is_active=True,
            category__is_active=True, category__deleted_at__isnull=True,
            brand__is_active=True, brand__deleted_at__isnull=True,
        )
        # status NULL = unspecified (admin-created rows) still sells;
        # an explicit non-ACTIVE status (DRAFT/INACTIVE/...) hides it.
        .filter(Q(status__isnull=True) | Q(status__code="ACTIVE"))
        .select_related("category", "brand", "origin_country", "status")
        .prefetch_related(Prefetch("variants", queryset=active_variants))
        .order_by("sort_order", "-is_featured", "name")
    )


PRODUCT_SORTS = {
    "sort_order": "sort_order", "name": "name", "created_at": "created_at",
    "updated_at": "updated_at", "id": "id", "price": "_min_price",
    "min_price": "_min_price",
}


class ProductListView(APIView):
    serializer_class = ProductSerializer
    permission_classes = [AllowAny]

    @extend_schema(operation_id="products_list", responses=ProductSerializer(many=True))
    def get(self, request):
        qs = public_products_queryset()
        qs = apply_category_filter(qs, request)
        brand = querying.param(request, "brand", "brand_id")
        if brand:
            qs = qs.filter(Q(brand__slug=brand) | Q(brand__code=brand)
                           | (Q(brand_id=brand) if brand.isdigit() else Q()))
        search = querying.search_term(request)
        if search:
            qs = qs.filter(Q(name__icontains=search) | Q(code__icontains=search)
                           | Q(slug__icontains=search)
                           | Q(variants__sku__icontains=search)).distinct()
        if querying.bool_param(request, "featured", "is_featured"):
            qs = qs.filter(is_featured=True)
        is_bundle = querying.bool_param(request, "is_bundle", "bundle")
        if is_bundle is not None:
            qs = qs.filter(is_bundle=is_bundle)
        sort = querying.param(request, "sort", "ordering", "order_by") or ""
        if "price" in sort:
            qs = qs.annotate(_min_price=Min(
                "variants__sale_price",
                filter=Q(variants__is_active=True,
                         variants__deleted_at__isnull=True)))
        qs = querying.apply_sort(
            qs, request, PRODUCT_SORTS,
            default=["sort_order", "-is_featured", "name", "id"])
        return paginate(request, self, qs, ProductSerializer)


class ProductDetailView(APIView):
    serializer_class = ProductSerializer
    permission_classes = [AllowAny]

    def get(self, request, slug):
        product = get_object_or_404(
            public_products_queryset().filter(Q(slug=slug) | Q(code=slug)))
        # Context matters: uploaded image URLs must be absolute.
        return ApiResponse.success(data=ProductSerializer(
            product, context={"request": request}).data)


# ---------------------------------------------------------------------------
# Public order creation
# ---------------------------------------------------------------------------
class PublicOrderCreateView(APIView):
    serializer_class = PublicOrderCreateSerializer
    permission_classes = [AllowAny]
    throttle_classes = [ScopedRateThrottle]
    throttle_scope = "order_create"

    def post(self, request):
        serializer = PublicOrderCreateSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        data = serializer.validated_data["resolved"]

        if not services.verify_turnstile(data.get("captcha_token"), request):
            return ApiResponse.error(
                message="Captcha verification failed.",
                errors={"captcha_token": "Captcha verification failed."},
                status_code=status.HTTP_400_BAD_REQUEST)

        variant_ids = [i["resolved_variant_id"] for i in data["items"]]
        variants = fetch_order_variants(variant_ids, public=True)
        missing = [vid for vid in variant_ids if vid not in variants]
        if missing:
            return ApiResponse.error(
                message="Some products are unavailable.",
                errors={"items": f"Unavailable product_variant_id(s): {missing}"},
                status_code=status.HTTP_400_BAD_REQUEST)

        try:
            # Server-side price only; client-sent prices ignored.
            # Stock is NOT checked or deducted here: deduction happens
            # when staff complete the order, from the delivery staff
            # member's warehouse.
            lines, subtotal, _ = build_order_lines(data["items"], variants)
            with transaction.atomic():
                # Identity: customer_id / phone / platform+handle
                # resolve-or-create a profile; none = guest order.
                customer = customer_services.resolve_customer(
                    customer_id=data.get("customer_id"),
                    phone=data.get("customer_phone"),
                    platform=data.get("contact_platform"),
                    handle=data.get("contact_handle"),
                    full_name=data.get("customer_name"),
                    email=data.get("customer_email") or None)
                customer_name = data.get("customer_name") or (
                    customer.full_name if customer else "Khách lẻ")
                customer_phone = data.get("customer_phone") or (
                    customer.phone if customer else None)
                shipping_address = data.get("shipping_address") or \
                    customer_services.latest_address_for(customer)
                if not shipping_address:
                    raise customer_services.CustomerIdentityError(
                        "Thiếu địa chỉ giao hàng.",
                        {"shipping_address": "This field is required."})
                order = Order.objects.create(
                    order_no=services.next_code(Order, "order_no", "SO"),
                    customer=customer,
                    order_status=services.get_or_create_lookup(
                        OrderStatus, "NEW", services.ORDER_STATUS_NAMES["NEW"]),
                    order_source=resolve_order_source("WEBSITE"),
                    customer_name=customer_name,
                    customer_phone=customer_phone,
                    shipping_receiver_name=(
                        data["shipping_receiver_name"] or customer_name),
                    shipping_receiver_phone=(
                        data["shipping_receiver_phone"] or customer_phone),
                    shipping_address=shipping_address,
                    order_date=timezone.now(),
                    product_subtotal=subtotal,
                    discount_amount=Decimal("0"),
                    product_total=subtotal,
                    shipping_fee=Decimal("0"),
                    order_total=subtotal,
                    customer_note=data.get("customer_note") or None,
                    batch_code=batches.current_batch_code(),
                )
                OrderItem.objects.bulk_create([
                    OrderItem(
                        order=order, product_variant=line["variant"],
                        sku_snapshot=line["variant"].sku,
                        product_name_snapshot=line["variant"].product.name,
                        quantity=line["quantity"],
                        unit_price=line["unit_price"],
                        discount_amount=line["discount_amount"],
                        subtotal=line["subtotal"],
                        points_earned=line["points_earned"],
                        note=line["note"],
                    ) for line in lines
                ])
                # No points/totals yet: credited on COMPLETED only.
        except customer_services.CustomerIdentityError as exc:
            return ApiResponse.error(
                message=exc.message, errors=exc.errors,
                status_code=status.HTTP_400_BAD_REQUEST)
        except services.BundleConfigurationError as exc:
            return bundle_configuration_response(exc)
        except services.OrderWorkflowError as exc:
            return workflow_error_response(exc)

        services.send_order_notification(order)
        order = order_queryset().get(pk=order.pk)
        data = OrderSerializer(order).data
        # Public response must not echo the profile's contact handle.
        data.pop("contact_platform", None)
        data.pop("contact_handle", None)
        data["customer_loyalty_points"] = \
            customer.loyalty_points if customer else 0
        # Kept for client compatibility; stock moves at completion now.
        data["stock_allocations"] = []
        return ApiResponse.success(
            data=data, message="Order created.",
            status_code=status.HTTP_201_CREATED)


# ---------------------------------------------------------------------------
# Auth (session cookie)
# ---------------------------------------------------------------------------
def _record_login(user, request, success, reason=None):
    if user is None:
        return
    LoginHistory.objects.create(
        user=user, login_at=timezone.now(), ip_address=services.client_ip(request),
        user_agent=(request.META.get("HTTP_USER_AGENT") or "")[:500] or None,
        is_success=success, failure_reason=reason)


class CsrfView(APIView):
    serializer_class = CsrfSerializer
    permission_classes = [AllowAny]

    @ensure_csrf_cookie
    def get(self, request):
        from django.middleware.csrf import get_token
        return ApiResponse.success(data={"csrf_token": get_token(request)})


class LoginView(APIView):
    serializer_class = LoginSerializer
    permission_classes = [AllowAny]
    throttle_classes = [ScopedRateThrottle]
    throttle_scope = "login"

    def post(self, request):
        serializer = LoginSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        username = serializer.validated_data["username"].strip()
        password = serializer.validated_data["password"]
        user = User.objects.filter(username=username, deleted_at__isnull=True) \
            .select_related("staff", "staff__staff_position", "user_status").first()
        now = timezone.now()

        if user is not None and user.locked_until and user.locked_until > now:
            _record_login(user, request, False, "ACCOUNT_LOCKED")
            return ApiResponse.error(
                message="Account is temporarily locked. Try again later.",
                status_code=status.HTTP_423_LOCKED)
        if user is not None and (not user.is_active
                                 or user.user_status.code != "ACTIVE"):
            _record_login(user, request, False, "ACCOUNT_DISABLED")
            return ApiResponse.error(message="Account is disabled.",
                                     status_code=status.HTTP_403_FORBIDDEN)

        authenticated = authenticate(request, username=username, password=password)
        if authenticated is None:
            if user is not None:
                user.failed_login_attempt = (user.failed_login_attempt or 0) + 1
                if user.failed_login_attempt >= settings.LOGIN_MAX_FAILED_ATTEMPTS:
                    user.locked_until = now + timedelta(
                        minutes=settings.LOGIN_LOCKOUT_MINUTES)
                user.save(update_fields=["failed_login_attempt", "locked_until",
                                         "updated_at"])
                _record_login(user, request, False, "INVALID_CREDENTIALS")
            return ApiResponse.error(message="Invalid username or password.",
                                     status_code=status.HTTP_401_UNAUTHORIZED)

        authenticated.failed_login_attempt = 0
        authenticated.locked_until = None
        authenticated.last_login_ip = services.client_ip(request)
        authenticated.save(update_fields=["failed_login_attempt", "locked_until",
                                          "last_login_ip", "updated_at"])
        login(request, authenticated)  # sets session + last_login via signal
        _record_login(authenticated, request, True)
        from django.middleware.csrf import get_token
        data = UserSerializer(authenticated).data
        data["csrf_token"] = get_token(request)
        return ApiResponse.success(data=data, message="Logged in.")


class LogoutView(APIView):
    serializer_class = UserSerializer
    permission_classes = [IsAuthenticated]

    def post(self, request):
        logout(request)
        return ApiResponse.success(data=None, message="Logged out.")


class MeView(APIView):
    serializer_class = UserSerializer
    permission_classes = [IsAuthenticated]

    def get(self, request):
        from django.middleware.csrf import get_token
        data = UserSerializer(request.user).data
        data["csrf_token"] = get_token(request)
        return ApiResponse.success(data=data)


# ---------------------------------------------------------------------------
# Staff admin
# ---------------------------------------------------------------------------
ORDER_SORTS = {
    "order_date": "order_date", "created_at": "created_at",
    "updated_at": "updated_at", "order_total": "order_total",
    "total": "order_total", "order_no": "order_no",
    "customer_name": "customer_name", "id": "id",
    "delivery_date": "delivery_date", "completed_at": "completed_at",
    "batch_code": "batch_code",
}


class AdminOrderListView(APIView):
    serializer_class = OrderSerializer
    permission_classes = [IsStaff]

    @extend_schema(operation_id="admin_orders_list",
                   responses=OrderSerializer(many=True))
    def get(self, request):
        qs = order_queryset()
        qs = querying.apply_status(qs, request, "order_status__code")
        search = querying.search_term(request)
        if search:
            qs = qs.filter(
                Q(order_no__icontains=search)
                | Q(customer_phone__icontains=search)
                | Q(customer_name__icontains=search)
                | Q(shipping_receiver_name__icontains=search)
                | Q(shipping_receiver_phone__icontains=search)
                | Q(batch_code__icontains=search)
                | Q(items__sku_snapshot__icontains=search)
                | Q(items__product_name_snapshot__icontains=search)
                | Q(customer__contacts__normalized_value__icontains=
                    search.lower()))
        qs = querying.apply_date_range(qs, request, "order_date")
        qs = querying.apply_staff(
            qs, request,
            id_fields=["sale_staff_id", "delivery_staff_id",
                       "cash_collector_staff_id"],
            name_fields=["sale_staff__full_name",
                         "delivery_staff__full_name",
                         "cash_collector_staff__full_name"])
        for param_name, field in (
                ("sale_staff_id", "sale_staff_id"),
                ("delivery_staff_id", "delivery_staff_id"),
                ("cash_collector_staff_id", "cash_collector_staff_id"),
                ("cash_holder_id", "cash_collector_staff_id")):
            value = querying.int_param(request, param_name)
            if value is not None:
                qs = qs.filter(**{field: value})
        qs = querying.apply_product(
            qs, request,
            product_id_field="items__product_variant__product_id",
            variant_id_field="items__product_variant_id",
            sku_field="items__sku_snapshot",
            name_fields=["items__product_name_snapshot"])
        batch = querying.param(request, "batch_code", "batch")
        if batch:
            qs = qs.filter(batch_code=batch)
        supplier_name = querying.param(request, "supplier_name", "supplier")
        if supplier_name:
            qs = qs.filter(
                Q(supplier_name_snapshot__icontains=supplier_name)
                | Q(supplier__supplier_name__icontains=supplier_name))
        source = querying.param(request, "source", "source_code")
        if source:
            qs = qs.filter(
                order_source__code=canonical_source_code(source))
        guest = querying.bool_param(request, "guest", "is_guest",
                                   "guest_only")
        if guest is not None:
            qs = qs.filter(customer__isnull=guest)
        customer_id = querying.int_param(request, "customer_id")
        if customer_id is not None:
            qs = qs.filter(customer_id=customer_id)
        qs = qs.distinct()
        qs = querying.apply_sort(qs, request, ORDER_SORTS,
                                 default=["-order_date", "-id"])
        return paginate(request, self, qs, OrderSerializer)

    def post(self, request):
        """Create an offline/store order (NEW or CONFIRMED).

        Stock is not deducted at creation; it is deducted from the
        delivery staff member's warehouse when the order completes.
        """
        serializer = AdminOrderCreateSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        data = serializer.validated_data["resolved"]

        source = resolve_order_source(data["source_code"])
        if source is None:
            return ApiResponse.error(
                message="Nguồn đơn không hợp lệ.",
                errors={"source_code": "Use WEBSITE or STORE "
                                       "(OFFLINE is accepted as STORE)."},
                status_code=status.HTTP_400_BAD_REQUEST)
        staff = {}
        for field in ("sale_staff_id", "delivery_staff_id",
                      "cash_collector_staff_id"):
            staff[field] = None
            name_field = field[:-3] + "_name"
            if data.get(field):
                staff[field] = Staff.objects.filter(
                    pk=data[field], deleted_at__isnull=True).first()
            elif data.get(name_field):
                staff[field] = Staff.objects.filter(
                    full_name__iexact=data[name_field],
                    deleted_at__isnull=True).first()
                if staff[field] is None:
                    return ApiResponse.error(
                        message="Nhân viên không tồn tại.",
                        errors={name_field: "Staff not found."},
                        status_code=status.HTTP_400_BAD_REQUEST)
            if data.get(field) and staff[field] is None:
                return ApiResponse.error(
                    message="Nhân viên không tồn tại.",
                    errors={field: "Staff not found."},
                    status_code=status.HTTP_400_BAD_REQUEST)
        variant_ids = [i["resolved_variant_id"] for i in data["items"]]
        variants = fetch_order_variants(variant_ids)
        missing = [vid for vid in variant_ids if vid not in variants]
        if missing:
            return ApiResponse.error(
                message="Sản phẩm không tồn tại.",
                errors={"items": f"Unknown product_variant_id(s): "
                                 f"{missing}"},
                status_code=status.HTTP_400_BAD_REQUEST)
        batch_code, batch_error = batches.resolve_batch_code(
            data.get("batch_code"))
        if batch_error:
            return batch_error
        data["batch_code"] = batch_code
        try:
            lines, subtotal, line_discounts = build_order_lines(
                data["items"], variants, allow_price_override=True)
            product_total, order_total = order_totals(
                subtotal, line_discounts, data["discount_amount"],
                data["shipping_fee"])
            with transaction.atomic():
                # customer_id / phone / platform+handle resolve-or-
                # create a profile; no identity = guest walk-in order.
                customer = customer_services.resolve_customer(
                    customer_id=data.get("customer_id"),
                    phone=data.get("customer_phone"),
                    platform=data.get("contact_platform"),
                    handle=data.get("contact_handle"),
                    full_name=data.get("customer_name"),
                    email=data.get("customer_email") or None,
                    user=request.user)
                customer_name = data["customer_name"] or (
                    customer.full_name if customer else "Khách lẻ")
                customer_phone = data["customer_phone"] or (
                    customer.phone if customer else None)
                order = Order.objects.create(
                    order_no=services.next_code(Order, "order_no", "SO"),
                    customer=customer,
                    order_status=services.get_or_create_lookup(
                        OrderStatus, data["status_code"],
                        services.ORDER_STATUS_NAMES[data["status_code"]]),
                    order_source=source,
                    customer_name=customer_name,
                    customer_phone=customer_phone,
                    shipping_receiver_name=(
                        data["shipping_receiver_name"] or customer_name),
                    shipping_receiver_phone=(
                        data["shipping_receiver_phone"] or customer_phone),
                    shipping_address=data["shipping_address"] or
                    customer_services.latest_address_for(customer) or "",
                    order_date=data["order_date"] or timezone.now(),
                    delivery_date=data["delivery_date"],
                    sale_staff=staff["sale_staff_id"],
                    delivery_staff=staff["delivery_staff_id"],
                    cash_collector_staff=staff["cash_collector_staff_id"],
                    product_subtotal=subtotal,
                    discount_amount=services.money(data["discount_amount"]),
                    product_total=product_total,
                    shipping_fee=services.money(data["shipping_fee"]),
                    order_total=order_total,
                    customer_note=data["customer_note"],
                    internal_note=data["internal_note"],
                    batch_code=data["batch_code"],
                    created_by=request.user, updated_by=request.user)
                OrderItem.objects.bulk_create([
                    OrderItem(
                        order=order, product_variant=line["variant"],
                        sku_snapshot=line["variant"].sku,
                        product_name_snapshot=line["variant"].product.name,
                        quantity=line["quantity"],
                        unit_price=line["unit_price"],
                        discount_amount=line["discount_amount"],
                        subtotal=line["subtotal"],
                        points_earned=line["points_earned"],
                        note=line["note"],
                        created_by=request.user, updated_by=request.user)
                    for line in lines])
                # No points/totals yet: credited on COMPLETED only;
                # guest orders never earn points.
                audit(request, "ORDER", "orders", order.id, "CREATED",
                      {"order_no": order.order_no,
                       "source_code": source.code,
                       "batch_code": order.batch_code,
                       "customer_id": order.customer_id,
                       "is_guest": order.customer_id is None})
        except customer_services.CustomerIdentityError as exc:
            return ApiResponse.error(
                message=exc.message, errors=exc.errors,
                status_code=status.HTTP_400_BAD_REQUEST)
        except services.BundleConfigurationError as exc:
            return bundle_configuration_response(exc)
        except services.OrderWorkflowError as exc:
            return workflow_error_response(exc)
        return ApiResponse.success(
            data=OrderSerializer(order_queryset().get(pk=order.pk)).data,
            message="Order created.",
            status_code=status.HTTP_201_CREATED)


class AdminOrderDetailView(APIView):
    serializer_class = OrderSerializer
    permission_classes = [IsStaff]

    def _order(self, pk):
        return get_object_or_404(order_queryset(), pk=pk)

    def get(self, request, pk):
        return ApiResponse.success(data=OrderSerializer(self._order(pk)).data)

    def patch(self, request, pk):
        """Edit an order and/or move it one workflow step.

        Stock deducts only when entering COMPLETED (from the delivery
        staff member's warehouse, bundles expanded) and restocks
        exactly from the ledger when a completed order goes back to
        SHIPPING or is cancelled. Invalid jumps are 400 and leave the
        order unchanged; repeating the current status is a no-op.
        While COMPLETED, items/delivery staff/discount/shipping fee
        cannot change (move back to SHIPPING first); customer info,
        batch, sale/cash staff and notes stay editable.
        """
        order = self._order(pk)
        if batches.batch_is_closed(order.batch_code):
            return batches.closed_batch_error(order.batch_code)
        serializer = AdminOrderUpdateSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        data = serializer.validated_data
        requested_batch = data.get("batch_code") or data.get("batch")
        if requested_batch and batches.batch_is_closed(requested_batch):
            return batches.closed_batch_error(requested_batch)

        current_code = order.order_status.code
        current = services.normalize_status_code(current_code)
        target = None
        if data.get("status_code"):
            target = data["status_code"].strip().upper()
        if data.get("order_status_id"):
            status_obj = OrderStatus.objects.filter(
                pk=data["order_status_id"],
                deleted_at__isnull=True).first()
            if status_obj is None:
                return ApiResponse.error(
                    message="Trạng thái không tồn tại.",
                    errors={"order_status_id": "Status not found."},
                    status_code=status.HTTP_400_BAD_REQUEST)
            target = status_obj.code
        if target is not None and target not in services.ORDER_STATUS_NAMES:
            return ApiResponse.error(
                message=f"Trạng thái '{target}' không còn dùng; trạng "
                        f"thái hợp lệ: "
                        f"{', '.join(services.ORDER_STATUS_NAMES)}.",
                errors={"status_code": "Invalid status code.",
                        "allowed_transitions":
                            services.allowed_transitions(current_code)},
                status_code=status.HTTP_400_BAD_REQUEST)
        if target is not None and not services.is_valid_transition(
                current_code, target):
            return ApiResponse.error(
                message=f"Không thể chuyển đơn từ {current} sang "
                        f"{target}.",
                errors={"status_code": "Invalid status transition.",
                        "allowed_transitions":
                            services.allowed_transitions(current_code)},
                status_code=status.HTTP_400_BAD_REQUEST)

        staying_completed = current == "COMPLETED" and target in (
            None, "COMPLETED")
        if staying_completed:
            locked = []
            if "items" in data:
                locked.append("items")
            if "delivery_staff_id" in data and \
                    data["delivery_staff_id"] != order.delivery_staff_id:
                locked.append("delivery_staff_id")
            if "discount_amount" in data and services.money(
                    data["discount_amount"]) != order.discount_amount:
                locked.append("discount_amount")
            if "shipping_fee" in data and services.money(
                    data["shipping_fee"]) != order.shipping_fee:
                locked.append("shipping_fee")
            if locked:
                return ApiResponse.error(
                    message="Đơn đã hoàn thành nên không sửa được sản "
                            "phẩm / người giao / giảm giá / phí ship. "
                            "Chuyển đơn về Đang giao trước rồi sửa.",
                    errors={field: "Order is COMPLETED; move it back "
                                   "to SHIPPING first."
                            for field in locked},
                    status_code=status.HTTP_400_BAD_REQUEST)

        # Resolve staff / source / variants before touching anything.
        staff_updates = {}
        for field in ("sale_staff_id", "delivery_staff_id",
                      "cash_collector_staff_id"):
            if field in data:
                staff_updates[field] = data[field]
        if "cash_holder_id" in data:
            staff_updates["cash_collector_staff_id"] = \
                data["cash_holder_id"]
        for name_field, id_field in (
                ("sale_staff_name", "sale_staff_id"),
                ("delivery_staff_name", "delivery_staff_id"),
                ("cash_collector_staff_name", "cash_collector_staff_id"),
                ("cash_holder_name", "cash_collector_staff_id")):
            if data.get(name_field) and not staff_updates.get(id_field):
                member = Staff.objects.filter(
                    full_name__iexact=data[name_field],
                    deleted_at__isnull=True).first()
                if member is None:
                    return ApiResponse.error(
                        message="Nhân viên không tồn tại.",
                        errors={name_field: "Staff not found."},
                        status_code=status.HTTP_400_BAD_REQUEST)
                staff_updates[id_field] = member.id
        staff_objects = {}
        for field, staff_id in staff_updates.items():
            if staff_id is None:
                staff_objects[field] = None
                continue
            member = Staff.objects.filter(
                pk=staff_id, deleted_at__isnull=True).first()
            if member is None:
                return ApiResponse.error(
                    message="Nhân viên không tồn tại.",
                    errors={field: "Staff not found."},
                    status_code=status.HTTP_400_BAD_REQUEST)
            staff_objects[field] = member
        source = None
        if data.get("source_code") or data.get("source"):
            source = resolve_order_source(
                data.get("source_code") or data.get("source"))
            if source is None:
                return ApiResponse.error(
                    message="Nguồn đơn không hợp lệ.",
                    errors={"source_code": "Use WEBSITE or STORE."},
                    status_code=status.HTTP_400_BAD_REQUEST)
        variants = {}
        if "items" in data:
            variant_ids = [i["resolved_variant_id"] for i in data["items"]]
            variants = fetch_order_variants(variant_ids)
            missing = [vid for vid in variant_ids if vid not in variants]
            if missing:
                return ApiResponse.error(
                    message="Sản phẩm không tồn tại.",
                    errors={"items": f"Unknown product_variant_id(s): "
                                     f"{missing}"},
                    status_code=status.HTTP_400_BAD_REQUEST)

        try:
            with transaction.atomic():
                # of=("self",): PostgreSQL rejects FOR UPDATE on the
                # nullable side of select_related outer joins.
                order = (Order.objects.select_for_update(of=("self",))
                         .select_related("order_status", "order_source",
                                         "delivery_staff")
                         .get(pk=pk, deleted_at__isnull=True))
                old_customer_id = order.customer_id
                old_awarded = order.loyalty_points_awarded or 0
                old_product_total = order.product_total
                # Optional customer reassignment: explicit customer_id
                # (null = back to guest) or a contact pair resolving
                # to a profile.  Snapshot phone edits alone do not
                # reassign identity.
                if data.get("contact_platform"):
                    order.customer = customer_services.resolve_customer(
                        customer_id=data.get("customer_id"),
                        phone=None,
                        platform=data.get("contact_platform"),
                        handle=data.get("contact_handle"),
                        full_name=data.get("customer_name")
                        or order.customer_name,
                        user=request.user)
                elif "customer_id" in data:
                    if data.get("customer_id"):
                        reassigned = Customer.objects.filter(
                            pk=data["customer_id"],
                            deleted_at__isnull=True).first()
                        if reassigned is None:
                            raise customer_services.CustomerIdentityError(
                                "Khách hàng không tồn tại.",
                                {"customer_id": "Customer not found."})
                        order.customer = reassigned
                    else:
                        order.customer = None

                # Leaving COMPLETED (or cancelling a legacy order that
                # was deducted at creation) restocks the exact ledger.
                if target == "CANCELLED" and current != "CANCELLED":
                    services.restock_order_stock(order, user=request.user)
                    order.completed_at = None
                elif target == "SHIPPING" and current == "COMPLETED":
                    services.restock_order_stock(order, user=request.user)
                    order.completed_at = None

                for field in ("customer_name", "customer_phone",
                              "shipping_receiver_name",
                              "shipping_receiver_phone",
                              "customer_note"):
                    if field in data:
                        value = data[field]
                        if field in ("customer_phone",
                                     "shipping_receiver_phone",
                                     "customer_note"):
                            value = value or None
                        elif not value:
                            continue  # blank name = keep snapshot
                        setattr(order, field, value)
                if "shipping_address" in data or "address" in data:
                    order.shipping_address = (
                        data.get("shipping_address")
                        if data.get("shipping_address") is not None
                        else data.get("address") or "")
                if "internal_note" in data or "note" in data:
                    order.internal_note = (
                        data.get("internal_note")
                        if data.get("internal_note") is not None
                        else data.get("note")) or None
                if "delivery_date" in data:
                    order.delivery_date = data["delivery_date"]
                if "order_date" in data:
                    order.order_date = data["order_date"]
                if "batch_code" in data or "batch" in data:
                    order.batch_code = (data.get("batch_code")
                                        or data.get("batch") or None)
                if source is not None:
                    order.order_source = source
                for field, member in staff_objects.items():
                    setattr(order, field[:-3], member)

                if "items" in data:
                    lines, subtotal, line_discounts = build_order_lines(
                        data["items"], variants,
                        allow_price_override=True)
                    discount = data.get(
                        "discount_amount", order.discount_amount)
                    shipping = data.get("shipping_fee", order.shipping_fee)
                    product_total, order_total = order_totals(
                        subtotal, line_discounts, discount, shipping)
                    order.items.filter(deleted_at__isnull=True).update(
                        deleted_at=timezone.now(),
                        deleted_by=request.user)
                    OrderItem.objects.bulk_create([
                        OrderItem(
                            order=order, product_variant=line["variant"],
                            sku_snapshot=line["variant"].sku,
                            product_name_snapshot=(
                                line["variant"].product.name),
                            quantity=line["quantity"],
                            unit_price=line["unit_price"],
                            discount_amount=line["discount_amount"],
                            subtotal=line["subtotal"],
                            points_earned=line["points_earned"],
                            note=line["note"],
                            created_by=request.user,
                            updated_by=request.user)
                        for line in lines])
                    order.product_subtotal = subtotal
                    order.discount_amount = services.money(discount)
                    order.product_total = product_total
                    order.shipping_fee = services.money(shipping)
                    order.order_total = order_total
                elif "discount_amount" in data or "shipping_fee" in data:
                    line_discounts = order.items.filter(
                        deleted_at__isnull=True).aggregate(
                        total=Sum("discount_amount"))["total"] \
                        or Decimal("0")
                    discount = data.get(
                        "discount_amount", order.discount_amount)
                    shipping = data.get("shipping_fee", order.shipping_fee)
                    product_total, order_total = order_totals(
                        order.product_subtotal, line_discounts,
                        discount, shipping)
                    order.discount_amount = services.money(discount)
                    order.product_total = product_total
                    order.shipping_fee = services.money(shipping)
                    order.order_total = order_total

                if target is not None:
                    order.order_status = services.get_or_create_lookup(
                        OrderStatus, target,
                        services.ORDER_STATUS_NAMES[target])
                    if target == "COMPLETED" and current != "COMPLETED":
                        # Deduct after edits so items/staff sent in the
                        # same PATCH are what gets deducted. Raises ->
                        # whole PATCH (incl. status) rolls back.
                        services.deduct_order_stock(
                            order, user=request.user)
                        order.completed_at = timezone.now()
                        if not order.delivery_date:
                            order.delivery_date = order.completed_at
                order.updated_by = request.user
                order.save()

                # Loyalty points: credited only while COMPLETED
                # (product_total, shipping excluded), reversed by the
                # exact credited amount on leaving COMPLETED/cancel,
                # transferred on customer reassignment; guests earn
                # nothing.  Every move writes a ledger row.
                final = target or current
                awarded = customer_services.sync_order_points(
                    order, old_customer_id=old_customer_id,
                    old_awarded=old_awarded, final_status_code=final,
                    old_status_code=current,
                    product_total_changed=(
                        services.money(order.product_total)
                        != services.money(old_product_total)),
                    user=request.user)
                if awarded != old_awarded or \
                        order.customer_id != old_customer_id:
                    audit(request, "CUSTOMER", "customers",
                          order.customer_id or old_customer_id,
                          "POINTS_EARNED" if awarded > old_awarded
                          else "POINTS_REVERSED",
                          {"order_no": order.order_no,
                           "points_awarded": awarded,
                           "previous_points_awarded": old_awarded})
                status_changed = bool(target) and target != current
                audit(request, "ORDER", "orders", order.id,
                      "STATUS_CHANGED" if status_changed else "UPDATED",
                      {"order_no": order.order_no,
                       "from_status": current_code,
                       "to_status": target or current_code,
                       "status_changed": status_changed,
                       "changed_fields": sorted(data.keys()),
                       "batch_code": order.batch_code,
                       "customer_id": order.customer_id,
                       "product_total": str(order.product_total),
                       "shipping_fee": str(order.shipping_fee),
                       "order_total": str(order.order_total)},
                      old_data={"status_code": current_code,
                                "product_total": str(old_product_total)})
        except customer_services.CustomerIdentityError as exc:
            return ApiResponse.error(
                message=exc.message, errors=exc.errors,
                status_code=status.HTTP_400_BAD_REQUEST)
        except services.InsufficientStockError as exc:
            return insufficient_stock_response(exc)
        except services.BundleConfigurationError as exc:
            return bundle_configuration_response(exc)
        except services.OrderWorkflowError as exc:
            return workflow_error_response(exc)
        return ApiResponse.success(
            data=OrderSerializer(self._order(pk)).data,
            message="Order updated.")


INVENTORY_SORTS = {
    "quantity": "quantity", "sku": "product_variant__sku",
    "product_name": "product_variant__product__name",
    "warehouse": "warehouse__warehouse_name",
    "warehouse_name": "warehouse__warehouse_name",
    "stock_alert": "product_variant__stock_alert",
    "updated_at": "updated_at", "id": "id",
}


class AdminInventoryListView(APIView):
    serializer_class = InventoryRowSerializer
    permission_classes = [IsStaff]

    def get(self, request):
        qs = (WarehouseInventory.objects
              .select_related("warehouse", "warehouse__manager_staff",
                              "product_variant",
                              "product_variant__product",
                              "product_variant__product__category"))
        # Bundles have no stock of their own; legacy rows are hidden
        # unless explicitly requested.
        if not querying.bool_param(request, "include_bundles"):
            qs = qs.exclude(product_variant__product__is_bundle=True)
        search = querying.search_term(request)
        if search:
            qs = qs.filter(
                Q(product_variant__sku__icontains=search)
                | Q(product_variant__product__name__icontains=search)
                | Q(product_variant__product__code__icontains=search)
                | Q(product_variant__product__slug__icontains=search)
                | Q(warehouse__warehouse_code__icontains=search)
                | Q(warehouse__warehouse_name__icontains=search)
                | Q(warehouse__manager_staff__full_name__icontains=search))
        warehouse_id = querying.int_param(request, "warehouse_id",
                                          "warehouse")
        if warehouse_id is not None:
            qs = qs.filter(warehouse_id=warehouse_id)
        qs = querying.apply_staff(
            qs, request, id_fields=["warehouse__manager_staff_id"],
            name_fields=["warehouse__manager_staff__full_name"])
        qs = querying.apply_product(
            qs, request,
            product_id_field="product_variant__product_id",
            variant_id_field="product_variant_id",
            sku_field="product_variant__sku",
            name_fields=["product_variant__product__name"])
        qs = apply_category_filter(
            qs, request, field="product_variant__product__category_id")
        status_code = querying.param(request, "status", "status_code")
        if status_code:
            qs = qs.filter(
                product_variant__status__code=status_code.upper())
        is_active = querying.bool_param(request, "is_active")
        if is_active is not None:
            qs = qs.filter(product_variant__is_active=is_active)
        if querying.bool_param(request, "low_stock"):
            qs = qs.filter(
                quantity__lte=F("product_variant__stock_alert"))
        in_stock = querying.bool_param(request, "in_stock")
        if in_stock is not None:
            qs = qs.filter(quantity__gt=0) if in_stock else \
                qs.filter(quantity__lte=0)
        for param_name, lookup in (("min_quantity", "quantity__gte"),
                                   ("max_quantity", "quantity__lte")):
            raw = querying.param(request, param_name)
            if raw is not None:
                try:
                    qs = qs.filter(**{lookup: Decimal(raw)})
                except Exception:
                    raise querying.serializers.ValidationError(
                        {param_name: "Must be a number."})
        qs = querying.apply_date_range(qs, request, "updated_at")
        qs = querying.apply_sort(
            qs, request, INVENTORY_SORTS,
            default=["warehouse_id", "product_variant__sku", "id"])
        return paginate(request, self, qs, InventoryRowSerializer)


# ---------------------------------------------------------------------------
# Editing purchases / transfers: stock is adjusted by the delta
# between the document's old stock effect and its new one. A
# CANCELLED document has no stock effect, so cancelling reverses
# the move and leaving CANCELLED re-applies it. Bundle lines expand
# to components exactly like POST. Any delta that would drive a
# warehouse negative raises InsufficientStockError inside the
# caller's transaction, so the whole PATCH rolls back.
# ---------------------------------------------------------------------------
PURCHASE_STATUS_NAMES = {
    "DRAFT": "Nháp", "ORDERED": "Đã đặt hàng",
    "RECEIVED": "Đã nhận hàng", "COMPLETED": "Hoàn thành",
    "CANCELLED": "Đã hủy",
}
TRANSFER_STATUS_NAMES = {
    "DRAFT": "Nháp", "IN_TRANSIT": "Đang chuyển",
    "COMPLETED": "Hoàn thành", "CANCELLED": "Đã hủy",
}


class _DocumentEditError(Exception):
    """400-worthy edit problem; raised inside atomic() to roll back."""

    def __init__(self, message, errors):
        super().__init__(message)
        self.message = message
        self.errors = errors


def _document_edit_response(exc):
    return ApiResponse.error(message=exc.message, errors=exc.errors,
                             status_code=status.HTTP_400_BAD_REQUEST)


def _resolve_document_status(model, code, known_names):
    """Existing status row, provisioning known codes; unknown -> 400."""
    code = (code or "").strip().upper()
    existing = model.objects.filter(
        code=code, deleted_at__isnull=True).first()
    if existing is not None:
        return existing
    if code in known_names:
        return services.get_or_create_lookup(model, code, known_names[code])
    raise _DocumentEditError(
        f"Trạng thái '{code}' không hợp lệ; trạng thái hợp lệ: "
        f"{', '.join(known_names)}.",
        {"status_code": "Invalid status code."})


def _fetch_stock_variants(variant_ids):
    """Variants with bundle components prefetched (like POST)."""
    return {v.id: v for v in ProductVariant.objects.filter(
        id__in=variant_ids, deleted_at__isnull=True)
        .select_related("product").prefetch_related(Prefetch(
            "combo_items",
            queryset=ComboItem.objects.filter(deleted_at__isnull=True)
            .select_related("component_variant",
                            "component_variant__product")))}


def _live_document_items(item_model, fk_name, document):
    """Live lines with variants + bundle components prefetched."""
    return list(item_model.objects.filter(
        **{fk_name: document, "deleted_at__isnull": True})
        .select_related("product_variant", "product_variant__product")
        .prefetch_related(Prefetch(
            "product_variant__combo_items",
            queryset=ComboItem.objects.filter(deleted_at__isnull=True)
            .select_related("component_variant",
                            "component_variant__product")))
        .order_by("id"))


def _merge_stock_delta(deltas, warehouse, requirements, sign):
    for variant_id, entry in requirements.items():
        key = (warehouse.id, variant_id)
        merged = deltas.setdefault(key, {
            "warehouse": warehouse, "variant": entry["variant"],
            "delta": Decimal("0"), "notes": []})
        merged["delta"] += sign * entry["quantity"]
        for note in entry["notes"]:
            if note not in merged["notes"]:
                merged["notes"].append(note)


def _apply_stock_deltas(deltas, *, type_code, type_name, reference_type,
                        reference_id, user, note):
    """Apply signed per-warehouse deltas + ledger, or raise
    InsufficientStockError (400, caller rolls back) when any
    warehouse would go negative. Returns the inventory transaction,
    or None when every delta is zero."""
    entries = [entry for entry in deltas.values() if entry["delta"]]
    if not entries:
        return None
    entries.sort(key=lambda e: (e["warehouse"].id, e["variant"].id))
    rows = {(row.warehouse_id, row.product_variant_id): row
            for row in WarehouseInventory.objects.select_for_update()
            .filter(warehouse_id__in={e["warehouse"].id for e in entries},
                    product_variant_id__in={e["variant"].id
                                            for e in entries})
            .order_by("warehouse_id", "product_variant_id")}
    insufficient = []
    for entry in entries:
        if entry["delta"] >= 0:
            continue
        row = rows.get((entry["warehouse"].id, entry["variant"].id))
        available = row.quantity if row else Decimal("0")
        if available + entry["delta"] < 0:
            variant = entry["variant"]
            insufficient.append({
                "product_variant_id": variant.id,
                "sku": variant.sku,
                "product_name": variant.product.name,
                "required": str(-entry["delta"]),
                "available": str(available),
                "warehouse_id": entry["warehouse"].id,
                "warehouse_code": entry["warehouse"].warehouse_code,
                "warehouse_name": entry["warehouse"].warehouse_name,
            })
    if insufficient:
        raise services.InsufficientStockError(insufficient)
    txn = services.create_inventory_transaction(
        type_code=type_code, type_name=type_name,
        reference_type=reference_type, reference_id=reference_id,
        user=user, note=note)
    for entry in entries:
        services.apply_inventory_change(
            warehouse=entry["warehouse"], variant=entry["variant"],
            delta=entry["delta"],
            movement_code="IN" if entry["delta"] > 0 else "OUT",
            transaction_obj=txn, user=user,
            note="; ".join(entry["notes"]) or note)
    return txn


class AdminPurchaseListCreateView(APIView):
    serializer_class = PurchaseSerializer
    permission_classes = [IsStaff]

    @extend_schema(operation_id="admin_purchases_list")
    def get(self, request):
        qs = (Purchase.objects.filter(deleted_at__isnull=True)
              .select_related("purchase_status", "supplier", "warehouse",
                              "purchase_staff", "restock_lot",
                              "restock_lot__source_batch")
              .prefetch_related(Prefetch(
                  "items",
                  queryset=PurchaseItem.objects.filter(
                      deleted_at__isnull=True).order_by("id"))))
        qs = querying.apply_status(qs, request, "purchase_status__code")
        search = querying.search_term(request)
        if search:
            qs = qs.filter(
                Q(purchase_no__icontains=search)
                | Q(supplier_name_snapshot__icontains=search)
                | Q(warehouse_name_snapshot__icontains=search)
                | Q(batch_code__icontains=search)
                | Q(restock_lot__code__icontains=search)
                | Q(note__icontains=search)
                | Q(items__sku_snapshot__icontains=search)
                | Q(items__product_name_snapshot__icontains=search))
        qs = querying.apply_date_range(qs, request, "purchase_date")
        qs = querying.apply_staff(
            qs, request, id_fields=["purchase_staff_id"],
            name_fields=["purchase_staff__full_name"])
        for param_name, field in (("supplier_id", "supplier_id"),
                                  ("warehouse_id", "warehouse_id"),
                                  ("purchase_staff_id",
                                   "purchase_staff_id")):
            value = querying.int_param(request, param_name)
            if value is not None:
                qs = qs.filter(**{field: value})
        qs = querying.apply_product(
            qs, request,
            product_id_field="items__product_variant__product_id",
            variant_id_field="items__product_variant_id",
            sku_field="items__sku_snapshot",
            name_fields=["items__product_name_snapshot"])
        batch = querying.param(request, "batch_code", "batch")
        if batch:
            qs = qs.filter(batch_code=batch)
        # Restock-lot slips: ?restock_lot_id=<id> (or "none" for
        # purchases not linked to any lot).
        lot_param = querying.param(request, "restock_lot_id", "restock_lot")
        if lot_param:
            if str(lot_param).lower() in ("none", "null", "0"):
                qs = qs.filter(restock_lot__isnull=True)
            else:
                lot_id = querying.int_param(request, "restock_lot_id")
                if lot_id is not None:
                    qs = qs.filter(restock_lot_id=lot_id)
        cash_returned = querying.bool_param(
            request, "is_cash_returned", "da_chuyen_lai")
        if cash_returned is not None:
            qs = qs.filter(cash_returned_at__isnull=not cash_returned)
        qs = qs.distinct()
        qs = querying.apply_sort(
            qs, request,
            {"purchase_date": "purchase_date",
             "received_date": "received_date",
             "total_amount": "total_amount", "total": "total_amount",
             "created_at": "created_at", "purchase_no": "purchase_no",
             "id": "id"},
            default=["-purchase_date", "-id"])
        return paginate(request, self, qs, PurchaseSerializer)

    def post(self, request):
        serializer = PurchaseCreateSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        data = serializer.validated_data
        # Resolve the exact payload the admin UI sends: optional
        # free-text supplier_name, warehouse chosen per person,
        # importer by id/name. Ids remain supported.
        importer_id = (data.get("purchase_staff_id")
                       or data.get("imported_by_id")
                       or request.user.staff_id)
        if not importer_id and (data.get("imported_by_name") or "").strip():
            member = Staff.objects.filter(
                full_name__iexact=data["imported_by_name"].strip(),
                deleted_at__isnull=True).first()
            importer_id = member.id if member else None
        if data.get("supplier_id"):
            supplier = get_object_or_404(
                Supplier, pk=data["supplier_id"], is_active=True,
                deleted_at__isnull=True)
        else:
            supplier_name = (data.get("supplier_name") or "").strip() \
                or "Chưa rõ nhà cung cấp"
            supplier = Supplier.objects.filter(
                supplier_name__iexact=supplier_name,
                deleted_at__isnull=True).first()
            if supplier is None:
                supplier = Supplier.objects.create(
                    supplier_code=services.next_code(
                        Supplier, "supplier_code", "SUP"),
                    supplier_name=supplier_name,
                    created_by=request.user, updated_by=request.user)
        if data.get("warehouse_id"):
            warehouse = get_object_or_404(
                Warehouse, pk=data["warehouse_id"], is_active=True,
                deleted_at__isnull=True)
        else:
            warehouse = None
            wh_name = (data.get("warehouse_name") or "").strip()
            if wh_name:
                warehouse = Warehouse.objects.filter(
                    Q(warehouse_name__iexact=wh_name)
                    | Q(manager_staff__full_name__iexact=wh_name),
                    is_active=True, deleted_at__isnull=True).first()
            if warehouse is None and importer_id:
                warehouse = services.staff_warehouse_map().get(importer_id)
            if warehouse is None:
                ordered = services.ordered_warehouses()
                warehouse = ordered[0] if ordered else None
            if warehouse is None:
                return ApiResponse.error(
                    message="Chưa có kho để nhập hàng.",
                    errors={"warehouse_id": "Warehouse is required."},
                    status_code=status.HTTP_400_BAD_REQUEST)
        variant_ids = [i["resolved_variant_id"] for i in data["items"]]
        variants = {v.id: v for v in ProductVariant.objects.filter(
            id__in=variant_ids, deleted_at__isnull=True)
            .select_related("product").prefetch_related(Prefetch(
                "combo_items",
                queryset=ComboItem.objects.filter(deleted_at__isnull=True)
                .select_related("component_variant",
                                "component_variant__product")))}
        missing = [vid for vid in variant_ids if vid not in variants]
        if missing:
            return ApiResponse.error(
                message="Some products are unavailable.",
                errors={"items": f"Unknown product_variant_id(s): {missing}"},
                status_code=status.HTTP_400_BAD_REQUEST)

        try:
            services.expand_requirements(
                [(variants[i["resolved_variant_id"]],
                  Decimal(i["quantity"])) for i in data["items"]])
        except services.BundleConfigurationError as exc:
            return bundle_configuration_response(exc)

        restock_lot = None
        if data.get("restock_lot_id"):
            restock_lot = RestockLot.objects.filter(
                pk=data["restock_lot_id"], deleted_at__isnull=True).first()
            if restock_lot is None:
                return ApiResponse.error(
                    message="Lô nhập hàng không tồn tại.",
                    errors={"restock_lot_id": "Not found."},
                    status_code=status.HTTP_400_BAD_REQUEST)
            # Fund purchase: not a sales-batch purchase cost.
            purchase_batch_code = batches.current_batch_code()
        else:
            purchase_batch_code, batch_error = batches.resolve_batch_code(
                data.get("batch_code") or data.get("batch")
                or data.get("purchase_batch"))
            if batch_error:
                return batch_error
        with transaction.atomic():
            purchase_status = services.get_or_create_lookup(
                PurchaseStatus, data.get("status_code") or "RECEIVED",
                "Đã nhận hàng")
            total = Decimal("0")
            lines = []
            for item in data["items"]:
                variant = variants[item["resolved_variant_id"]]
                quantity = Decimal(item["quantity"])
                unit_cost = services.money(item["unit_cost"])
                discount = services.money(item.get("discount_amount") or 0)
                subtotal = services.money(quantity * unit_cost - discount)
                if subtotal < 0:
                    return ApiResponse.error(
                        message="Discount exceeds line amount.",
                        errors={"items": "discount_amount too large."},
                        status_code=status.HTTP_400_BAD_REQUEST)
                total += subtotal
                lines.append((variant, quantity, unit_cost, discount,
                              subtotal))
            order_discount = services.money(data.get("discount_amount") or 0)
            if order_discount > total:
                return ApiResponse.error(
                    message="Chiết khấu lớn hơn tổng tiền nhập.",
                    errors={"discount_amount": "Discount exceeds total."},
                    status_code=status.HTTP_400_BAD_REQUEST)
            total -= order_discount
            now = timezone.now()
            if importer_id:
                get_object_or_404(Staff, pk=importer_id,
                                  deleted_at__isnull=True)
            cash_returned = data.get(
                "is_cash_returned", data.get("da_chuyen_lai"))
            purchase = Purchase.objects.create(
                purchase_no=services.next_code(Purchase, "purchase_no", "PO"),
                supplier=supplier, warehouse=warehouse,
                purchase_staff_id=importer_id,
                purchase_status=purchase_status,
                supplier_name_snapshot=supplier.supplier_name,
                warehouse_name_snapshot=warehouse.warehouse_name,
                purchase_date=data.get("purchase_date") or now,
                received_date=data.get("received_date") or now,
                total_amount=services.money(total),
                batch_code=purchase_batch_code,
                restock_lot=restock_lot,
                cash_returned_at=now if cash_returned else None,
                note=data.get("note") or None,
                created_by=request.user, updated_by=request.user,
            )
            PurchaseItem.objects.bulk_create([
                PurchaseItem(
                    purchase=purchase, product_variant=variant,
                    sku_snapshot=variant.sku,
                    product_name_snapshot=variant.product.name,
                    quantity=quantity, unit_cost=unit_cost,
                    discount_amount=discount, subtotal=subtotal,
                    created_by=request.user, updated_by=request.user,
                ) for variant, quantity, unit_cost, discount, subtotal in lines
            ])
            txn = services.create_inventory_transaction(
                type_code="PURCHASE", type_name="Nhập hàng",
                reference_type="PURCHASE", reference_id=purchase.id,
                user=request.user, note=data.get("note") or None)
            # Bundle lines stock-in their components, never the bundle.
            requirements = services.expand_requirements(
                [(variant, quantity)
                 for variant, quantity, *_ in lines])
            for entry in requirements.values():
                services.apply_inventory_change(
                    warehouse=warehouse, variant=entry["variant"],
                    delta=entry["quantity"], movement_code="IN",
                    transaction_obj=txn, user=request.user,
                    note="; ".join(entry["notes"]) or None)
            purchase.inventory_transaction = txn
            purchase.save(update_fields=["inventory_transaction", "updated_at"])
            if restock_lot is not None:
                paid = restock_lot.contributions.filter(
                    deleted_at__isnull=True).aggregate(
                    t=Sum("amount_paid"))["t"] or Decimal("0")
                shortfall = max(restock_lot.planned_amount - paid,
                                Decimal("0"))
                rows = list(restock_lot.contributions.filter(
                    deleted_at__isnull=True))
                if shortfall and rows:
                    per_person = services.money(shortfall / len(rows))
                    for row in rows:
                        row.advance_due = per_person
                        row.save(update_fields=["advance_due", "updated_at"])
                restock_lot.status = "PURCHASED"
                restock_lot.save(update_fields=["status", "updated_at"])

        purchase = Purchase.objects.select_related(
            "purchase_status", "supplier", "warehouse", "purchase_staff") \
            .prefetch_related(Prefetch(
                "items",
                queryset=PurchaseItem.objects.filter(
                    deleted_at__isnull=True).order_by("id"))) \
            .get(pk=purchase.pk)
        return ApiResponse.success(data=PurchaseSerializer(purchase).data,
                                   message="Purchase created; stock increased.",
                                   status_code=status.HTTP_201_CREATED)


class AdminPurchaseDetailView(APIView):
    serializer_class = PurchaseSerializer
    permission_classes = [IsStaff]

    def _purchase(self, pk):
        return get_object_or_404(
            Purchase.objects.select_related(
                "purchase_status", "supplier", "warehouse",
                "purchase_staff", "restock_lot",
                "restock_lot__source_batch")
            .prefetch_related(Prefetch(
                "items",
                queryset=PurchaseItem.objects.filter(
                    deleted_at__isnull=True).order_by("id"))),
            pk=pk, deleted_at__isnull=True)

    def get(self, request, pk):
        return ApiResponse.success(
            data=PurchaseSerializer(self._purchase(pk)).data)

    def patch(self, request, pk):
        """Edit a purchase; stock follows the delta.

        supplier_id / supplier_name (find-or-create like POST),
        warehouse_id, purchase_date, order-level discount_amount
        and items[] (full line replacement) are editable. When
        items, warehouse or status change, stock moves by
        (new effect - old effect) with bundles expanded; CANCELLED
        has no stock effect, so cancelling reverses the stock-in
        and leaving CANCELLED re-applies it. A delta that would
        make a warehouse negative is a 400 and rolls everything
        back. total_amount = sum(quantity * unit_cost
        - line discount) - order-level discount; replacing items
        without discount_amount keeps the previous order-level
        discount.
        """
        existing = self._purchase(pk)  # 404 before validating
        if batches.batch_is_closed(existing.batch_code) \
                and existing.restock_lot_id is None:
            return batches.closed_batch_error(existing.batch_code)
        serializer = PurchaseUpdateSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        data = serializer.validated_data
        requested_batch = data.get("batch_code") or data.get("batch")
        if requested_batch and batches.batch_is_closed(requested_batch):
            return batches.closed_batch_error(requested_batch)
        try:
            with transaction.atomic():
                purchase = get_object_or_404(
                    Purchase.objects.select_for_update(of=("self",))
                    .select_related("purchase_status", "supplier",
                                    "warehouse", "purchase_staff"),
                    pk=pk, deleted_at__isnull=True)
                old_status_code = purchase.purchase_status.code
                old_warehouse = purchase.warehouse
                old_items = _live_document_items(
                    PurchaseItem, "purchase", purchase)

                new_status = purchase.purchase_status
                if data.get("status_code"):
                    new_status = _resolve_document_status(
                        PurchaseStatus, data["status_code"],
                        PURCHASE_STATUS_NAMES)
                new_status_code = new_status.code

                supplier = purchase.supplier
                if data.get("supplier_id"):
                    supplier = get_object_or_404(
                        Supplier, pk=data["supplier_id"], is_active=True,
                        deleted_at__isnull=True)
                elif (data.get("supplier_name") or "").strip():
                    supplier_name = data["supplier_name"].strip()
                    supplier = Supplier.objects.filter(
                        supplier_name__iexact=supplier_name,
                        deleted_at__isnull=True).first()
                    if supplier is None:
                        supplier = Supplier.objects.create(
                            supplier_code=services.next_code(
                                Supplier, "supplier_code", "SUP"),
                            supplier_name=supplier_name,
                            created_by=request.user,
                            updated_by=request.user)

                warehouse = old_warehouse
                if data.get("warehouse_id"):
                    warehouse = get_object_or_404(
                        Warehouse, pk=data["warehouse_id"],
                        is_active=True, deleted_at__isnull=True)

                if "purchase_staff_id" in data \
                        and data["purchase_staff_id"] is not None:
                    get_object_or_404(
                        Staff, pk=data["purchase_staff_id"],
                        deleted_at__isnull=True)

                # Lines + money.
                new_lines = None
                total_amount = purchase.total_amount
                if "items" in data:
                    variant_ids = [i["resolved_variant_id"]
                                   for i in data["items"]]
                    variants = _fetch_stock_variants(variant_ids)
                    missing = [vid for vid in variant_ids
                               if vid not in variants]
                    if missing:
                        raise _DocumentEditError(
                            "Sản phẩm không tồn tại.",
                            {"items": "Unknown product_variant_id(s): "
                                      f"{missing}"})
                    new_lines = []
                    line_total = Decimal("0")
                    for item in data["items"]:
                        variant = variants[item["resolved_variant_id"]]
                        quantity = Decimal(item["quantity"])
                        unit_cost = services.money(item["unit_cost"])
                        discount = services.money(
                            item.get("discount_amount") or 0)
                        subtotal = services.money(
                            quantity * unit_cost - discount)
                        if subtotal < 0:
                            raise _DocumentEditError(
                                "Chiết khấu dòng lớn hơn thành tiền "
                                f"của {variant.sku}.",
                                {"items": "discount_amount too large "
                                          f"for {variant.sku}."})
                        line_total += subtotal
                        new_lines.append((variant, quantity, unit_cost,
                                          discount, subtotal))
                    if "discount_amount" in data:
                        order_discount = services.money(
                            data["discount_amount"])
                    else:
                        # Keep the previous order-level discount:
                        # old line subtotals - old total.
                        order_discount = sum(
                            (item.subtotal for item in old_items),
                            Decimal("0")) - purchase.total_amount
                    if order_discount > line_total:
                        raise _DocumentEditError(
                            "Chiết khấu tổng lớn hơn tổng tiền hàng; "
                            "hãy gửi discount_amount mới nhỏ hơn.",
                            {"discount_amount":
                             "Discount exceeds total."})
                    total_amount = services.money(
                        line_total - order_discount)
                elif "discount_amount" in data:
                    line_total = sum(
                        (item.subtotal for item in old_items),
                        Decimal("0"))
                    order_discount = services.money(
                        data["discount_amount"])
                    if order_discount > line_total:
                        raise _DocumentEditError(
                            "Chiết khấu tổng lớn hơn tổng tiền hàng.",
                            {"discount_amount":
                             "Discount exceeds total."})
                    total_amount = services.money(
                        line_total - order_discount)

                # Stock delta when items / warehouse / status move.
                if ("items" in data
                        or warehouse.id != old_warehouse.id
                        or new_status_code != old_status_code):
                    old_stock_lines = [
                        (item.product_variant, item.quantity)
                        for item in old_items]
                    new_stock_lines = (
                        [(variant, quantity)
                         for variant, quantity, *_ in new_lines]
                        if new_lines is not None else old_stock_lines)
                    deltas = {}
                    if new_status_code != "CANCELLED":
                        _merge_stock_delta(
                            deltas, warehouse,
                            services.expand_requirements(
                                new_stock_lines), +1)
                    if old_status_code != "CANCELLED":
                        _merge_stock_delta(
                            deltas, old_warehouse,
                            services.expand_requirements(
                                old_stock_lines), -1)
                    txn = _apply_stock_deltas(
                        deltas, type_code="PURCHASE",
                        type_name="Nhập hàng",
                        reference_type="PURCHASE",
                        reference_id=purchase.id, user=request.user,
                        note=f"Điều chỉnh nhập hàng "
                             f"{purchase.purchase_no}")
                    if txn is not None \
                            and purchase.inventory_transaction_id is None:
                        purchase.inventory_transaction = txn

                purchase.purchase_status = new_status
                purchase.supplier = supplier
                purchase.supplier_name_snapshot = supplier.supplier_name
                purchase.warehouse = warehouse
                purchase.warehouse_name_snapshot = \
                    warehouse.warehouse_name
                purchase.total_amount = total_amount
                if "purchase_date" in data:
                    purchase.purchase_date = data["purchase_date"]
                if "received_date" in data:
                    purchase.received_date = data["received_date"]
                if "batch_code" in data or "batch" in data:
                    purchase.batch_code = (data.get("batch_code")
                                           or data.get("batch") or None)
                if "restock_lot_id" in data:
                    purchase.restock_lot_id = data["restock_lot_id"]
                if "note" in data:
                    purchase.note = data["note"] or None
                if "purchase_staff_id" in data:
                    purchase.purchase_staff_id = \
                        data["purchase_staff_id"]
                cash_returned = data.get(
                    "is_cash_returned", data.get("da_chuyen_lai"))
                if cash_returned is True \
                        and purchase.cash_returned_at is None:
                    purchase.cash_returned_at = timezone.now()
                elif cash_returned is False:
                    purchase.cash_returned_at = None
                purchase.updated_by = request.user
                purchase.save()

                if new_lines is not None:
                    PurchaseItem.objects.filter(
                        purchase=purchase,
                        deleted_at__isnull=True).update(
                        deleted_at=timezone.now(),
                        deleted_by=request.user)
                    PurchaseItem.objects.bulk_create([
                        PurchaseItem(
                            purchase=purchase,
                            product_variant=variant,
                            sku_snapshot=variant.sku,
                            product_name_snapshot=variant.product.name,
                            quantity=quantity, unit_cost=unit_cost,
                            discount_amount=discount,
                            subtotal=subtotal,
                            created_by=request.user,
                            updated_by=request.user,
                        ) for variant, quantity, unit_cost, discount,
                        subtotal in new_lines
                    ])
        except _DocumentEditError as exc:
            return _document_edit_response(exc)
        except services.InsufficientStockError as exc:
            return insufficient_stock_response(exc)
        except services.BundleConfigurationError as exc:
            return bundle_configuration_response(exc)
        return ApiResponse.success(
            data=PurchaseSerializer(self._purchase(pk)).data,
            message="Purchase updated.")


class AdminAdjustmentListCreateView(APIView):
    serializer_class = StockAdjustmentSerializer
    permission_classes = [IsStaff]

    def get(self, request):
        qs = (StockAdjustment.objects.filter(deleted_at__isnull=True)
              .select_related("adjustment_reason", "warehouse",
                              "adjustment_staff")
              .prefetch_related("items"))
        search = querying.search_term(request)
        if search:
            qs = qs.filter(
                Q(adjustment_no__icontains=search)
                | Q(note__icontains=search)
                | Q(items__sku_snapshot__icontains=search)
                | Q(items__product_name_snapshot__icontains=search))
        qs = querying.apply_date_range(qs, request, "adjustment_date")
        qs = querying.apply_staff(
            qs, request, id_fields=["adjustment_staff_id"],
            name_fields=["adjustment_staff__full_name"])
        warehouse_id = querying.int_param(request, "warehouse_id")
        if warehouse_id is not None:
            qs = qs.filter(warehouse_id=warehouse_id)
        qs = querying.apply_product(
            qs, request,
            product_id_field="items__product_variant__product_id",
            variant_id_field="items__product_variant_id",
            sku_field="items__sku_snapshot",
            name_fields=["items__product_name_snapshot"])
        qs = qs.distinct()
        qs = querying.apply_sort(
            qs, request,
            {"adjustment_date": "adjustment_date",
             "created_at": "created_at", "id": "id"},
            default=["-adjustment_date", "-id"])
        return paginate(request, self, qs, StockAdjustmentSerializer)

    def post(self, request):
        serializer = AdjustmentCreateSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        data = serializer.validated_data
        warehouse = get_object_or_404(
            Warehouse, pk=data["warehouse_id"], is_active=True,
            deleted_at__isnull=True)
        if data.get("adjustment_reason_id"):
            reason = get_object_or_404(
                AdjustmentReason, pk=data["adjustment_reason_id"],
                deleted_at__isnull=True)
        else:
            reason = services.get_or_create_lookup(
                AdjustmentReason, data.get("reason_code") or "STOCKTAKE",
                "Kiểm kê")
        variant_ids = [i["resolved_variant_id"] for i in data["items"]]
        variants = {v.id: v for v in ProductVariant.objects.filter(
            id__in=variant_ids, deleted_at__isnull=True).select_related("product")}
        missing = [vid for vid in variant_ids if vid not in variants]
        if missing:
            return ApiResponse.error(
                message="Some products are unavailable.",
                errors={"items": f"Unknown product_variant_id(s): {missing}"},
                status_code=status.HTTP_400_BAD_REQUEST)
        bundle_skus = [v.sku for v in variants.values()
                       if v.product.is_bundle]
        if bundle_skus:
            return ApiResponse.error(
                message="Bundle không có tồn kho riêng; hãy điều chỉnh "
                        "từng thành phần.",
                errors={"items": f"Bundle variant(s): {bundle_skus}"},
                status_code=status.HTTP_400_BAD_REQUEST)

        with transaction.atomic():
            adjustment = StockAdjustment.objects.create(
                adjustment_no=services.next_code(
                    StockAdjustment, "adjustment_no", "SA"),
                warehouse=warehouse,
                adjustment_staff_id=request.user.staff_id,
                adjustment_reason=reason,
                adjustment_date=timezone.now(),
                note=data.get("note") or None,
                created_by=request.user, updated_by=request.user,
            )
            txn = services.create_inventory_transaction(
                type_code="ADJUSTMENT", type_name="Điều chỉnh tồn kho",
                reference_type="STOCK_ADJUSTMENT", reference_id=adjustment.id,
                user=request.user, note=data.get("note") or None)
            audit_items = []
            for item in data["items"]:
                variant = variants[item["resolved_variant_id"]]
                actual = Decimal(item["actual_quantity"])
                row = WarehouseInventory.objects.filter(
                    warehouse=warehouse, product_variant=variant).first()
                system_qty = row.quantity if row else Decimal("0")
                delta = actual - system_qty
                audit_items.append({
                    "product_variant_id": variant.id, "sku": variant.sku,
                    "system_quantity": str(system_qty),
                    "actual_quantity": str(actual),
                    "adjustment_quantity": str(delta)})
                StockAdjustmentItem.objects.create(
                    stock_adjustment=adjustment, product_variant=variant,
                    sku_snapshot=variant.sku,
                    product_name_snapshot=variant.product.name,
                    system_quantity=system_qty, actual_quantity=actual,
                    adjustment_quantity=delta,
                    created_by=request.user, updated_by=request.user,
                )
                if delta:
                    services.apply_inventory_change(
                        warehouse=warehouse, variant=variant, delta=delta,
                        movement_code="IN" if delta > 0 else "OUT",
                        transaction_obj=txn, user=request.user)
                elif row is None:
                    WarehouseInventory.objects.create(
                        warehouse=warehouse, product_variant=variant,
                        quantity=actual)
            adjustment.inventory_transaction = txn
            adjustment.save(update_fields=["inventory_transaction", "updated_at"])
            audit(request, "INVENTORY", "stock_adjustments",
                  adjustment.id, "CREATED",
                  {"adjustment_no": adjustment.adjustment_no,
                   "warehouse_id": warehouse.id,
                   "warehouse_code": warehouse.warehouse_code,
                   "reason_code": reason.code,
                   "note": data.get("note") or None,
                   "items": audit_items})

        adjustment = StockAdjustment.objects.select_related("adjustment_reason") \
            .prefetch_related("items").get(pk=adjustment.pk)
        return ApiResponse.success(data=StockAdjustmentSerializer(adjustment).data,
                                   message="Stock adjusted.",
                                   status_code=status.HTTP_201_CREATED)


class AdminSalesReportView(APIView):
    serializer_class = SalesReportSerializer
    permission_classes = [IsStaff]

    def get(self, request):
        period = request.query_params.get("period", "day")
        if period not in ("day", "month"):
            return ApiResponse.error(
                message="period must be 'day' or 'month'.",
                errors={"period": "Must be 'day' or 'month'."},
                status_code=status.HTTP_400_BAD_REQUEST)
        anchor_raw = request.query_params.get("date")
        try:
            anchor = (datetime.strptime(anchor_raw, "%Y-%m-%d").date()
                      if anchor_raw else timezone.localdate())
        except ValueError:
            return ApiResponse.error(
                message="date must be YYYY-MM-DD.",
                errors={"date": "Must be YYYY-MM-DD."},
                status_code=status.HTTP_400_BAD_REQUEST)
        if period == "day":
            start_date, end_date = anchor, anchor + timedelta(days=1)
        else:
            start_date = anchor.replace(day=1)
            end_date = (start_date.replace(year=start_date.year + 1, month=1)
                        if start_date.month == 12
                        else start_date.replace(month=start_date.month + 1))
        tz = timezone.get_current_timezone()
        start = datetime.combine(start_date, time.min, tzinfo=tz)
        end = datetime.combine(end_date, time.min, tzinfo=tz)

        orders = Order.objects.filter(
            deleted_at__isnull=True, is_active=True,
            order_date__gte=start, order_date__lt=end,
        ).exclude(order_status__code__in=["CANCELLED", "RETURNED"])
        totals = orders.aggregate(
            orders_count=Count("id"),
            product_subtotal=Sum("product_subtotal"),
            discount_amount=Sum("discount_amount"),
            product_total=Sum("product_total"),
            shipping_fee=Sum("shipping_fee"),
            order_total=Sum("order_total"),
        )
        by_product = (
            OrderItem.objects.filter(
                order__in=orders, deleted_at__isnull=True)
            .values("product_variant_id", "sku_snapshot",
                    "product_name_snapshot")
            .annotate(quantity_sold=Sum("quantity"), revenue=Sum("subtotal"),
                      orders_count=Count("order", distinct=True))
            .order_by("-revenue")
        )
        by_status = (
            orders.values("order_status__code")
            .annotate(orders_count=Count("id"), order_total=Sum("order_total"))
            .order_by("order_status__code")
        )

        def dec(value):
            return str(services.money(value or 0))

        return ApiResponse.success(data={
            "period": period,
            "date_from": start_date.isoformat(),
            "date_to": (end_date - timedelta(days=1)).isoformat(),
            "totals": {
                "orders_count": totals["orders_count"] or 0,
                "product_subtotal": dec(totals["product_subtotal"]),
                "discount_amount": dec(totals["discount_amount"]),
                "product_total": dec(totals["product_total"]),
                "shipping_fee": dec(totals["shipping_fee"]),
                "order_total": dec(totals["order_total"]),
            },
            "by_product": [{
                "product_variant_id": row["product_variant_id"],
                "sku": row["sku_snapshot"],
                "product_name": row["product_name_snapshot"],
                "quantity_sold": str(row["quantity_sold"] or 0),
                "revenue": dec(row["revenue"]),
                "orders_count": row["orders_count"],
            } for row in by_product],
            "by_status": [{
                "status_code": row["order_status__code"],
                "orders_count": row["orders_count"],
                "order_total": dec(row["order_total"]),
            } for row in by_status],
        })


# ---------------------------------------------------------------------------
# Chia hàng: transfers between per-person warehouses
# ---------------------------------------------------------------------------
class AdminTransferListCreateView(APIView):
    serializer_class = TransferSerializer
    permission_classes = [IsStaff]

    @extend_schema(operation_id="admin_transfers_list")
    def get(self, request):
        qs = (Transfer.objects.filter(deleted_at__isnull=True)
              .select_related("transfer_status", "transfer_reason",
                              "source_warehouse",
                              "source_warehouse__manager_staff",
                              "destination_warehouse",
                              "destination_warehouse__manager_staff",
                              "transfer_staff", "received_staff")
              .prefetch_related(Prefetch(
                  "items",
                  queryset=TransferItem.objects.filter(
                      deleted_at__isnull=True).order_by("id"))))
        qs = querying.apply_status(qs, request, "transfer_status__code")
        search = querying.search_term(request)
        if search:
            qs = qs.filter(
                Q(transfer_no__icontains=search)
                | Q(source_warehouse_snapshot__icontains=search)
                | Q(destination_warehouse_snapshot__icontains=search)
                | Q(note__icontains=search)
                | Q(items__sku_snapshot__icontains=search)
                | Q(items__product_name_snapshot__icontains=search))
        qs = querying.apply_date_range(qs, request, "transfer_date")
        # Chia hàng is per person: staff matches either side (explicit
        # transfer/received staff or the warehouse managers).
        qs = querying.apply_staff(
            qs, request,
            id_fields=["transfer_staff_id", "received_staff_id",
                       "source_warehouse__manager_staff_id",
                       "destination_warehouse__manager_staff_id"],
            name_fields=["transfer_staff__full_name",
                         "received_staff__full_name",
                         "source_warehouse__manager_staff__full_name",
                         "destination_warehouse__manager_staff__full_name"])
        qs = querying.apply_staff(
            qs, request,
            id_fields=["source_warehouse__manager_staff_id",
                       "transfer_staff_id"],
            name_fields=["source_warehouse__manager_staff__full_name"],
            param_names=("from_staff_id", "source_staff_id"))
        qs = querying.apply_staff(
            qs, request,
            id_fields=["destination_warehouse__manager_staff_id",
                       "received_staff_id"],
            name_fields=["destination_warehouse__manager_staff__full_name"],
            param_names=("to_staff_id", "destination_staff_id"))
        for param_name in ("source_warehouse_id",
                           "destination_warehouse_id"):
            value = querying.int_param(request, param_name)
            if value is not None:
                qs = qs.filter(**{param_name: value})
        qs = querying.apply_product(
            qs, request,
            product_id_field="items__product_variant__product_id",
            variant_id_field="items__product_variant_id",
            sku_field="items__sku_snapshot",
            name_fields=["items__product_name_snapshot"])
        qs = qs.distinct()
        qs = querying.apply_sort(
            qs, request,
            {"transfer_date": "transfer_date",
             "created_at": "created_at", "transfer_no": "transfer_no",
             "id": "id"},
            default=["-transfer_date", "-id"])
        return paginate(request, self, qs, TransferSerializer)

    def post(self, request):
        serializer = TransferCreateSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        data = serializer.validated_data
        def resolve_warehouse(warehouse_id, staff_id, field):
            if warehouse_id:
                return get_object_or_404(
                    Warehouse, pk=warehouse_id, is_active=True,
                    deleted_at__isnull=True)
            if staff_id:
                staff = get_object_or_404(Staff, pk=staff_id,
                                          deleted_at__isnull=True)
                warehouse = Warehouse.objects.filter(
                    Q(pk=staff.default_warehouse_id)
                    | Q(manager_staff=staff),
                    is_active=True, deleted_at__isnull=True).first()
                if warehouse is None:
                    return None
                return warehouse
            return None

        source = resolve_warehouse(
            data.get("source_warehouse_id"),
            data.get("from_staff_id") or data.get("source_staff_id"),
            "source_warehouse_id")
        destination = resolve_warehouse(
            data.get("destination_warehouse_id"),
            data.get("to_staff_id") or data.get("destination_staff_id"),
            "destination_warehouse_id")
        if source is None or destination is None:
            return ApiResponse.error(
                message="Source/destination warehouse or staff is required.",
                errors={"source_warehouse_id":
                        "Provide warehouse id or staff id for both sides."},
                status_code=status.HTTP_400_BAD_REQUEST)
        if source.id == destination.id:
            return ApiResponse.error(
                message="Source and destination warehouses must differ.",
                errors={"destination_warehouse_id": "Must differ from source."},
                status_code=status.HTTP_400_BAD_REQUEST)
        if data.get("transfer_reason_id"):
            reason = get_object_or_404(
                TransferReason, pk=data["transfer_reason_id"],
                deleted_at__isnull=True)
        else:
            reason = services.get_or_create_lookup(
                TransferReason, data.get("reason_code") or "RESTOCK",
                "Bổ sung hàng")
        received_staff_id = data.get("received_staff_id") \
            or destination.manager_staff_id
        if received_staff_id:
            get_object_or_404(Staff, pk=received_staff_id,
                              deleted_at__isnull=True)
        variant_ids = [i["resolved_variant_id"] for i in data["items"]]
        variants = {v.id: v for v in ProductVariant.objects.filter(
            id__in=variant_ids, deleted_at__isnull=True)
            .select_related("product").prefetch_related(Prefetch(
                "combo_items",
                queryset=ComboItem.objects.filter(deleted_at__isnull=True)
                .select_related("component_variant",
                                "component_variant__product")))}
        missing = [vid for vid in variant_ids if vid not in variants]
        if missing:
            return ApiResponse.error(
                message="Some products are unavailable.",
                errors={"items": f"Unknown product_variant_id(s): {missing}"},
                status_code=status.HTTP_400_BAD_REQUEST)
        try:
            # Bundle lines move their components between people.
            requirements = services.expand_requirements(
                [(variants[i["resolved_variant_id"]],
                  Decimal(i["quantity"])) for i in data["items"]])
        except services.BundleConfigurationError as exc:
            return bundle_configuration_response(exc)

        with transaction.atomic():
            # Validate source stock under row locks before moving anything.
            needed = {vid: entry["quantity"]
                      for vid, entry in requirements.items()}
            rows = {row.product_variant_id: row for row in
                    WarehouseInventory.objects.select_for_update().filter(
                        warehouse=source,
                        product_variant_id__in=list(needed))}
            insufficient = [
                requirements[vid]["variant"].sku
                for vid, qty in needed.items()
                if (rows[vid].quantity if vid in rows else Decimal("0")) < qty]
            if insufficient:
                return ApiResponse.error(
                    message="Insufficient stock in source warehouse.",
                    errors={"items": f"Insufficient stock: {insufficient}"},
                    status_code=status.HTTP_400_BAD_REQUEST)

            transfer_status = services.get_or_create_lookup(
                TransferStatus, "COMPLETED", "Hoàn thành")
            transfer = Transfer.objects.create(
                transfer_no=services.next_code(Transfer, "transfer_no", "TF"),
                source_warehouse=source,
                destination_warehouse=destination,
                transfer_staff_id=request.user.staff_id,
                received_staff_id=received_staff_id,
                transfer_reason=reason,
                transfer_status=transfer_status,
                source_warehouse_snapshot=source.warehouse_name,
                destination_warehouse_snapshot=destination.warehouse_name,
                transfer_date=data.get("transfer_date") or timezone.now(),
                note=data.get("note") or None,
                created_by=request.user, updated_by=request.user,
            )
            TransferItem.objects.bulk_create([
                TransferItem(
                    transfer=transfer,
                    product_variant=variants[item["resolved_variant_id"]],
                    sku_snapshot=variants[item["resolved_variant_id"]].sku,
                    product_name_snapshot=variants[
                        item["resolved_variant_id"]].product.name,
                    quantity=Decimal(item["quantity"]),
                    created_by=request.user, updated_by=request.user,
                ) for item in data["items"]
            ])
            txn = services.create_inventory_transaction(
                type_code="TRANSFER", type_name="Chuyển kho",
                reference_type="TRANSFER", reference_id=transfer.id,
                user=request.user, note=data.get("note") or None)
            for entry in requirements.values():
                variant, quantity = entry["variant"], entry["quantity"]
                note = "; ".join(entry["notes"]) or None
                services.apply_inventory_change(
                    warehouse=source, variant=variant, delta=-quantity,
                    movement_code="OUT", transaction_obj=txn,
                    user=request.user, note=note)
                services.apply_inventory_change(
                    warehouse=destination, variant=variant, delta=quantity,
                    movement_code="IN", transaction_obj=txn,
                    user=request.user, note=note)
            transfer.inventory_transaction = txn
            transfer.save(update_fields=["inventory_transaction",
                                         "updated_at"])

        transfer = Transfer.objects.select_related(
            "transfer_status", "transfer_reason", "source_warehouse",
            "source_warehouse__manager_staff", "destination_warehouse",
            "destination_warehouse__manager_staff", "transfer_staff",
            "received_staff") \
            .prefetch_related(Prefetch(
                "items",
                queryset=TransferItem.objects.filter(
                    deleted_at__isnull=True).order_by("id"))) \
            .get(pk=transfer.pk)
        return ApiResponse.success(
            data=TransferSerializer(transfer).data,
            message="Transfer completed; stock moved.",
            status_code=status.HTTP_201_CREATED)


class AdminTransferDetailView(APIView):
    serializer_class = TransferSerializer
    permission_classes = [IsStaff]

    def _transfer(self, pk):
        return get_object_or_404(
            Transfer.objects.select_related(
                "transfer_status", "transfer_reason", "source_warehouse",
                "source_warehouse__manager_staff",
                "destination_warehouse",
                "destination_warehouse__manager_staff", "transfer_staff",
                "received_staff")
            .prefetch_related(Prefetch(
                "items",
                queryset=TransferItem.objects.filter(
                    deleted_at__isnull=True).order_by("id"))),
            pk=pk, deleted_at__isnull=True)

    def get(self, request, pk):
        return ApiResponse.success(
            data=TransferSerializer(self._transfer(pk)).data)

    def patch(self, request, pk):
        """Edit a transfer; stock follows the delta on both sides.

        note, items[] (full line replacement) and status_code are
        editable, as are source/destination warehouse, transfer_date
        and received/transfer staff. When items, warehouses or
        status change, stock moves by (new effect - old effect)
        with bundles expanded: the source warehouse is debited and
        the destination credited. CANCELLED has no stock effect, so
        cancelling reverses the move and leaving CANCELLED (e.g.
        back to COMPLETED) re-applies it. A delta that would make
        either warehouse negative is a 400 and rolls everything
        back.
        """
        self._transfer(pk)  # 404 before validating the body
        serializer = TransferUpdateSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        data = serializer.validated_data
        try:
            with transaction.atomic():
                transfer = get_object_or_404(
                    Transfer.objects.select_for_update(of=("self",))
                    .select_related("transfer_status", "transfer_reason",
                                    "source_warehouse",
                                    "destination_warehouse",
                                    "transfer_staff", "received_staff"),
                    pk=pk, deleted_at__isnull=True)
                old_status_code = transfer.transfer_status.code
                old_source = transfer.source_warehouse
                old_destination = transfer.destination_warehouse
                old_items = _live_document_items(
                    TransferItem, "transfer", transfer)

                new_status = transfer.transfer_status
                if data.get("status_code"):
                    new_status = _resolve_document_status(
                        TransferStatus, data["status_code"],
                        TRANSFER_STATUS_NAMES)
                new_status_code = new_status.code

                source = old_source
                if data.get("source_warehouse_id"):
                    source = get_object_or_404(
                        Warehouse, pk=data["source_warehouse_id"],
                        is_active=True, deleted_at__isnull=True)
                destination = old_destination
                if data.get("destination_warehouse_id"):
                    destination = get_object_or_404(
                        Warehouse, pk=data["destination_warehouse_id"],
                        is_active=True, deleted_at__isnull=True)
                if source.id == destination.id:
                    raise _DocumentEditError(
                        "Kho chia và kho nhận phải khác nhau.",
                        {"destination_warehouse_id":
                         "Must differ from source."})

                for field in ("received_staff_id", "transfer_staff_id"):
                    if data.get(field) is not None:
                        get_object_or_404(
                            Staff, pk=data[field],
                            deleted_at__isnull=True)

                new_lines = None
                if "items" in data:
                    variant_ids = [i["resolved_variant_id"]
                                   for i in data["items"]]
                    variants = _fetch_stock_variants(variant_ids)
                    missing = [vid for vid in variant_ids
                               if vid not in variants]
                    if missing:
                        raise _DocumentEditError(
                            "Sản phẩm không tồn tại.",
                            {"items": "Unknown product_variant_id(s): "
                                      f"{missing}"})
                    new_lines = [
                        (variants[item["resolved_variant_id"]],
                         Decimal(item["quantity"]))
                        for item in data["items"]]

                if ("items" in data
                        or source.id != old_source.id
                        or destination.id != old_destination.id
                        or new_status_code != old_status_code):
                    old_stock_lines = [
                        (item.product_variant, item.quantity)
                        for item in old_items]
                    new_stock_lines = (
                        new_lines if new_lines is not None
                        else old_stock_lines)
                    deltas = {}
                    if new_status_code != "CANCELLED":
                        requirements = services.expand_requirements(
                            new_stock_lines)
                        _merge_stock_delta(deltas, source,
                                           requirements, -1)
                        _merge_stock_delta(deltas, destination,
                                           requirements, +1)
                    if old_status_code != "CANCELLED":
                        requirements = services.expand_requirements(
                            old_stock_lines)
                        _merge_stock_delta(deltas, old_source,
                                           requirements, +1)
                        _merge_stock_delta(deltas, old_destination,
                                           requirements, -1)
                    txn = _apply_stock_deltas(
                        deltas, type_code="TRANSFER",
                        type_name="Chuyển kho",
                        reference_type="TRANSFER",
                        reference_id=transfer.id, user=request.user,
                        note=f"Điều chỉnh chia hàng "
                             f"{transfer.transfer_no}")
                    if txn is not None \
                            and transfer.inventory_transaction_id is None:
                        transfer.inventory_transaction = txn

                transfer.transfer_status = new_status
                transfer.source_warehouse = source
                transfer.source_warehouse_snapshot = \
                    source.warehouse_name
                transfer.destination_warehouse = destination
                transfer.destination_warehouse_snapshot = \
                    destination.warehouse_name
                if "note" in data:
                    transfer.note = data["note"] or None
                if "transfer_date" in data:
                    transfer.transfer_date = data["transfer_date"]
                if "received_staff_id" in data:
                    transfer.received_staff_id = \
                        data["received_staff_id"]
                elif destination.id != old_destination.id:
                    # Mirror POST: receiver defaults to the new
                    # destination warehouse's manager.
                    transfer.received_staff_id = \
                        destination.manager_staff_id
                if "transfer_staff_id" in data:
                    transfer.transfer_staff_id = \
                        data["transfer_staff_id"]
                transfer.updated_by = request.user
                transfer.save()

                if new_lines is not None:
                    TransferItem.objects.filter(
                        transfer=transfer,
                        deleted_at__isnull=True).update(
                        deleted_at=timezone.now(),
                        deleted_by=request.user)
                    TransferItem.objects.bulk_create([
                        TransferItem(
                            transfer=transfer,
                            product_variant=variant,
                            sku_snapshot=variant.sku,
                            product_name_snapshot=variant.product.name,
                            quantity=quantity,
                            created_by=request.user,
                            updated_by=request.user,
                        ) for variant, quantity in new_lines
                    ])
        except _DocumentEditError as exc:
            return _document_edit_response(exc)
        except services.InsufficientStockError as exc:
            return insufficient_stock_response(exc)
        except services.BundleConfigurationError as exc:
            return bundle_configuration_response(exc)
        return ApiResponse.success(
            data=TransferSerializer(self._transfer(pk)).data,
            message="Transfer updated.")


# ---------------------------------------------------------------------------
# Customers + loyalty points
# ---------------------------------------------------------------------------
class AdminCustomerRedeemPointsView(APIView):
    serializer_class = CustomerSerializer
    permission_classes = [IsStaff]

    def post(self, request, pk):
        serializer = RedeemPointsSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        data = serializer.validated_data
        variant_id = data.get("product_variant_id") or data.get("variant_id")
        variant = None
        if variant_id:
            variant = get_object_or_404(
                ProductVariant.objects.select_related("product")
                .prefetch_related(Prefetch(
                    "combo_items",
                    queryset=ComboItem.objects.filter(
                        deleted_at__isnull=True)
                    .select_related("component_variant",
                                    "component_variant__product"))),
                pk=variant_id, deleted_at__isnull=True)
        allocations = []
        try:
            return self._redeem(request, pk, data, variant)
        except services.InsufficientStockError as exc:
            return insufficient_stock_response(exc)
        except services.BundleConfigurationError as exc:
            return bundle_configuration_response(exc)

    def _redeem(self, request, pk, data, variant):
        allocations = []
        with transaction.atomic():
            customer = get_object_or_404(
                Customer.objects.select_for_update(), pk=pk,
                deleted_at__isnull=True)
            if customer.loyalty_points < data["points"]:
                return ApiResponse.error(
                    message="Insufficient loyalty points.",
                    errors={"points": f"Balance is {customer.loyalty_points}."},
                    status_code=status.HTTP_400_BAD_REQUEST)
            order = None
            if variant is not None:
                quantity = Decimal(data["quantity"])
                unit_price = services.money(variant.sale_price or 0)
                gross = services.money(unit_price * quantity)
                order = Order.objects.create(
                    order_no=services.next_code(Order, "order_no", "SO"),
                    customer=customer,
                    order_status=services.get_or_create_lookup(
                        OrderStatus, "COMPLETED",
                        services.ORDER_STATUS_NAMES["COMPLETED"]),
                    order_source=resolve_order_source("STORE"),
                    customer_name=customer.full_name,
                    customer_phone=customer.phone,
                    shipping_receiver_name=customer.full_name,
                    shipping_receiver_phone=customer.phone,
                    shipping_address="Đổi điểm tích lũy",
                    order_date=timezone.now(),
                    sale_staff_id=request.user.staff_id,
                    delivery_staff_id=request.user.staff_id,
                    completed_at=timezone.now(),
                    product_subtotal=gross, discount_amount=gross,
                    product_total=Decimal("0"), shipping_fee=Decimal("0"),
                    order_total=Decimal("0"),
                    internal_note=(
                        f"Đổi {data['points']} điểm tích lũy"
                        + (f". {data['note']}" if data.get("note") else "")),
                    created_by=request.user, updated_by=request.user,
                )
                bundle_note = services.bundle_snapshot_note(
                    variant, quantity)
                OrderItem.objects.create(
                    order=order, product_variant=variant,
                    sku_snapshot=variant.sku,
                    product_name_snapshot=variant.product.name,
                    quantity=quantity, unit_price=unit_price,
                    discount_amount=gross, subtotal=Decimal("0"),
                    points_earned=0,
                    note=(f"Đổi {data['points']} điểm"
                          + (f". {bundle_note}" if bundle_note else "")),
                    created_by=request.user, updated_by=request.user)
                allocations = services.deduct_stock(
                    requirements=services.expand_requirements(
                        [(variant, quantity)]),
                    reference_type="ORDER", reference_id=order.id,
                    user=request.user,
                    note=f"Đổi điểm đơn {order.order_no}")
                warehouse_ids = {a["warehouse_id"] for a in allocations}
                Order.objects.filter(pk=order.pk).update(
                    stock_deducted_at=timezone.now(),
                    stock_deducted_warehouse_id=(
                        next(iter(warehouse_ids))
                        if len(warehouse_ids) == 1 else None))
            # Ledger row for the redemption (history + balance).
            customer_services.apply_points(
                customer, -data["points"],
                customer_services.LoyaltyPointTransaction
                .TransactionType.REDEEM,
                order=order, user=request.user,
                note=(f"Đổi {data['points']} điểm tích lũy"
                      + (f". {data['note']}" if data.get("note") else "")))
            customer.refresh_from_db()
            customer_services.recompute_customer_totals(customer.id)
            audit(request, "CUSTOMER", "customers", customer.id,
                  "POINTS_REDEEMED",
                  {"points": data["points"],
                   "order_no": order.order_no if order else None,
                   "sku": variant.sku if variant else None})
        customer_services.attach_stats([customer])
        customer_services.attach_duplicates([customer])
        result = CustomerSerializer(customer).data
        result["points_history"] = \
            customer_services.points_history_payload(customer)
        result["points_redeemed"] = data["points"]
        result["stock_allocations"] = services.public_allocations(
            allocations)
        result["order"] = (OrderSerializer(
            order_queryset().get(pk=order.pk)).data
            if order else None)
        return ApiResponse.success(data=result, message="Points redeemed.",
                                   status_code=status.HTTP_201_CREATED)


# ---------------------------------------------------------------------------
# Money Bag (capital / withdrawals / chuyển quỹ)
# ---------------------------------------------------------------------------
def money_bag_summary(qs=None):
    qs = qs if qs is not None else MoneyBagTransaction.objects.filter(
        deleted_at__isnull=True, is_active=True)
    totals = {row["transaction_type"]: row["total"] or Decimal("0")
              for row in qs.values("transaction_type")
              .annotate(total=Sum("amount"))}
    fund_to_bag = qs.filter(
        transaction_type="FUND_TRANSFER", to_staff__isnull=True).aggregate(
        total=Sum("amount"))["total"] or Decimal("0")
    capital = totals.get("CAPITAL", Decimal("0"))
    withdrawals = totals.get("WITHDRAWAL", Decimal("0"))
    return {
        "capital": str(services.money(capital)),
        "withdrawals": str(services.money(withdrawals)),
        "fund_received": str(services.money(fund_to_bag)),
        "fund_transfers_total": str(services.money(
            totals.get("FUND_TRANSFER", Decimal("0")))),
        "balance": str(services.money(capital + fund_to_bag - withdrawals)),
    }


class AdminMoneyBagListCreateView(APIView):
    serializer_class = MoneyBagTransactionSerializer
    permission_classes = [IsStaff]

    def get(self, request):
        qs = (MoneyBagTransaction.objects.filter(deleted_at__isnull=True)
              .select_related("from_staff", "to_staff"))
        txn_type = request.query_params.get("transaction_type") \
            or request.query_params.get("type")
        if txn_type:
            qs = qs.filter(transaction_type=txn_type.upper())
        batch = querying.param(request, "batch_code", "batch")
        if batch:
            qs = qs.filter(batch_code=batch)
        search = querying.search_term(request)
        if search:
            qs = qs.filter(Q(transaction_no__icontains=search)
                           | Q(note__icontains=search)
                           | Q(batch_code__icontains=search)
                           | Q(from_staff__full_name__icontains=search)
                           | Q(to_staff__full_name__icontains=search))
        qs = querying.apply_date_range(qs, request, "transaction_date")
        qs = querying.apply_staff(
            qs, request, id_fields=["from_staff_id", "to_staff_id"],
            name_fields=["from_staff__full_name", "to_staff__full_name"])
        qs = qs.distinct()
        qs = querying.apply_sort(
            qs, request,
            {"transaction_date": "transaction_date", "amount": "amount",
             "created_at": "created_at", "id": "id"},
            default=["-transaction_date", "-id"])
        return paginate(request, self, qs, MoneyBagTransactionSerializer)

    def post(self, request):
        serializer = MoneyBagCreateSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        data = serializer.validated_data
        if data.get("batch_code") and batches.batch_is_closed(
                data["batch_code"]):
            return batches.closed_batch_error(data["batch_code"])
        for field in ("from_staff_id", "to_staff_id"):
            if data.get(field):
                get_object_or_404(Staff, pk=data[field],
                                  deleted_at__isnull=True)
        txn = MoneyBagTransaction.objects.create(
            transaction_no=services.next_code(
                MoneyBagTransaction, "transaction_no", "MB"),
            transaction_type=data["transaction_type"],
            amount=services.money(data["amount"]),
            from_staff_id=data.get("from_staff_id"),
            to_staff_id=data.get("to_staff_id"),
            transaction_date=data.get("transaction_date") or timezone.now(),
            batch_code=data.get("batch_code"),
            note=data.get("note") or None,
            created_by=request.user, updated_by=request.user,
        )
        result = MoneyBagTransactionSerializer(txn).data
        result["money_bag"] = money_bag_summary()
        return ApiResponse.success(data=result,
                                   message="Money Bag transaction recorded.",
                                   status_code=status.HTTP_201_CREATED)


# ---------------------------------------------------------------------------
# Reports (Excel): quantity by month, revenue by year, inventory value,
# per-person money, Money Bag
# ---------------------------------------------------------------------------
def _parse_date(value):
    return datetime.strptime(value, "%Y-%m-%d").date() if value else None


def _date_range(request):
    tz = timezone.get_current_timezone()
    start = _parse_date(request.query_params.get("from")
                        or request.query_params.get("date_from"))
    end = _parse_date(request.query_params.get("to")
                      or request.query_params.get("date_to"))
    start_dt = datetime.combine(start, time.min, tzinfo=tz) if start else None
    end_dt = (datetime.combine(end + timedelta(days=1), time.min, tzinfo=tz)
              if end else None)
    return start_dt, end_dt


def _valid_orders():
    return Order.objects.filter(
        deleted_at__isnull=True, is_active=True).exclude(
        order_status__code__in=["CANCELLED", "RETURNED"])


class AdminQuantityByMonthReportView(APIView):
    serializer_class = SalesReportSerializer
    permission_classes = [IsStaff]

    def get(self, request):
        try:
            year = int(request.query_params.get(
                "year", timezone.localdate().year))
        except ValueError:
            return ApiResponse.error(
                message="year must be an integer.",
                errors={"year": "Must be an integer."},
                status_code=status.HTTP_400_BAD_REQUEST)
        rows = (
            OrderItem.objects.filter(
                order__in=_valid_orders(), deleted_at__isnull=True,
                order__order_date__year=year)
            .annotate(month=ExtractMonth("order__order_date"))
            .values("month", "product_variant_id", "sku_snapshot",
                    "product_name_snapshot")
            .annotate(quantity_sold=Sum("quantity"),
                      revenue=Sum("subtotal"),
                      orders_count=Count("order", distinct=True))
            .order_by("month", "-quantity_sold"))
        return ApiResponse.success(data={
            "year": year,
            "rows": [{
                "month": row["month"],
                "product_variant_id": row["product_variant_id"],
                "sku": row["sku_snapshot"],
                "product_name": row["product_name_snapshot"],
                "quantity_sold": str(row["quantity_sold"] or 0),
                "revenue": str(services.money(row["revenue"])),
                "orders_count": row["orders_count"],
            } for row in rows],
        })


class AdminRevenueByYearReportView(APIView):
    serializer_class = SalesReportSerializer
    permission_classes = [IsStaff]

    def get(self, request):
        rows = (
            _valid_orders().annotate(year=ExtractYear("order_date"))
            .values("year")
            .annotate(orders_count=Count("id"),
                      shipping_fee=Sum("shipping_fee"),
                      revenue=Sum("product_total"))
            .order_by("year"))
        purchase_rows = {
            row["year"]: row["total"] or Decimal("0")
            for row in Purchase.objects.filter(
                deleted_at__isnull=True, is_active=True)
            .annotate(year=ExtractYear("purchase_date")).values("year")
            .annotate(total=Sum("total_amount"))}
        years = sorted({row["year"] for row in rows} | set(purchase_rows))
        by_year = {row["year"]: row for row in rows}
        result = []
        for year in years:
            row = by_year.get(year, {})
            revenue = row.get("revenue") or Decimal("0")
            purchases_total = purchase_rows.get(year, Decimal("0"))
            result.append({
                "year": year,
                "orders_count": row.get("orders_count", 0),
                "product_total": str(services.money(revenue)),
                "shipping_fee": str(services.money(row.get("shipping_fee"))),
                "revenue": str(services.money(revenue)),
                "purchases_total": str(services.money(purchases_total)),
                # Excel 'Tiền Lời' on Doanh Thu theo năm: cash-basis
                # revenue minus purchase spend in the same year.
                "profit": str(services.money(revenue - purchases_total)),
            })
        return ApiResponse.success(data={"rows": result})


class AdminInventoryValueReportView(APIView):
    serializer_class = SalesReportSerializer
    permission_classes = [IsStaff]

    def get(self, request):
        qs = (WarehouseInventory.objects.filter(warehouse__is_active=True)
              .exclude(product_variant__product__is_bundle=True)
              .select_related("warehouse", "product_variant",
                              "product_variant__product"))
        warehouse_id = request.query_params.get("warehouse_id")
        if warehouse_id:
            qs = qs.filter(warehouse_id=warehouse_id)
        rows, totals = [], {"quantity": Decimal("0"),
                            "cost_value": Decimal("0"),
                            "expected_revenue": Decimal("0"),
                            "expected_profit": Decimal("0")}
        for row in qs.order_by("warehouse_id", "product_variant__sku"):
            variant = row.product_variant
            qty = row.quantity or Decimal("0")
            cost = variant.cost_price or Decimal("0")
            sale = variant.sale_price or Decimal("0")
            cost_value = services.money(qty * cost)
            revenue = services.money(qty * sale)
            profit = services.money(revenue - cost_value)
            totals["quantity"] += qty
            totals["cost_value"] += cost_value
            totals["expected_revenue"] += revenue
            totals["expected_profit"] += profit
            rows.append({
                "warehouse_id": row.warehouse_id,
                "warehouse_code": row.warehouse.warehouse_code,
                "warehouse_name": row.warehouse.warehouse_name,
                "product_variant_id": variant.id,
                "sku": variant.sku,
                "product_name": variant.product.name,
                "quantity": str(qty),
                "cost_price": str(services.money(cost)),
                "sale_price": str(services.money(sale)),
                "cost_value": str(cost_value),
                "expected_revenue": str(revenue),
                "expected_profit": str(profit),
            })
        return ApiResponse.success(data={
            "totals": {k: str(services.money(v)) if k != "quantity"
                       else str(v) for k, v in totals.items()},
            "rows": rows,
        })


class AdminStaffMoneyReportView(APIView):
    serializer_class = SalesReportSerializer
    permission_classes = [IsStaff]

    def get(self, request):
        try:
            start_dt, end_dt = _date_range(request)
        except ValueError:
            return ApiResponse.error(
                message="from/to must be YYYY-MM-DD.",
                errors={"from": "Must be YYYY-MM-DD."},
                status_code=status.HTTP_400_BAD_REQUEST)

        def in_range(qs, field):
            if start_dt:
                qs = qs.filter(**{f"{field}__gte": start_dt})
            if end_dt:
                qs = qs.filter(**{f"{field}__lt": end_dt})
            return qs

        orders = in_range(_valid_orders(), "order_date")
        purchases = in_range(Purchase.objects.filter(
            deleted_at__isnull=True, is_active=True), "purchase_date")
        money_qs = in_range(MoneyBagTransaction.objects.filter(
            deleted_at__isnull=True, is_active=True), "transaction_date")

        staff_rows = []
        for staff in Staff.objects.filter(
                deleted_at__isnull=True).order_by("staff_code"):
            sale_orders = orders.filter(sale_staff=staff)
            delivered = orders.filter(
                delivery_staff=staff,
                order_status__code="COMPLETED")
            cash_orders = orders.filter(cash_collector_staff=staff)
            cash_held = cash_orders.filter(
                order_status__code="COMPLETED",
                cash_remitted_at__isnull=True).aggregate(
                total=Sum("product_total"))["total"]
            cash_remitted = cash_orders.filter(
                cash_remitted_at__isnull=False).aggregate(
                total=Sum("product_total"))["total"]
            staff_purchases = purchases.filter(purchase_staff=staff)
            # Gross profit estimate: sale revenue minus variant cost_price
            # (cost unknown/0 until purchase costs are maintained).
            revenue = sale_orders.aggregate(
                total=Sum("product_total"))["total"] or Decimal("0")
            cogs = Decimal("0")
            for item in OrderItem.objects.filter(
                    order__in=sale_orders, deleted_at__isnull=True) \
                    .select_related("product_variant"):
                cogs += (item.quantity or 0) * (
                    item.product_variant.cost_price or 0)
            fund_out = money_qs.filter(
                transaction_type="FUND_TRANSFER",
                from_staff=staff).aggregate(total=Sum("amount"))["total"]
            fund_in = money_qs.filter(
                transaction_type="FUND_TRANSFER",
                to_staff=staff).aggregate(total=Sum("amount"))["total"]
            staff_rows.append({
                "staff_id": staff.id,
                "staff_code": staff.staff_code,
                "full_name": staff.full_name,
                "orders_count": sale_orders.count(),
                "delivered_count": delivered.count(),
                "cash_held_orders_count": cash_orders.filter(
                    order_status__code="COMPLETED",
                    cash_remitted_at__isnull=True).count(),
                "cash_held": str(services.money(cash_held)),
                "cash_remitted": str(services.money(cash_remitted)),
                "purchases_count": staff_purchases.count(),
                "purchases_total": str(services.money(
                    staff_purchases.aggregate(
                        total=Sum("total_amount"))["total"])),
                "sales_revenue": str(services.money(revenue)),
                "estimated_cogs": str(services.money(cogs)),
                "estimated_gross_profit": str(services.money(revenue - cogs)),
                "fund_transfers_out": str(services.money(fund_out)),
                "fund_transfers_in": str(services.money(fund_in)),
            })
        return ApiResponse.success(data={
            "staff": staff_rows,
            "money_bag": money_bag_summary(money_qs),
        })


class AdminMoneyBagReportView(APIView):
    serializer_class = SalesReportSerializer
    permission_classes = [IsStaff]

    def get(self, request):
        try:
            start_dt, end_dt = _date_range(request)
        except ValueError:
            return ApiResponse.error(
                message="from/to must be YYYY-MM-DD.",
                errors={"from": "Must be YYYY-MM-DD."},
                status_code=status.HTTP_400_BAD_REQUEST)
        qs = MoneyBagTransaction.objects.filter(
            deleted_at__isnull=True, is_active=True)
        if start_dt:
            qs = qs.filter(transaction_date__gte=start_dt)
        if end_dt:
            qs = qs.filter(transaction_date__lt=end_dt)
        return ApiResponse.success(data=money_bag_summary(qs))


# ---------------------------------------------------------------------------
# Admin overview / dashboard summary
# ---------------------------------------------------------------------------
class AdminOverviewView(APIView):
    """Counts, revenue, low stock for the admin dashboard.

    Optional ?date_from=&date_to= adds a revenue/count block for that
    range; ?low_stock_limit= caps the low-stock list (default 20).
    """

    serializer_class = SalesReportSerializer
    permission_classes = [IsStaff]

    def get(self, request):
        tz = timezone.get_current_timezone()
        today = timezone.localdate()
        day_start = datetime.combine(today, time.min, tzinfo=tz)
        month_start = datetime.combine(today.replace(day=1), time.min,
                                       tzinfo=tz)
        year_start = datetime.combine(today.replace(month=1, day=1),
                                      time.min, tzinfo=tz)
        valid_orders = _valid_orders()
        all_orders = Order.objects.filter(deleted_at__isnull=True)

        def revenue_block(qs):
            totals = qs.aggregate(count=Count("id"),
                                  revenue=Sum("product_total"),
                                  order_total=Sum("order_total"),
                                  shipping_fee=Sum("shipping_fee"))
            return {
                "orders_count": totals["count"] or 0,
                "revenue": str(services.money(totals["revenue"])),
                "product_total": str(services.money(totals["revenue"])),
                "shipping_fee": str(services.money(
                    totals["shipping_fee"])),
                "order_total": str(services.money(
                    totals.get("order_total"))),
            }

        revenue = {
            "today": revenue_block(
                valid_orders.filter(order_date__gte=day_start)),
            "this_month": revenue_block(
                valid_orders.filter(order_date__gte=month_start)),
            "this_year": revenue_block(
                valid_orders.filter(order_date__gte=year_start)),
            "total": revenue_block(valid_orders),
        }
        if querying.param(request, "date_from", "from", "date_to", "to"):
            ranged = querying.apply_date_range(
                valid_orders, request, "order_date")
            revenue["range"] = revenue_block(ranged)
            revenue["range"]["date_from"] = querying.param(
                request, "date_from", "from")
            revenue["range"]["date_to"] = querying.param(
                request, "date_to", "to")

        orders_by_status = [{
            "status_code": row["order_status__code"],
            "status_name": row["order_status__name"],
            "count": row["count"],
            "order_total": str(services.money(row["total"])),
        } for row in all_orders.values(
            "order_status__code", "order_status__name")
            .annotate(count=Count("id"), total=Sum("order_total"))
            .order_by("order_status__code")]

        tracked = (WarehouseInventory.objects
                   .filter(warehouse__is_active=True,
                           warehouse__deleted_at__isnull=True)
                   .exclude(product_variant__product__is_bundle=True)
                   .filter(product_variant__is_track_inventory=True,
                           product_variant__deleted_at__isnull=True,
                           product_variant__product__deleted_at__isnull=True)
                   .select_related("warehouse", "warehouse__manager_staff",
                                   "product_variant",
                                   "product_variant__product"))
        # Low stock is judged on the variant total across warehouses
        # (same rule as the inventory matrix row flag), including
        # tracked variants that have no stock row anywhere yet.
        variant_totals = {}
        inventory_totals = {"quantity": Decimal("0"),
                            "cost_value": Decimal("0"),
                            "expected_revenue": Decimal("0")}
        per_warehouse = {}
        for row in tracked:
            variant = row.product_variant
            qty = row.quantity or Decimal("0")
            entry = variant_totals.setdefault(variant.id, {
                "variant": variant, "total": Decimal("0"),
                "warehouses": []})
            entry["total"] += qty
            entry["warehouses"].append({
                "warehouse_id": row.warehouse_id,
                "warehouse_code": row.warehouse.warehouse_code,
                "warehouse_name": row.warehouse.warehouse_name,
                "staff_id": row.warehouse.manager_staff_id,
                "staff_name": (row.warehouse.manager_staff.full_name
                               if row.warehouse.manager_staff_id else None),
                "quantity": str(qty)})
            inventory_totals["quantity"] += qty
            inventory_totals["cost_value"] += qty * (
                variant.cost_price or Decimal("0"))
            inventory_totals["expected_revenue"] += qty * (
                variant.sale_price or Decimal("0"))
            bucket = per_warehouse.setdefault(row.warehouse_id, {
                "warehouse_id": row.warehouse_id,
                "warehouse_code": row.warehouse.warehouse_code,
                "warehouse_name": row.warehouse.warehouse_name,
                "staff_id": row.warehouse.manager_staff_id,
                "staff_name": (row.warehouse.manager_staff.full_name
                               if row.warehouse.manager_staff_id
                               else None),
                "total_quantity": Decimal("0"), "sku_count": 0,
                "low_stock_count": 0})
            bucket["total_quantity"] += qty
            bucket["sku_count"] += 1
            if qty <= Decimal(variant.stock_alert or 0):
                bucket["low_stock_count"] += 1
        for variant in ProductVariant.objects.filter(
                deleted_at__isnull=True, is_track_inventory=True,
                product__deleted_at__isnull=True).exclude(
                product__is_bundle=True).select_related("product"):
            variant_totals.setdefault(variant.id, {
                "variant": variant, "total": Decimal("0"),
                "warehouses": []})
        low_entries = [entry for entry in variant_totals.values()
                       if entry["total"] <= Decimal(
                           entry["variant"].stock_alert or 0)]
        low_entries.sort(key=lambda e: (e["total"], e["variant"].sku))
        out_of_stock_count = sum(
            1 for entry in variant_totals.values() if entry["total"] <= 0)
        try:
            low_limit = int(request.query_params.get(
                "low_stock_limit", 20))
        except (TypeError, ValueError):
            low_limit = 20
        low_limit = max(1, min(low_limit, 100))
        _, _, preparing_totals = services.preparing_quantities()
        low_stock = [{
            "product_variant_id": entry["variant"].id,
            "sku": entry["variant"].sku,
            "product_id": entry["variant"].product_id,
            "product_name": entry["variant"].product.name,
            "quantity": str(entry["total"]),
            "total_quantity": str(entry["total"]),
            "preparing_quantity": str(preparing_totals.get(
                entry["variant"].id, Decimal("0"))),
            "stock_alert": entry["variant"].stock_alert,
            "warehouses": entry["warehouses"],
        } for entry in low_entries[:low_limit]]
        warehouses = []
        for bucket in sorted(per_warehouse.values(),
                             key=lambda b: b["warehouse_id"]):
            bucket = dict(bucket)
            bucket["total_quantity"] = str(bucket["total_quantity"])
            warehouses.append(bucket)

        recent_orders = OrderSerializer(
            order_queryset().order_by("-order_date", "-id")[:5],
            many=True).data

        return ApiResponse.success(data={
            "generated_at": timezone.now().isoformat(),
            "counts": {
                "orders_total": all_orders.count(),
                "orders_new": all_orders.filter(
                    order_status__code="NEW").count(),
                "orders_today": all_orders.filter(
                    order_date__gte=day_start).count(),
                "orders_this_month": all_orders.filter(
                    order_date__gte=month_start).count(),
                "products_total": Product.objects.filter(
                    deleted_at__isnull=True).count(),
                "products_active": Product.objects.filter(
                    deleted_at__isnull=True, is_active=True).count(),
                "bundles_total": Product.objects.filter(
                    deleted_at__isnull=True, is_bundle=True).count(),
                "bundles_active": Product.objects.filter(
                    deleted_at__isnull=True, is_bundle=True,
                    is_active=True).count(),
                "variants_total": ProductVariant.objects.filter(
                    deleted_at__isnull=True).count(),
                "customers_total": Customer.objects.filter(
                    deleted_at__isnull=True).count(),
                "purchases_total": Purchase.objects.filter(
                    deleted_at__isnull=True).count(),
                "transfers_total": Transfer.objects.filter(
                    deleted_at__isnull=True).count(),
                "warehouses_total": Warehouse.objects.filter(
                    deleted_at__isnull=True, is_active=True).count(),
                "staff_total": Staff.objects.filter(
                    deleted_at__isnull=True, is_active=True).count(),
                "orders_preparing": all_orders.filter(
                    order_status__code__in=services.PREPARING_STATUSES
                ).count(),
                "preparing_quantity": str(sum(
                    preparing_totals.values(), Decimal("0"))),
                "low_stock_count": len(low_entries),
"out_of_stock_count": out_of_stock_count,
            },
            "revenue": revenue,
            "orders_by_status": orders_by_status,
            "low_stock": low_stock,
            "inventory": {
                "total_quantity": str(inventory_totals["quantity"]),
                "total_cost_value": str(services.money(
                    inventory_totals["cost_value"])),
                "total_expected_revenue": str(services.money(
                    inventory_totals["expected_revenue"])),
                "warehouses": warehouses,
            },
            "money_bag": money_bag_summary(),
            "recent_orders": recent_orders,
        })
