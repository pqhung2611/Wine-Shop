"""Admin operations endpoints: inventory matrix/history, order batches,
batch settlement (Tính tiền mỗi đợt).

Inventory matrix rows are variants (tracked, non-bundle) with one cell
per active warehouse, total quantity, 'Chuẩn bị giao'
(preparing_quantity from CONFIRMED/PREPARING/SHIPPING orders, bundle
components expanded, allocated to the delivery staff member's
warehouse; unassigned when the order has no delivery warehouse) and
low-stock flags against variant.stock_alert (row flag uses the total
across warehouses, cell flag uses that warehouse's quantity). No cost
or sale price is exposed.

Batch settlement follows the Excel 'Tính tiền mỗi đợt' sheet with web
rules: only COMPLETED orders count toward revenue / money held /
delivered counts; revenue and money held use product_total only —
shipping_fee (khách tự trả) is reported separately and never counts
as revenue; purchases always use the same batch_code as sales; profit share = max(revenue - purchase_cost, 0) / number of
warehouse-holding partners (active staff linked to an active warehouse;
the login-only admin staff record must not dilute the Excel chia-3);
settlement_due per staff = money_held - purchase_amount
- profit_share - fund_transferred (MoneyBag FUND_TRANSFER rows tagged
with the batch).
"""

from decimal import Decimal

from django.db.models import Count, Prefetch, Q, Sum
from rest_framework import serializers, status
from rest_framework.views import APIView

from api import batches, querying, services
from api.serializers import BatchOptionSerializer, InventoryHistorySerializer
from api.views import apply_category_filter
from apps.catalog.models import ProductVariant
from apps.inventory.models import InventoryTransactionItem
from apps.orders.models import Order
from apps.purchase.models import Purchase
from apps.staff.models import Staff
from apps.system.models import AdjustmentSlip, MoneyBagTransaction
from apps.warehouse.models import Warehouse, WarehouseInventory
from shared.pagination.pagination import StandardPagination
from shared.permissions.permissions import IsStaff
from shared.responses.responses import ApiResponse


def paginate_rows(request, view, rows, extra=None):
    """StandardPagination over an in-memory list of dicts."""
    paginator = StandardPagination()
    page = paginator.paginate_queryset(rows, request, view=view)
    if page is None:
        return ApiResponse.success(data=rows, results=rows,
                                   count=len(rows), **(extra or {}))
    response = paginator.get_paginated_response(page)
    if extra:
        response.data.update(extra)
    return response


def warehouse_meta(warehouse):
    return {
        "warehouse_id": warehouse.id,
        "warehouse_code": warehouse.warehouse_code,
        "warehouse_name": warehouse.warehouse_name,
        "staff_id": warehouse.manager_staff_id,
        "staff_name": (warehouse.manager_staff.full_name
                       if warehouse.manager_staff_id else None),
    }


MATRIX_SORTS = {
    "product_name", "sku", "total_quantity", "quantity",
    "preparing_quantity", "stock_alert", "volume_ml", "category_name",
    "id", "product_variant_id",
}


