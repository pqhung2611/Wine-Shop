"""Order workflow rework: deduct stock only on COMPLETED.

Adds completed_at / stock_deducted_at / stock_deducted_warehouse and
backfills from the existing ledger so legacy orders are neither
double-deducted nor double-restocked:

- Statuses become exactly NEW/CONFIRMED/PREPARING/SHIPPING/COMPLETED/
  CANCELLED (Mới/Đã xác nhận/Chuẩn bị giao/Đang giao/Hoàn thành/Đã
  hủy). Legacy DELIVERED orders map to COMPLETED and RETURNED to
  CANCELLED (their stock was already deducted at creation under the
  old workflow); the legacy lookup rows are deactivated, not deleted.
- Sources WEBSITE/STORE are canonical; IN_STORE/OFFLINE/ADMIN orders
  are remapped to STORE and other legacy sources deactivated.
- An order whose ORDER ledger still nets stock OUT (deducted, not yet
  restocked) gets stock_deducted_at set (earliest ledger date) and
  stock_deducted_warehouse when the net sits in a single warehouse.
  Completing such an order later therefore does not deduct again,
  while cancelling it restocks the exact ledger quantities.
- COMPLETED orders get completed_at from delivery_date/updated_at.
"""

from django.db import migrations, models
import django.db.models.deletion

STATUSES = [
    ("NEW", "Mới"),
    ("CONFIRMED", "Đã xác nhận"),
    ("PREPARING", "Chuẩn bị giao"),
    ("SHIPPING", "Đang giao"),
    ("COMPLETED", "Hoàn thành"),
    ("CANCELLED", "Đã hủy"),
]
SOURCES = [("WEBSITE", "Website"), ("STORE", "Tại cửa hàng")]


def backfill(apps, schema_editor):
    OrderStatus = apps.get_model("orders", "OrderStatus")
    OrderSource = apps.get_model("orders", "OrderSource")
    Order = apps.get_model("orders", "Order")
    InventoryTransactionItem = apps.get_model(
        "inventory", "InventoryTransactionItem")

    statuses = {}
    for index, (code, name) in enumerate(STATUSES):
        obj, _ = OrderStatus.objects.update_or_create(
            code=code,
            defaults={"name": name, "sort_order": index,
                      "is_active": True, "deleted_at": None,
                      "deleted_by": None})
        statuses[code] = obj
    OrderStatus.objects.filter(code__in=["DELIVERED", "RETURNED"]).update(
        is_active=False)
    delivered = OrderStatus.objects.filter(code="DELIVERED").first()
    if delivered is not None:
        Order.objects.filter(order_status=delivered).update(
            order_status=statuses["COMPLETED"])
    returned = OrderStatus.objects.filter(code="RETURNED").first()
    if returned is not None:
        Order.objects.filter(order_status=returned).update(
            order_status=statuses["CANCELLED"])

    sources = {}
    for index, (code, name) in enumerate(SOURCES):
        obj, _ = OrderSource.objects.update_or_create(
            code=code,
            defaults={"name": name, "sort_order": index,
                      "is_active": True, "deleted_at": None,
                      "deleted_by": None})
        sources[code] = obj
    Order.objects.filter(
        order_source__code__in=["IN_STORE", "OFFLINE", "ADMIN"]).update(
        order_source=sources["STORE"])
    OrderSource.objects.exclude(code__in=["WEBSITE", "STORE"]).update(
        is_active=False)

    # Net ledger position per order: positive = stock currently out.
    net = {}          # order_id -> {(warehouse_id, variant_id): qty}
    earliest = {}     # order_id -> earliest ledger transaction_date
    items = (InventoryTransactionItem.objects
             .filter(inventory_transaction__reference_type="ORDER")
             .select_related("inventory_transaction", "inventory_movement"))
    for item in items.iterator():
        order_id = item.inventory_transaction.reference_id
        key = (item.warehouse_id, item.product_variant_id)
        bucket = net.setdefault(order_id, {})
        delta = item.quantity if item.inventory_movement.code == "OUT" \
            else -item.quantity
        bucket[key] = bucket.get(key, 0) + delta
        txn_date = item.inventory_transaction.transaction_date
        if txn_date and (order_id not in earliest
                         or txn_date < earliest[order_id]):
            earliest[order_id] = txn_date

    for order in Order.objects.select_related("order_status").iterator():
        updates = {}
        bucket = {k: v for k, v in net.get(order.id, {}).items() if v > 0}
        if bucket:
            updates["stock_deducted_at"] = (
                earliest.get(order.id) or order.order_date)
            warehouse_ids = {warehouse_id for warehouse_id, _ in bucket}
            if len(warehouse_ids) == 1:
                updates["stock_deducted_warehouse_id"] = \
                    next(iter(warehouse_ids))
        if order.order_status.code == "COMPLETED":
            updates["completed_at"] = (
                order.delivery_date or order.updated_at or order.order_date)
        if updates:
            Order.objects.filter(pk=order.pk).update(**updates)


class Migration(migrations.Migration):

    dependencies = [
        ("orders", "0004_order_batch_code"),
        ("inventory", "0002_initial"),
        ("warehouse", "0001_initial"),
    ]

    operations = [
        migrations.AddField(
            model_name="order",
            name="completed_at",
            field=models.DateTimeField(blank=True, null=True),
        ),
        migrations.AddField(
            model_name="order",
            name="stock_deducted_at",
            field=models.DateTimeField(blank=True, null=True),
        ),
        migrations.AddField(
            model_name="order",
            name="stock_deducted_warehouse",
            field=models.ForeignKey(
                blank=True, null=True,
                on_delete=django.db.models.deletion.SET_NULL,
                related_name="stock_deducted_orders",
                to="warehouse.warehouse"),
        ),
        migrations.RunPython(backfill, migrations.RunPython.noop),
    ]
