"""Models for the transfer app — tables from docs/database/database_v1.md.

Table names are preserved via ``db_table``; audit/soft-delete columns come
from core.models bases (deleted_at/deleted_by, no is_deleted column).
"""

from django.db import models

from core.models import LookupModel, SoftDeleteModel

class TransferStatus(LookupModel):
    pass

    class Meta:
        db_table = "transfer_statuses"

class TransferReason(LookupModel):
    pass

    class Meta:
        db_table = "transfer_reasons"

class Transfer(SoftDeleteModel):
    transfer_no = models.CharField(max_length=20, unique=True)
    source_warehouse = models.ForeignKey("warehouse.Warehouse", on_delete=models.PROTECT, related_name="outgoing_transfers")
    destination_warehouse = models.ForeignKey("warehouse.Warehouse", on_delete=models.PROTECT, related_name="incoming_transfers")
    transfer_staff = models.ForeignKey("staff.Staff", on_delete=models.SET_NULL, related_name="transfers", null=True, blank=True)
    received_staff = models.ForeignKey("staff.Staff", on_delete=models.SET_NULL, related_name="received_transfers", null=True, blank=True)
    transfer_reason = models.ForeignKey("transfer.TransferReason", on_delete=models.SET_NULL, related_name="transfers", null=True, blank=True)
    transfer_status = models.ForeignKey("transfer.TransferStatus", on_delete=models.PROTECT, related_name="transfers")
    inventory_transaction = models.ForeignKey("inventory.InventoryTransaction", on_delete=models.SET_NULL, related_name="transfers", null=True, blank=True)
    source_warehouse_snapshot = models.CharField(max_length=255, null=True, blank=True)
    destination_warehouse_snapshot = models.CharField(max_length=255, null=True, blank=True)
    transfer_date = models.DateTimeField()
    note = models.TextField(null=True, blank=True)
    is_active = models.BooleanField(default=True)

    class Meta:
        db_table = "transfers"
        ordering = ['-transfer_date', '-id']
        constraints = [
            models.CheckConstraint(condition=~models.Q(source_warehouse=models.F('destination_warehouse')), name="transfer_warehouses_differ"),
        ]

    def __str__(self):
        return str(self.transfer_no)

class TransferItem(SoftDeleteModel):
    transfer = models.ForeignKey("transfer.Transfer", on_delete=models.CASCADE, related_name="items")
    product_variant = models.ForeignKey("catalog.ProductVariant", on_delete=models.PROTECT, related_name="transfer_items")
    sku_snapshot = models.CharField(max_length=100, null=True, blank=True)
    product_name_snapshot = models.CharField(max_length=255, null=True, blank=True)
    quantity = models.DecimalField(max_digits=12, decimal_places=2)
    note = models.TextField(null=True, blank=True)

    class Meta:
        db_table = "transfer_items"
        constraints = [
            models.CheckConstraint(condition=models.Q(quantity__gt=0), name="transfer_item_quantity_positive"),
        ]