class AdminInventoryMatrixView(APIView):
    permission_classes = [IsStaff]

    def get(self, request):
        warehouses = services.ordered_warehouses()
        columns = warehouses
        warehouse_id = querying.int_param(request, "warehouse_id",
                                          "warehouse")
        if warehouse_id is not None:
            columns = [w for w in warehouses if w.id == warehouse_id]
            if not columns:
                raise serializers.ValidationError(
                    {"warehouse_id": "Warehouse not found or inactive."})
        staff_id = querying.int_param(request, "staff_id", "person_id")
        if staff_id is not None:
            staff_warehouse = services.staff_warehouse_map().get(staff_id)
            columns = [w for w in columns
                       if w.manager_staff_id == staff_id
                       or (staff_warehouse and w.id == staff_warehouse.id)]

        qs = (ProductVariant.objects.filter(
            deleted_at__isnull=True, is_track_inventory=True,
            product__deleted_at__isnull=True)
            .exclude(product__is_bundle=True)
            .select_related("product", "product__category")
            .prefetch_related(Prefetch(
                "inventory_rows",
                queryset=WarehouseInventory.objects.filter(
                    warehouse__is_active=True,
                    warehouse__deleted_at__isnull=True))))
        search = querying.search_term(request)
        if search:
            qs = qs.filter(
                Q(sku__icontains=search)
                | Q(product__name__icontains=search)
                | Q(product__code__icontains=search)
                | Q(product__slug__icontains=search)
                | Q(product__category__name__icontains=search))
        qs = apply_category_filter(qs, request,
                                   field="product__category_id")
        qs = querying.apply_product(
            qs, request, product_id_field="product_id",
            variant_id_field="id", sku_field="sku",
            name_fields=["product__name"])
        is_active = querying.bool_param(request, "is_active")
        if is_active is not None:
            qs = qs.filter(is_active=is_active)
        status_code = querying.param(request, "status", "status_code")
        if status_code:
            qs = qs.filter(status__code=status_code.upper())

        per_warehouse, unassigned, preparing_totals = \
            services.preparing_quantities()
        low_stock_only = querying.bool_param(request, "low_stock")
        in_stock = querying.bool_param(request, "in_stock")

        rows = []
        for variant in qs:
            stock = {row.warehouse_id: row.quantity or Decimal("0")
                     for row in variant.inventory_rows.all()}
            total = sum(stock.values(), Decimal("0"))
            alert = variant.stock_alert or 0
            is_low = total <= Decimal(alert)
            if low_stock_only and not is_low:
                continue
            if in_stock is not None and (total > 0) is not in_stock:
                continue
            preparing_total = preparing_totals.get(
                variant.id, Decimal("0"))
            rows.append({
                "product_variant_id": variant.id,
                "product_id": variant.product_id,
                "product_name": variant.product.name,
                "sku": variant.sku,
                "volume_ml": variant.volume_ml,
                "category_id": variant.product.category_id,
                "category_name": (variant.product.category.name
                                  if variant.product.category_id else None),
                "stock_alert": alert,
                "total_quantity": str(total),
                "preparing_quantity": str(preparing_total),
                "unassigned_preparing_quantity": str(
                    unassigned.get(variant.id, Decimal("0"))),
                "is_low_stock": is_low,
                "is_active": variant.is_active,
                "warehouses": [{
                    **warehouse_meta(warehouse),
                    "quantity": str(stock.get(warehouse.id,
                                              Decimal("0"))),
                    "preparing_quantity": str(per_warehouse.get(
                        (variant.id, warehouse.id), Decimal("0"))),
                    "is_low_stock": stock.get(
                        warehouse.id, Decimal("0")) <= Decimal(alert),
                } for warehouse in columns],
                "_sort": {
                    "product_name": variant.product.name.lower(),
                    "sku": variant.sku.lower(),
                    "total_quantity": total,
                    "quantity": total,
                    "preparing_quantity": preparing_total,
                    "stock_alert": alert,
                    "volume_ml": variant.volume_ml or 0,
                    "category_name": (
                        variant.product.category.name.lower()
                        if variant.product.category_id else ""),
                    "id": variant.id,
                    "product_variant_id": variant.id,
                },
                "_default": (variant.product.sort_order or 0,
                             variant.product.name.lower(),
                             variant.sort_order or 0, variant.id),
            })

        raw_sort = querying.param(request, "sort", "ordering", "order_by")
        if raw_sort:
            for token in reversed([t.strip() for t in raw_sort.split(",")
                                   if t.strip()]):
                descending = token.startswith("-")
                name = token[1:] if descending else token
                if name not in MATRIX_SORTS:
                    raise serializers.ValidationError(
                        {"sort": f"Unsupported sort field: {name}. "
                                 f"Allowed: {', '.join(sorted(MATRIX_SORTS))}."})
                rows.sort(key=lambda r, n=name: r["_sort"][n],
                          reverse=descending)
        else:
            rows.sort(key=lambda r: r["_default"])
        for row in rows:
            row.pop("_sort")
            row.pop("_default")
        return paginate_rows(
            request, self, rows,
            extra={"warehouses": [warehouse_meta(w) for w in columns]})


HISTORY_SORTS = {
    "transaction_date": "inventory_transaction__transaction_date",
    "created_at": "created_at",
    "quantity": "quantity",
    "sku": "product_variant__sku",
    "product_name": "product_variant__product__name",
    "id": "id",
}


