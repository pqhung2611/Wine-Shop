"""Models for the orders app — tables from docs/database/database_v1.md.

Table names are preserved via ``db_table``; audit/soft-delete columns come
from core.models bases (deleted_at/deleted_by, no is_deleted column).
"""

from django.db import models

from core.models import LookupModel, SoftDeleteModel

class OrderStatus(LookupModel):
    pass

    class Meta:
        db_table = "order_statuses"

class OrderSource(LookupModel):
    pass

    class Meta:
        db_table = "order_sources"

class Order(SoftDeleteModel):
    order_no = models.CharField(max_length=20, unique=True)
    # Null = guest order (khách lẻ): snapshot fields below still carry
    # whatever name/phone/address was given, but no profile/points.
    customer = models.ForeignKey("customer.Customer", on_delete=models.PROTECT, related_name="orders", null=True, blank=True)
    order_status = models.ForeignKey("orders.OrderStatus", on_delete=models.PROTECT, related_name="orders")
    order_source = models.ForeignKey("orders.OrderSource", on_delete=models.SET_NULL, related_name="orders", null=True, blank=True)
    customer_name = models.CharField(max_length=200)
    customer_phone = models.CharField(max_length=20, null=True, blank=True)
    shipping_receiver_name = models.CharField(max_length=200)
    shipping_receiver_phone = models.CharField(max_length=20, null=True, blank=True)
    shipping_address = models.TextField()
    order_date = models.DateTimeField()
    delivery_date = models.DateTimeField(null=True, blank=True)
    sale_staff = models.ForeignKey("staff.Staff", on_delete=models.SET_NULL, related_name="sale_orders", null=True, blank=True)
    delivery_staff = models.ForeignKey("staff.Staff", on_delete=models.SET_NULL, related_name="delivery_orders", null=True, blank=True)
    cash_collector_staff = models.ForeignKey("staff.Staff", on_delete=models.SET_NULL, related_name="cash_collector_orders", null=True, blank=True)
    product_subtotal = models.DecimalField(max_digits=14, decimal_places=2, default=0)
    discount_amount = models.DecimalField(max_digits=14, decimal_places=2, default=0)
    product_total = models.DecimalField(max_digits=14, decimal_places=2, default=0)
    shipping_fee = models.DecimalField(max_digits=14, decimal_places=2, default=0)
    order_total = models.DecimalField(max_digits=14, decimal_places=2, default=0)
    customer_note = models.TextField(null=True, blank=True)
    internal_note = models.TextField(null=True, blank=True)
    # Deviation from database_v1.md (see docs/excel-mapping.md): the
    # Excel 'ĐÃ CHUYỂN QUỸ' flag is independent of order status, so it
    # cannot be represented by order_statuses alone.
    cash_remitted_at = models.DateTimeField(null=True, blank=True)
    # Deviation: Excel 'Đợt' (sales batch) on Bán hàng Master.
    batch_code = models.CharField(max_length=50, null=True, blank=True, db_index=True)
    # Stock is deducted only when the order reaches COMPLETED, from the
    # delivery staff member's warehouse. stock_deducted_at is the guard
    # against double deduction (incl. legacy orders deducted at creation
    # under the old workflow, backfilled from the ledger in migration
    # 0005); it is cleared when the stock is restocked.
    completed_at = models.DateTimeField(null=True, blank=True)
    # Points currently credited to the customer for this order.
    # Non-zero only while COMPLETED (or on legacy orders credited at
    # creation before the completion-only rule; see migration 0006).
    # Reversed exactly by this amount when leaving COMPLETED.
    loyalty_points_awarded = models.IntegerField(default=0)
    stock_deducted_at = models.DateTimeField(null=True, blank=True)
    stock_deducted_warehouse = models.ForeignKey(
        "warehouse.Warehouse", on_delete=models.SET_NULL,
        related_name="stock_deducted_orders", null=True, blank=True)
    is_active = models.BooleanField(default=True)

    class Meta:
        db_table = "orders"
        ordering = ['-order_date', '-id']
        constraints = [
            models.CheckConstraint(condition=models.Q(product_subtotal__gte=0, discount_amount__gte=0, product_total__gte=0, shipping_fee__gte=0, order_total__gte=0), name="order_amounts_nonnegative"),
        ]
        indexes = [
            models.Index(fields=["order_date"], name="idx_orders_order_date"[:30]),
            models.Index(fields=["order_status", "order_date"], name="idx_orders_order_status_order_date"[:30]),
            models.Index(fields=["customer_phone"], name="idx_orders_customer_phone"[:30]),
        ]

    def __str__(self):
        return str(self.order_no)

class OrderItem(SoftDeleteModel):
    order = models.ForeignKey("orders.Order", on_delete=models.CASCADE, related_name="items")
    product_variant = models.ForeignKey("catalog.ProductVariant", on_delete=models.PROTECT, related_name="order_items")
    sku_snapshot = models.CharField(max_length=100)
    product_name_snapshot = models.CharField(max_length=255)
    quantity = models.DecimalField(max_digits=10, decimal_places=2)
    unit_price = models.DecimalField(max_digits=14, decimal_places=2)
    discount_amount = models.DecimalField(max_digits=14, decimal_places=2, default=0)
    subtotal = models.DecimalField(max_digits=14, decimal_places=2)
    # Deviation: loyalty points earned on this line (Excel Sales Master).
    points_earned = models.PositiveIntegerField(default=0)
    note = models.TextField(null=True, blank=True)

    class Meta:
        db_table = "order_items"
        constraints = [
            models.CheckConstraint(condition=models.Q(quantity__gt=0), name="order_item_quantity_positive"),
            models.CheckConstraint(condition=models.Q(unit_price__gte=0, discount_amount__gte=0, subtotal__gte=0), name="order_item_amounts_nonnegative"),
        ]
