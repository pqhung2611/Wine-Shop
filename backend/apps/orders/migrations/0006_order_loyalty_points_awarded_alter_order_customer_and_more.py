"""Guest orders + completion-only loyalty points.

- Order.customer nullable (guest = khách lẻ, no profile/points);
  snapshot phones nullable for contact-only/guest orders.
- loyalty_points_awarded records the points currently credited for
  the order.  Legacy orders were credited at creation (reversed on
  cancel), so every live non-cancelled customer order is backfilled
  with floor(product_total / rate) — completing it later does not
  double-credit, leaving COMPLETED/cancelling reverses exactly.
- The loyalty ledger is seeded to match existing balances: one EARN
  row per backfilled order plus an ADJUSTMENT row for the remainder
  (past redemptions / manual changes), so SUM(points) == balance.
"""

import django.db.models.deletion
from decimal import Decimal

from django.db import migrations, models
from django.db.models import Sum


def backfill_points(apps, schema_editor):
    Order = apps.get_model("orders", "Order")
    Customer = apps.get_model("customer", "Customer")
    LoyaltyPointTransaction = apps.get_model(
        "customer", "LoyaltyPointTransaction")
    SystemSetting = apps.get_model("system", "SystemSetting")
    rate = 10000
    setting = SystemSetting.objects.filter(
        setting_key="LOYALTY_POINTS_VND_PER_POINT",
        deleted_at__isnull=True).first()
    if setting and setting.setting_value:
        try:
            rate = int(Decimal(setting.setting_value)) or rate
        except Exception:
            pass
    orders = Order.objects.filter(
        customer__isnull=False, deleted_at__isnull=True,
    ).exclude(order_status__code__in=("CANCELLED", "RETURNED"),
              ).select_related("order_status").order_by(
        "customer_id", "order_date", "id")
    awarded_by_customer = {}
    for order in orders.iterator():
        awarded = int(Decimal(order.product_total or 0) // Decimal(rate))
        if awarded:
            Order.objects.filter(pk=order.pk).update(
                loyalty_points_awarded=awarded)
            awarded_by_customer.setdefault(order.customer_id, []).append(
                (order, awarded))
    for customer in Customer.objects.all().iterator():
        balance = customer.loyalty_points or 0
        rows = awarded_by_customer.get(customer.id, [])
        awarded_total = sum(points for _order, points in rows)
        remainder = balance - awarded_total
        running = remainder
        if remainder:
            LoyaltyPointTransaction.objects.create(
                customer_id=customer.id, order=None,
                transaction_type="ADJUSTMENT", points=remainder,
                balance_after=running,
                note="Số dư điểm trước khi có lịch sử giao dịch "
                     "(đổi điểm/điều chỉnh cũ)")
        for order, points in rows:
            running += points
            LoyaltyPointTransaction.objects.create(
                customer_id=customer.id, order_id=order.id,
                transaction_type="EARN", points=points,
                balance_after=running,
                product_total=order.product_total,
                note=f"Tích điểm đơn {order.order_no} (dữ liệu cũ)")



class Migration(migrations.Migration):

    dependencies = [
        ('customer', '0004_loyaltypointtransaction_customer_offer_note_and_more'),
        ('orders', '0005_order_completed_stock_deducted'),
        ('system', '0004_adjustmentslip_salesbatch_restocklot_and_more'),
    ]

    operations = [
        migrations.AddField(
            model_name='order',
            name='loyalty_points_awarded',
            field=models.IntegerField(default=0),
        ),
        migrations.AlterField(
            model_name='order',
            name='customer',
            field=models.ForeignKey(blank=True, null=True, on_delete=django.db.models.deletion.PROTECT, related_name='orders', to='customer.customer'),
        ),
        migrations.AlterField(
            model_name='order',
            name='customer_phone',
            field=models.CharField(blank=True, max_length=20, null=True),
        ),
        migrations.AlterField(
            model_name='order',
            name='shipping_receiver_phone',
            field=models.CharField(blank=True, max_length=20, null=True),
        ),
        migrations.RunPython(backfill_points,
                             migrations.RunPython.noop),
    ]