class AdminInventoryHistoryView(APIView):
    serializer_class = InventoryHistorySerializer
    permission_classes = [IsStaff]

    def get(self, request):
        qs = (InventoryTransactionItem.objects
              .select_related(
                  "inventory_transaction",
                  "inventory_transaction__inventory_transaction_type",
                  "inventory_movement", "warehouse", "warehouse__manager_staff",
                  "product_variant", "product_variant__product"))
        warehouse_id = querying.int_param(request, "warehouse_id",
                                          "warehouse")
        if warehouse_id is not None:
            qs = qs.filter(warehouse_id=warehouse_id)
        staff_id = querying.int_param(request, "staff_id", "staff")
        if staff_id is not None:
            qs = qs.filter(warehouse__manager_staff_id=staff_id)
        variant_id = querying.int_param(
            request, "product_variant_id", "variant_id", "variant")
        if variant_id is not None:
            qs = qs.filter(product_variant_id=variant_id)
        product_id = querying.int_param(request, "product_id", "product")
        if product_id is not None:
            qs = qs.filter(product_variant__product_id=product_id)
        type_code = querying.param(request, "type_code", "type",
                                   "transaction_type")
        if type_code:
            qs = qs.filter(
                inventory_transaction__inventory_transaction_type__code=
                type_code.upper())
        movement = querying.param(request, "movement_code", "movement")
        if movement:
            qs = qs.filter(inventory_movement__code=movement.upper())
        reference_type = querying.param(request, "reference_type")
        if reference_type:
            qs = qs.filter(
                inventory_transaction__reference_type=
                reference_type.upper())
        reference_id = querying.int_param(request, "reference_id")
        if reference_id is not None:
            qs = qs.filter(
                inventory_transaction__reference_id=reference_id)
        search = querying.search_term(request)
        if search:
            qs = qs.filter(
                Q(product_variant__sku__icontains=search)
                | Q(product_variant__product__name__icontains=search)
                | Q(inventory_transaction__transaction_no__icontains=search)
                | Q(note__icontains=search)
                | Q(warehouse__warehouse_name__icontains=search))
        qs = querying.apply_date_range(
            qs, request, "inventory_transaction__transaction_date")
        qs = querying.apply_sort(
            qs, request, HISTORY_SORTS,
            default=["-inventory_transaction__transaction_date", "-id"])
        paginator = StandardPagination()
        page = paginator.paginate_queryset(qs, request, view=self)
        if page is not None:
            return paginator.get_paginated_response(
                InventoryHistorySerializer(page, many=True).data)
        return ApiResponse.success(
            data=InventoryHistorySerializer(qs, many=True).data)


def batch_options():
    """Distinct batch codes (orders, plus purchase/money-bag-only
    batches) with order counts, newest-looking first."""
    rows = {}
    order_rows = (Order.objects.filter(
        deleted_at__isnull=True, batch_code__isnull=False)
        .exclude(batch_code="")
        .exclude(order_status__code__in=["CANCELLED", "RETURNED"])
        .values("batch_code")
        .annotate(
            orders_count=Count("id"),
            completed_orders_count=Count(
                "id", filter=Q(order_status__code__in=[
                    "COMPLETED", "DELIVERED"]))))
    for row in order_rows:
        rows[row["batch_code"]] = {
            "batch_code": row["batch_code"],
            "orders_count": row["orders_count"],
            "completed_orders_count": row["completed_orders_count"],
        }
    from apps.system.models import SalesBatch
    for b in SalesBatch.objects.filter(deleted_at__isnull=True):
        rows.setdefault(b.code, {"batch_code": b.code, "orders_count": 0,
                                 "completed_orders_count": 0})
        rows[b.code]["status"] = b.status
    for model in (Purchase, MoneyBagTransaction):
        codes = (model.objects.filter(
            deleted_at__isnull=True, batch_code__isnull=False)
            .exclude(batch_code="")
            .values_list("batch_code", flat=True).distinct())
        for code in codes:
            rows.setdefault(code, {"batch_code": code, "orders_count": 0,
                                   "completed_orders_count": 0})

    def sort_key(row):
        code = str(row["batch_code"])
        # Numeric batches (Excel đợt) sort numerically, newest first;
        # text batches after them, reverse alphabetical.
        return (0, -int(code), "") if code.isdigit() else (1, 0, code)

    numeric = [r for r in rows.values()
               if str(r["batch_code"]).isdigit()]
    text = [r for r in rows.values()
            if not str(r["batch_code"]).isdigit()]
    numeric.sort(key=sort_key)
    text.sort(key=lambda r: str(r["batch_code"]), reverse=True)
    return numeric + text


