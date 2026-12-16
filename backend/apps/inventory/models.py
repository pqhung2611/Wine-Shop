"""Models for the inventory app — tables from docs/database/database_v1.md.

Table names are preserved via ``db_table``; audit/soft-delete columns come
from core.models bases (deleted_at/deleted_by, no is_deleted column).
"""

from django.db import models

from core.models import CreatedAuditModel, LookupModel, SoftDeleteModel

class InventoryTransactionType(LookupModel):
    pass

    class Meta:
        db_table = "inventory_transaction_types"

class InventoryTransaction(CreatedAuditModel):
    transaction_no = models.CharField(max_length=30, unique=True)
    inventory_transaction_type = models.ForeignKey("inventory.InventoryTransactionType", on_delete=models.PROTECT, related_name="transactions")
    reference_type = models.CharField(max_length=30)
    reference_id = models.BigIntegerField()
    transaction_date = models.DateTimeField()
    note = models.TextField(null=True, blank=True)

    class Meta:
        db_table = "inventory_transactions"
        ordering = ['-transaction_date', '-id']
        indexes = [
            models.Index(fields=["reference_type", "reference_id"], name="idx_inventory_transactions_reference_type_reference_id"[:30]),
            models.Index(fields=["transaction_date"], name="idx_inventory_transactions_transaction_date"[:30]),
        ]

    def __str__(self):
        return str(self.transaction_no)

class InventoryMovement(LookupModel):
    code = models.CharField(max_length=10, unique=True)
    name = models.CharField(max_length=50)

    class Meta:
        db_table = "inventory_movements"

class InventoryTransactionItem(CreatedAuditModel):
    inventory_transaction = models.ForeignKey("inventory.InventoryTransaction", on_delete=models.CASCADE, related_name="items")
    warehouse = models.ForeignKey("warehouse.Warehouse", on_delete=models.PROTECT, related_name="transaction_items")
    product_variant = models.ForeignKey("catalog.ProductVariant", on_delete=models.PROTECT, related_name="transaction_items")
    quantity = models.DecimalField(max_digits=12, decimal_places=2)
    inventory_movement = models.ForeignKey("inventory.InventoryMovement", on_delete=models.PROTECT, related_name="items")
    note = models.TextField(null=True, blank=True)

    class Meta:
        db_table = "inventory_transaction_items"
        constraints = [
            models.CheckConstraint(condition=models.Q(quantity__gt=0), name="inventory_item_quantity_positive"),
        ]

class AdjustmentReason(LookupModel):
    pass

    class Meta:
        db_table = "adjustment_reasons"

class StockAdjustment(SoftDeleteModel):
    adjustment_no = models.CharField(max_length=20, unique=True)
    warehouse = models.ForeignKey("warehouse.Warehouse", on_delete=models.PROTECT, related_name="stock_adjustments")
    adjustment_staff = models.ForeignKey("staff.Staff", on_delete=models.SET_NULL, related_name="stock_adjustments", null=True, blank=True)
    adjustment_reason = models.ForeignKey("inventory.AdjustmentReason", on_delete=models.PROTECT, related_name="stock_adjustments")
    inventory_transaction = models.ForeignKey("inventory.InventoryTransaction", on_delete=models.SET_NULL, related_name="stock_adjustments", null=True, blank=True)
    adjustment_date = models.DateTimeField()
    note = models.TextField(null=True, blank=True)
    is_active = models.BooleanField(default=True)

    class Meta:
        db_table = "stock_adjustments"
        ordering = ['-adjustment_date', '-id']

    def __str__(self):
        return str(self.adjustment_no)

class StockAdjustmentItem(SoftDeleteModel):
    stock_adjustment = models.ForeignKey("inventory.StockAdjustment", on_delete=models.CASCADE, related_name="items")
    product_variant = models.ForeignKey("catalog.ProductVariant", on_delete=models.PROTECT, related_name="stock_adjustment_items")
    sku_snapshot = models.CharField(max_length=100, null=True, blank=True)
    product_name_snapshot = models.CharField(max_length=255, null=True, blank=True)
    system_quantity = models.DecimalField(max_digits=12, decimal_places=2)
    actual_quantity = models.DecimalField(max_digits=12, decimal_places=2)
    adjustment_quantity = models.DecimalField(max_digits=12, decimal_places=2)
    note = models.TextField(null=True, blank=True)

    class Meta:
        db_table = "stock_adjustment_items"
        constraints = [
            models.CheckConstraint(condition=models.Q(system_quantity__gte=0, actual_quantity__gte=0), name="adjustment_quantities_nonnegative"),
            models.CheckConstraint(condition=models.Q(adjustment_quantity=models.F('actual_quantity') - models.F('system_quantity')), name="adjustment_quantity_matches"),
        ]
