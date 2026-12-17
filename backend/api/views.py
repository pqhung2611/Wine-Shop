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
from django.db.models import Count, F, Prefetch, Q, Sum
from django.db.models.functions import ExtractMonth, ExtractYear
from django.shortcuts import get_object_or_404
from django.utils import timezone
from django.views.decorators.csrf import ensure_csrf_cookie
from rest_framework import status
from rest_framework.permissions import AllowAny, IsAuthenticated
from rest_framework.throttling import ScopedRateThrottle
from drf_spectacular.utils import extend_schema
from rest_framework.views import APIView

from api import services
from api.serializers import (
    AdjustmentCreateSerializer,
    TransferSerializer,
    TransferCreateSerializer,
    RedeemPointsSerializer,
    PurchaseUpdateSerializer,
    MoneyBagTransactionSerializer,
    MoneyBagCreateSerializer,
    CustomerSerializer,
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
from apps.customer.models import Customer
from apps.inventory.models import AdjustmentReason, StockAdjustment, StockAdjustmentItem
from apps.orders.models import Order, OrderItem, OrderSource, OrderStatus
from apps.purchase.models import Purchase, PurchaseItem, PurchaseStatus, Supplier
from apps.staff.models import Staff
from apps.users.models import LoginHistory
from apps.audit.models import AuditLog
from apps.system.models import MoneyBagTransaction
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


def points_for_subtotal(subtotal):
    rate = getattr(settings, "LOYALTY_POINTS_VND_PER_POINT", 10000) or 10000
    return int(Decimal(subtotal or 0) // Decimal(rate))


def audit(request, module, entity, entity_id, action, new_data=None):
    if getattr(request.user, "pk", None):
        AuditLog.objects.create(
            module_code=module, entity_name=entity, entity_id=entity_id,
            action=action, changed_by=request.user,
            ip_address=services.client_ip(request),
            user_agent=(request.META.get("HTTP_USER_AGENT") or "")[:500] or None,
            new_data=new_data, changed_at=timezone.now())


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
        .select_related("unit", "status")
        .prefetch_related(Prefetch(
            "images",
            queryset=ProductImage.objects.filter(deleted_at__isnull=True)
            .select_related("image_type")
            .order_by("-is_thumbnail", "display_order", "id"),
        ))
        .order_by("sort_order", "id")
    )
    return (
        Product.objects.filter(
            deleted_at__isnull=True, is_active=True,
            status__code="ACTIVE",
            category__is_active=True, category__deleted_at__isnull=True,
            brand__is_active=True, brand__deleted_at__isnull=True,
        )
        .select_related("category", "brand", "origin_country", "status")
        .prefetch_related(Prefetch("variants", queryset=active_variants))
        .order_by("sort_order", "-is_featured", "name")
    )


class ProductListView(APIView):
    serializer_class = ProductSerializer
    permission_classes = [AllowAny]

    @extend_schema(operation_id="products_list", responses=ProductSerializer(many=True))
    def get(self, request):
        qs = public_products_queryset()
        category = request.query_params.get("category")
        brand = request.query_params.get("brand")
        search = request.query_params.get("search") or request.query_params.get("q")
        if category:
            qs = qs.filter(Q(category__slug=category) | Q(category__code=category)
                           | (Q(category_id=category) if category.isdigit() else Q()))
        if brand:
            qs = qs.filter(Q(brand__slug=brand) | Q(brand__code=brand)
                           | (Q(brand_id=brand) if brand.isdigit() else Q()))
        if search:
            qs = qs.filter(Q(name__icontains=search) | Q(code__icontains=search)
                           | Q(variants__sku__icontains=search)).distinct()
        if request.query_params.get("featured") in ("1", "true", "True"):
            qs = qs.filter(is_featured=True)
        return paginate(request, self, qs, ProductSerializer)


class ProductDetailView(APIView):
    serializer_class = ProductSerializer
    permission_classes = [AllowAny]

    def get(self, request, slug):
        product = get_object_or_404(
            public_products_queryset().filter(Q(slug=slug) | Q(code=slug)))
        return ApiResponse.success(data=ProductSerializer(product).data)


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
        variants = {
            v.id: v for v in ProductVariant.objects.filter(
                id__in=variant_ids, is_active=True, deleted_at__isnull=True,
                product__deleted_at__isnull=True, product__is_active=True,
                product__status__code="ACTIVE",
            ).filter(Q(status__isnull=True) | Q(status__code="ACTIVE"))
            .select_related("product")
        }
        missing = [vid for vid in variant_ids if vid not in variants]
        if missing:
            return ApiResponse.error(
                message="Some products are unavailable.",
                errors={"items": f"Unavailable product_variant_id(s): {missing}"},
                status_code=status.HTTP_400_BAD_REQUEST)

        with transaction.atomic():
            customer = Customer.objects.filter(
                phone=data["customer_phone"], deleted_at__isnull=True).first()
            if customer is None:
                customer = Customer.objects.create(
                    customer_code=services.next_code(
                        Customer, "customer_code", "CUS", width=7),
                    full_name=data["customer_name"],
                    phone=data["customer_phone"],
                    email=data.get("customer_email") or None,
                )
            elif data.get("customer_email") and not customer.email:
                customer.email = data["customer_email"]
                customer.save(update_fields=["email", "updated_at"])

            order_status = services.get_or_create_lookup(
                OrderStatus, "NEW", "Đơn mới")
            order_source = services.get_or_create_lookup(
                OrderSource, "WEBSITE", "Website")

            subtotal = Decimal("0")
            lines = []
            for item in data["items"]:
                variant = variants[item["resolved_variant_id"]]
                # Server-side price only; client-sent prices are ignored.
                unit_price = services.money(variant.sale_price or 0)
                quantity = Decimal(item["quantity"])
                line_subtotal = services.money(unit_price * quantity)
                subtotal += line_subtotal
                lines.append((variant, quantity, unit_price, line_subtotal,
                              points_for_subtotal(line_subtotal)))
            subtotal = services.money(subtotal)

            order = Order.objects.create(
                order_no=services.next_code(Order, "order_no", "SO"),
                customer=customer,
                order_status=order_status,
                order_source=order_source,
                customer_name=data["customer_name"],
                customer_phone=data["customer_phone"],
                shipping_receiver_name=data["shipping_receiver_name"],
                shipping_receiver_phone=data["shipping_receiver_phone"],
                shipping_address=data["shipping_address"],
                order_date=timezone.now(),
                product_subtotal=subtotal,
                discount_amount=Decimal("0"),
                product_total=subtotal,
                shipping_fee=Decimal("0"),
                order_total=subtotal,
                customer_note=data.get("customer_note") or None,
            )
            OrderItem.objects.bulk_create([
                OrderItem(
                    order=order, product_variant=variant,
                    sku_snapshot=variant.sku,
                    product_name_snapshot=variant.product.name,
                    quantity=quantity, unit_price=unit_price,
                    discount_amount=Decimal("0"), subtotal=line_subtotal,
                    points_earned=points,
                ) for variant, quantity, unit_price, line_subtotal, points in lines
            ])
            points_earned = sum(line[4] for line in lines)
            Customer.objects.filter(pk=customer.pk).update(
                total_orders=(customer.total_orders or 0) + 1,
                total_spent=services.money((customer.total_spent or 0) + subtotal),
                loyalty_points=F("loyalty_points") + points_earned,
                last_order_at=order.order_date,
            )
            customer.refresh_from_db()

        services.send_order_notification(order)
        order = Order.objects.select_related(
            "order_status", "order_source").prefetch_related("items").get(pk=order.pk)
        data = OrderSerializer(order).data
        data["customer_loyalty_points"] = customer.loyalty_points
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
class AdminOrderListView(APIView):
    serializer_class = OrderSerializer
    permission_classes = [IsStaff]

    @extend_schema(operation_id="admin_orders_list", responses=OrderSerializer(many=True))
    def get(self, request):
        qs = (Order.objects.filter(deleted_at__isnull=True)
              .select_related("order_status", "order_source", "customer")
              .prefetch_related("items"))
        status_code = request.query_params.get("status") or \
            request.query_params.get("status_code")
        search = request.query_params.get("search") or request.query_params.get("q")
        if status_code:
            qs = qs.filter(order_status__code=status_code)
        if search:
            qs = qs.filter(Q(order_no__icontains=search)
                           | Q(customer_phone__icontains=search)
                           | Q(customer_name__icontains=search))
        batch = request.query_params.get("batch_code") \
            or request.query_params.get("batch")
        if batch:
            qs = qs.filter(batch_code=batch)
        return paginate(request, self, qs, OrderSerializer)


class AdminOrderDetailView(APIView):
    serializer_class = OrderSerializer
    permission_classes = [IsStaff]

    def _order(self, pk):
        return get_object_or_404(
            Order.objects.select_related("order_status", "order_source")
            .prefetch_related("items"), pk=pk, deleted_at__isnull=True)

    def get(self, request, pk):
        return ApiResponse.success(data=OrderSerializer(self._order(pk)).data)

    def patch(self, request, pk):
        order = self._order(pk)
        old_status = order.order_status.code
        serializer = AdminOrderUpdateSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        data = serializer.validated_data

        def set_status(code):
            order.order_status = services.get_or_create_lookup(
                OrderStatus, code, code.replace("_", " ").title())

        if data.get("status_code"):
            order.order_status = get_object_or_404(
                OrderStatus, code=data["status_code"], deleted_at__isnull=True)
        if data.get("order_status_id"):
            order.order_status = get_object_or_404(
                OrderStatus, pk=data["order_status_id"], deleted_at__isnull=True)
        # Excel flags: CHỐT ĐƠN / ĐÃ GIAO map to statuses, ĐÃ CHUYỂN QUỸ
        # maps to cash_remitted_at (independent of status).
        chot_don = data.get("chot_don", data.get("is_confirmed"))
        if chot_don is True and order.order_status.code == "NEW":
            set_status("CONFIRMED")
        elif chot_don is False and order.order_status.code == "CONFIRMED":
            set_status("NEW")
        da_giao = data.get("da_giao", data.get("is_delivered"))
        if da_giao is True:
            set_status("DELIVERED")
            if not order.delivery_date:
                order.delivery_date = timezone.now()
        elif da_giao is False and order.order_status.code in (
                "DELIVERED", "COMPLETED"):
            set_status("SHIPPING")
        da_chuyen_quy = data.get("da_chuyen_quy",
                                 data.get("is_cash_remitted"))
        if da_chuyen_quy is True and order.cash_remitted_at is None:
            order.cash_remitted_at = timezone.now()
        elif da_chuyen_quy is False:
            order.cash_remitted_at = None
        if order.order_status.code in ("DELIVERED", "COMPLETED") \
                and not order.delivery_date:
            order.delivery_date = timezone.now()
        if "internal_note" in data or "note" in data:
            order.internal_note = data.get("internal_note", data.get("note")) or None
        if "delivery_date" in data:
            order.delivery_date = data["delivery_date"]
        if "batch_code" in data or "batch" in data:
            order.batch_code = (data.get("batch_code")
                                or data.get("batch") or None)
        if "shipping_fee" in data:
            order.shipping_fee = services.money(data["shipping_fee"])
            order.order_total = services.money(
                order.product_total + order.shipping_fee)
        staff_fields = {f: data[f] for f in
                        ("sale_staff_id", "delivery_staff_id",
                         "cash_collector_staff_id") if f in data}
        if "cash_holder_id" in data:  # người cầm tiền alias
            staff_fields["cash_collector_staff_id"] = data["cash_holder_id"]
        for field, staff_id in staff_fields.items():
            if staff_id is not None:
                get_object_or_404(Staff, pk=staff_id, deleted_at__isnull=True)
            setattr(order, field, staff_id)
        order.updated_by = request.user
        with transaction.atomic():
            order.save()
            # Loyalty points are credited at order creation; reverse on
            # cancel/return and re-credit if the order is reopened.
            points = sum(i.points_earned for i in order.items.all())
            was_dead = old_status in ("CANCELLED", "RETURNED")
            is_dead = order.order_status.code in ("CANCELLED", "RETURNED")
            if points and is_dead and not was_dead:
                Customer.objects.filter(pk=order.customer_id).update(
                    loyalty_points=F("loyalty_points") - points)
                audit(request, "CUSTOMER", "customers", order.customer_id,
                      "POINTS_REVERSED",
                      {"order_no": order.order_no, "points": points})
            elif points and was_dead and not is_dead:
                Customer.objects.filter(pk=order.customer_id).update(
                    loyalty_points=F("loyalty_points") + points)
                audit(request, "CUSTOMER", "customers", order.customer_id,
                      "POINTS_EARNED",
                      {"order_no": order.order_no, "points": points})
        return ApiResponse.success(data=OrderSerializer(self._order(pk)).data,
                                   message="Order updated.")


class AdminInventoryListView(APIView):
    serializer_class = InventoryRowSerializer
    permission_classes = [IsStaff]

    def get(self, request):
        qs = (WarehouseInventory.objects
              .select_related("warehouse", "product_variant",
                              "product_variant__product")
              .order_by("warehouse_id", "product_variant__sku"))
        warehouse_id = request.query_params.get("warehouse_id")
        variant_id = request.query_params.get("product_variant_id") or \
            request.query_params.get("variant_id")
        if warehouse_id:
            qs = qs.filter(warehouse_id=warehouse_id)
        if variant_id:
            qs = qs.filter(product_variant_id=variant_id)
        if request.query_params.get("low_stock") in ("1", "true", "True"):
            from django.db.models import F
            qs = qs.filter(quantity__lte=F("product_variant__stock_alert"))
        return paginate(request, self, qs, InventoryRowSerializer)


class AdminPurchaseListCreateView(APIView):
    serializer_class = PurchaseSerializer
    permission_classes = [IsStaff]

    def get(self, request):
        qs = (Purchase.objects.filter(deleted_at__isnull=True)
              .select_related("purchase_status").prefetch_related("items"))
        for param, field in (("batch_code", "batch_code"),
                             ("batch", "batch_code"),
                             ("supplier_id", "supplier_id"),
                             ("warehouse_id", "warehouse_id"),
                             ("purchase_staff_id", "purchase_staff_id")):
            value = request.query_params.get(param)
            if value:
                qs = qs.filter(**{field: value})
        return paginate(request, self, qs, PurchaseSerializer)

    def post(self, request):
        serializer = PurchaseCreateSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        data = serializer.validated_data
        supplier = get_object_or_404(
            Supplier, pk=data["supplier_id"], is_active=True,
            deleted_at__isnull=True)
        warehouse = get_object_or_404(
            Warehouse, pk=data["warehouse_id"], is_active=True,
            deleted_at__isnull=True)
        variant_ids = [i["resolved_variant_id"] for i in data["items"]]
        variants = {v.id: v for v in ProductVariant.objects.filter(
            id__in=variant_ids, deleted_at__isnull=True).select_related("product")}
        missing = [vid for vid in variant_ids if vid not in variants]
        if missing:
            return ApiResponse.error(
                message="Some products are unavailable.",
                errors={"items": f"Unknown product_variant_id(s): {missing}"},
                status_code=status.HTTP_400_BAD_REQUEST)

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
            now = timezone.now()
            importer_id = data.get("purchase_staff_id") or request.user.staff_id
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
                batch_code=(data.get("batch_code") or data.get("batch")
                            or None),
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
            for variant, quantity, _cost, _disc, _sub in lines:
                services.apply_inventory_change(
                    warehouse=warehouse, variant=variant, delta=quantity,
                    movement_code="IN", transaction_obj=txn, user=request.user)
            purchase.inventory_transaction = txn
            purchase.save(update_fields=["inventory_transaction", "updated_at"])

        purchase = Purchase.objects.select_related("purchase_status") \
            .prefetch_related("items").get(pk=purchase.pk)
        return ApiResponse.success(data=PurchaseSerializer(purchase).data,
                                   message="Purchase created; stock increased.",
                                   status_code=status.HTTP_201_CREATED)


class AdminPurchaseDetailView(APIView):
    serializer_class = PurchaseSerializer
    permission_classes = [IsStaff]

    def _purchase(self, pk):
        return get_object_or_404(
            Purchase.objects.select_related("purchase_status")
            .prefetch_related("items"), pk=pk, deleted_at__isnull=True)

    def get(self, request, pk):
        return ApiResponse.success(
            data=PurchaseSerializer(self._purchase(pk)).data)

    def patch(self, request, pk):
        purchase = self._purchase(pk)
        serializer = PurchaseUpdateSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        data = serializer.validated_data
        if data.get("status_code"):
            purchase.purchase_status = get_object_or_404(
                PurchaseStatus, code=data["status_code"],
                deleted_at__isnull=True)
        if "batch_code" in data or "batch" in data:
            purchase.batch_code = (data.get("batch_code")
                                   or data.get("batch") or None)
        if "note" in data:
            purchase.note = data["note"] or None
        if "purchase_staff_id" in data:
            if data["purchase_staff_id"] is not None:
                get_object_or_404(Staff, pk=data["purchase_staff_id"],
                                  deleted_at__isnull=True)
            purchase.purchase_staff_id = data["purchase_staff_id"]
        cash_returned = data.get("is_cash_returned",
                                 data.get("da_chuyen_lai"))
        if cash_returned is True and purchase.cash_returned_at is None:
            purchase.cash_returned_at = timezone.now()
        elif cash_returned is False:
            purchase.cash_returned_at = None
        purchase.updated_by = request.user
        purchase.save()
        return ApiResponse.success(
            data=PurchaseSerializer(self._purchase(pk)).data,
            message="Purchase updated.")


class AdminAdjustmentListCreateView(APIView):
    serializer_class = StockAdjustmentSerializer
    permission_classes = [IsStaff]

    def get(self, request):
        qs = (StockAdjustment.objects.filter(deleted_at__isnull=True)
              .select_related("adjustment_reason").prefetch_related("items"))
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
            for item in data["items"]:
                variant = variants[item["resolved_variant_id"]]
                actual = Decimal(item["actual_quantity"])
                row = WarehouseInventory.objects.filter(
                    warehouse=warehouse, product_variant=variant).first()
                system_qty = row.quantity if row else Decimal("0")
                delta = actual - system_qty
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

    def get(self, request):
        qs = (Transfer.objects.filter(deleted_at__isnull=True)
              .select_related("transfer_status", "transfer_reason")
              .prefetch_related("items"))
        for param in ("source_warehouse_id", "destination_warehouse_id"):
            value = request.query_params.get(param)
            if value:
                qs = qs.filter(**{param: value})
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
            .select_related("product")}
        missing = [vid for vid in variant_ids if vid not in variants]
        if missing:
            return ApiResponse.error(
                message="Some products are unavailable.",
                errors={"items": f"Unknown product_variant_id(s): {missing}"},
                status_code=status.HTTP_400_BAD_REQUEST)

        with transaction.atomic():
            # Validate source stock under row locks before moving anything.
            needed = {}
            for item in data["items"]:
                vid = item["resolved_variant_id"]
                needed[vid] = needed.get(vid, Decimal("0")) \
                    + Decimal(item["quantity"])
            rows = {row.product_variant_id: row for row in
                    WarehouseInventory.objects.select_for_update().filter(
                        warehouse=source,
                        product_variant_id__in=variant_ids)}
            insufficient = [
                variants[vid].sku for vid, qty in needed.items()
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
            for item in data["items"]:
                variant = variants[item["resolved_variant_id"]]
                quantity = Decimal(item["quantity"])
                services.apply_inventory_change(
                    warehouse=source, variant=variant, delta=-quantity,
                    movement_code="OUT", transaction_obj=txn,
                    user=request.user)
                services.apply_inventory_change(
                    warehouse=destination, variant=variant, delta=quantity,
                    movement_code="IN", transaction_obj=txn,
                    user=request.user)
            transfer.inventory_transaction = txn
            transfer.save(update_fields=["inventory_transaction",
                                         "updated_at"])

        transfer = Transfer.objects.select_related(
            "transfer_status", "transfer_reason") \
            .prefetch_related("items").get(pk=transfer.pk)
        return ApiResponse.success(
            data=TransferSerializer(transfer).data,
            message="Transfer completed; stock moved.",
            status_code=status.HTTP_201_CREATED)


class AdminTransferDetailView(APIView):
    serializer_class = TransferSerializer
    permission_classes = [IsStaff]

    def get(self, request, pk):
        transfer = get_object_or_404(
            Transfer.objects.select_related("transfer_status",
                                            "transfer_reason")
            .prefetch_related("items"), pk=pk, deleted_at__isnull=True)
        return ApiResponse.success(data=TransferSerializer(transfer).data)


# ---------------------------------------------------------------------------
# Customers + loyalty points
# ---------------------------------------------------------------------------
class AdminCustomerListView(APIView):
    serializer_class = CustomerSerializer
    permission_classes = [IsStaff]

    def get(self, request):
        qs = Customer.objects.filter(deleted_at__isnull=True)
        search = request.query_params.get("search") \
            or request.query_params.get("phone") \
            or request.query_params.get("q")
        if search:
            qs = qs.filter(Q(phone__icontains=search)
                           | Q(full_name__icontains=search)
                           | Q(customer_code__icontains=search))
        return paginate(request, self, qs, CustomerSerializer)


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
                ProductVariant.objects.select_related("product"),
                pk=variant_id, deleted_at__isnull=True)
        with transaction.atomic():
            customer = get_object_or_404(
                Customer.objects.select_for_update(), pk=pk,
                deleted_at__isnull=True)
            if customer.loyalty_points < data["points"]:
                return ApiResponse.error(
                    message="Insufficient loyalty points.",
                    errors={"points": f"Balance is {customer.loyalty_points}."},
                    status_code=status.HTTP_400_BAD_REQUEST)
            Customer.objects.filter(pk=customer.pk).update(
                loyalty_points=F("loyalty_points") - data["points"])
            customer.refresh_from_db()
            order = None
            if variant is not None:
                quantity = Decimal(data["quantity"])
                unit_price = services.money(variant.sale_price or 0)
                gross = services.money(unit_price * quantity)
                order = Order.objects.create(
                    order_no=services.next_code(Order, "order_no", "SO"),
                    customer=customer,
                    order_status=services.get_or_create_lookup(
                        OrderStatus, "CONFIRMED", "Đã xác nhận"),
                    order_source=services.get_or_create_lookup(
                        OrderSource, "ADMIN", "Admin tạo"),
                    customer_name=customer.full_name,
                    customer_phone=customer.phone,
                    shipping_receiver_name=customer.full_name,
                    shipping_receiver_phone=customer.phone,
                    shipping_address="Đổi điểm tích lũy",
                    order_date=timezone.now(),
                    sale_staff_id=request.user.staff_id,
                    product_subtotal=gross, discount_amount=gross,
                    product_total=Decimal("0"), shipping_fee=Decimal("0"),
                    order_total=Decimal("0"),
                    internal_note=(
                        f"Đổi {data['points']} điểm tích lũy"
                        + (f". {data['note']}" if data.get("note") else "")),
                    created_by=request.user, updated_by=request.user,
                )
                OrderItem.objects.create(
                    order=order, product_variant=variant,
                    sku_snapshot=variant.sku,
                    product_name_snapshot=variant.product.name,
                    quantity=quantity, unit_price=unit_price,
                    discount_amount=gross, subtotal=Decimal("0"),
                    points_earned=0,
                    note=f"Đổi {data['points']} điểm",
                    created_by=request.user, updated_by=request.user)
            audit(request, "CUSTOMER", "customers", customer.id,
                  "POINTS_REDEEMED",
                  {"points": data["points"],
                   "order_no": order.order_no if order else None,
                   "sku": variant.sku if variant else None})
        result = CustomerSerializer(customer).data
        result["points_redeemed"] = data["points"]
        result["order"] = (OrderSerializer(
            Order.objects.select_related("order_status", "order_source")
            .prefetch_related("items").get(pk=order.pk)).data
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
            qs = qs.filter(transaction_type=txn_type)
        return paginate(request, self, qs, MoneyBagTransactionSerializer)

    def post(self, request):
        serializer = MoneyBagCreateSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        data = serializer.validated_data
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
                      product_total=Sum("product_total"),
                      shipping_fee=Sum("shipping_fee"),
                      revenue=Sum("order_total"))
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
                "product_total": str(services.money(row.get("product_total"))),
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
                order_status__code__in=["DELIVERED", "COMPLETED"])
            cash_orders = orders.filter(cash_collector_staff=staff)
            cash_held = cash_orders.filter(
                order_status__code__in=["DELIVERED", "COMPLETED"],
                cash_remitted_at__isnull=True).aggregate(
                total=Sum("order_total"))["total"]
            cash_remitted = cash_orders.filter(
                cash_remitted_at__isnull=False).aggregate(
                total=Sum("order_total"))["total"]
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
                    order_status__code__in=["DELIVERED", "COMPLETED"],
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