def current_batch_code():
    return batches.current_batch_code()


class AdminOrderBatchesView(APIView):
    serializer_class = BatchOptionSerializer
    permission_classes = [IsStaff]

    def get(self, request):
        return paginate_rows(request, self, batch_options(),
                             extra={"current_batch_code":
                                    current_batch_code()})


class AdminBatchSettlementView(APIView):
    permission_classes = [IsStaff]

    def get(self, request):
        batch_code = querying.param(request, "batch_code", "batch")
        # Đợt nhập hàng luôn bằng Đợt bán hàng hiện tại.
        purchase_batch_code = batch_code
        batches = batch_options()
        # Partners are the staff who hold a warehouse (Excel: 3 người).
        # A login-only admin Staff record has no warehouse and must not
        # dilute the profit split; fall back to all active staff only
        # when no warehouse linkage exists yet.
        staff = list(Staff.objects.filter(
            deleted_at__isnull=True, is_active=True)
            .filter(Q(default_warehouse__is_active=True,
                      default_warehouse__deleted_at__isnull=True)
                    | Q(managed_warehouses__is_active=True,
                        managed_warehouses__deleted_at__isnull=True))
            .distinct().order_by("staff_code", "id"))
        if not staff:
            staff = list(Staff.objects.filter(
                deleted_at__isnull=True, is_active=True)
                .order_by("staff_code", "id"))

        orders = Order.objects.none()
        purchases = Purchase.objects.none()
        transfers = MoneyBagTransaction.objects.none()
        if batch_code:
            orders = Order.objects.filter(
                deleted_at__isnull=True, is_active=True,
                batch_code=batch_code,
                order_status__code__in=["COMPLETED", "DELIVERED"])
            purchases = Purchase.objects.filter(
                deleted_at__isnull=True, is_active=True,
                batch_code=purchase_batch_code,
                restock_lot__isnull=True).exclude(
                purchase_status__code="CANCELLED")
            transfers = MoneyBagTransaction.objects.filter(
                deleted_at__isnull=True, is_active=True,
                transaction_type="FUND_TRANSFER", batch_code=batch_code)

        revenue = orders.aggregate(total=Sum("product_total"))["total"] \
            or Decimal("0")
        purchase_cost = purchases.aggregate(
            total=Sum("total_amount"))["total"] or Decimal("0")
        profit = revenue - purchase_cost
        staff_count = len(staff)
        profit_share = (max(profit, Decimal("0")) / staff_count
                        if staff_count else Decimal("0"))

        def per_staff(qs, staff_field, amount_field=None):
            """{staff_id: (count, amount)} for one relation."""
            result = {}
            annotated = qs.values(staff_field).annotate(
                count=Count("id"),
                amount=Sum(amount_field) if amount_field else Count("id"))
            for row in annotated:
                result[row[staff_field]] = (
                    row["count"], row["amount"] or Decimal("0"))
            return result

        cash = per_staff(orders, "cash_collector_staff_id", "product_total")
        delivered = per_staff(orders, "delivery_staff_id")
        bought = per_staff(purchases, "purchase_staff_id", "total_amount")
        transferred = per_staff(transfers, "from_staff_id", "amount")
        adjusted = per_staff(
            AdjustmentSlip.objects.filter(
                deleted_at__isnull=True, is_active=True,
                batch_code=batch_code) if batch_code
            else AdjustmentSlip.objects.none(), "staff_id", "amount")

        staff_rows = []
        for member in staff:
            cash_count, money_held = cash.get(member.id, (0, Decimal("0")))
            delivered_count, _ = delivered.get(member.id, (0, Decimal("0")))
            _, purchase_amount = bought.get(member.id, (0, Decimal("0")))
            _, fund_transferred = transferred.get(
                member.id, (0, Decimal("0")))
            _, adjustment_amount = adjusted.get(
                member.id, (0, Decimal("0")))
            settlement_due = (money_held - purchase_amount - profit_share
                              - fund_transferred - adjustment_amount)
            staff_rows.append({
                "staff_id": member.id,
                "staff_code": member.staff_code,
                "staff_name": member.full_name,
                "money_held": str(services.money(money_held)),
                "cash_orders_count": cash_count,
                "delivered_orders_count": delivered_count,
                "purchase_amount": str(services.money(purchase_amount)),
                "fund_transferred": str(services.money(fund_transferred)),
                "adjustment_amount": str(services.money(adjustment_amount)),
                "profit_share": str(services.money(profit_share)),
                "settlement_due": str(services.money(settlement_due)),
            })

        return ApiResponse.success(data={
            "batch_code": batch_code,
            "purchase_batch_code": purchase_batch_code,
            "totals": {
                "revenue": str(services.money(revenue)),
                "product_total": str(services.money(revenue)),
                "shipping_total": str(services.money(
                    orders.aggregate(total=Sum("shipping_fee"))["total"])),
                "order_total": str(services.money(
                    orders.aggregate(total=Sum("order_total"))["total"])),
                "purchase_cost": str(services.money(purchase_cost)),
                "profit": str(services.money(profit)),
                # Per-staff share (same value as each staff row).
                "profit_share": str(services.money(profit_share)),
                "orders_count": orders.count(),
                "delivered_orders_count": orders.count(),
                "staff_count": staff_count,
            },
            "staff": staff_rows,
            "batches": batches,
        })


SHOP_INFO = {
    "name": "HoLe The Spirits",
    "slogan": "Hold The Spirit, Own The Night",
    "phones": ["0945.814.050", "0962.894.967", "0343.497.924"],
    "stores": [
        "Đường G, Khu phố Bình An, Phường Trấn Biên, Đồng Nai",
        "Khu phố 3, Phường Tam Hiệp, Đồng Nai",
        "Khu phố 5, Phường Tam Hiệp, Đồng Nai",
    ],
}


class AdminOrderInvoiceView(APIView):
    """Invoice data for one order (frontend prints / saves PDF)."""
    permission_classes = [IsStaff]

    def get(self, request, pk):
        order = (Order.objects.filter(pk=pk, deleted_at__isnull=True)
                 .select_related("order_status", "order_source",
                                 "sale_staff", "delivery_staff",
                                 "cash_collector_staff")
                 .prefetch_related("items").first())
        if order is None:
            return ApiResponse.error(
                message="Đơn hàng không tồn tại.",
                errors={"id": "Order not found."},
                status_code=status.HTTP_404_NOT_FOUND)
        items = [{
            "product_name": item.product_name_snapshot,
            "sku": item.sku_snapshot,
            "quantity": str(item.quantity),
            "unit_price": str(services.money(item.unit_price)),
            "discount_amount": str(services.money(item.discount_amount)),
            "subtotal": str(services.money(item.subtotal)),
            "note": item.note,
        } for item in order.items.all() if item.deleted_at is None]
        return ApiResponse.success(data={
            "shop": SHOP_INFO,
            "invoice_no": order.order_no,
            "order_no": order.order_no,
            "order_date": order.order_date,
            "batch_code": order.batch_code,
            "status_code": order.order_status.code,
            "customer": {
                "name": order.customer_name,
                "phone": order.customer_phone,
                "receiver_name": order.shipping_receiver_name,
                "receiver_phone": order.shipping_receiver_phone,
                "address": order.shipping_address,
                "note": order.customer_note,
            },
            "sale_staff_name": (order.sale_staff.full_name
                                if order.sale_staff_id else None),
            "delivery_staff_name": (order.delivery_staff.full_name
                                    if order.delivery_staff_id else None),
            "items": items,
            "product_subtotal": str(services.money(order.product_subtotal)),
            "discount_amount": str(services.money(order.discount_amount)),
            "product_total": str(services.money(order.product_total)),
            "shipping_fee": str(services.money(order.shipping_fee)),
            "order_total": str(services.money(order.order_total)),
        })
