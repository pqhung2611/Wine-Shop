"""Models for the purchase app — tables from docs/database/database_v1.md.

Table names are preserved via ``db_table``; audit/soft-delete columns come
from core.models bases (deleted_at/deleted_by, no is_deleted column).
"""

from django.db import models

from core.models import LookupModel, SoftDeleteModel

class SupplierType(LookupModel):
    pass

    class Meta:
        db_table = "supplier_types"

class PurchaseStatus(LookupModel):
    pass

    class Meta:
        db_table = "purchase_statuses"

class Supplier(SoftDeleteModel):
    supplier_code = models.CharField(max_length=20, unique=True)
    supplier_name = models.CharField(max_length=255)
    supplier_type = models.ForeignKey("purchase.SupplierType", on_delete=models.SET_NULL, related_name="suppliers", null=True, blank=True)
    contact_name = models.CharField(max_length=200, null=True, blank=True)
    phone = models.CharField(max_length=20, null=True, blank=True)
    email = models.EmailField(max_length=255, null=True, blank=True)
    address = models.TextField(null=True, blank=True)
    tax_code = models.CharField(max_length=50, null=True, blank=True)
    note = models.TextField(null=True, blank=True)
    is_active = models.BooleanField(default=True)

    class Meta:
        db_table = "suppliers"
        ordering = ['supplier_name']

    def __str__(self):
        return str(self.supplier_name)

class Purchase(SoftDeleteModel):
    purchase_no = models.CharField(max_length=20, unique=True)
    supplier = models.ForeignKey("purchase.Supplier", on_delete=models.PROTECT, related_name="purchases")
    warehouse = models.ForeignKey("warehouse.Warehouse", on_delete=models.PROTECT, related_name="purchases")
    purchase_staff = models.ForeignKey("staff.Staff", on_delete=models.SET_NULL, related_name="purchases", null=True, blank=True)
    purchase_status = models.ForeignKey("purchase.PurchaseStatus", on_delete=models.PROTECT, related_name="purchases")
    inventory_transaction = models.ForeignKey("inventory.InventoryTransaction", on_delete=models.SET_NULL, related_name="purchases", null=True, blank=True)
    supplier_name_snapshot = models.CharField(max_length=255)
    warehouse_name_snapshot = models.CharField(max_length=255)
    purchase_date = models.DateTimeField()
    received_date = models.DateTimeField(null=True, blank=True)
    total_amount = models.DecimalField(max_digits=14, decimal_places=2, default=0)
    # Deviations (Excel purchases): đợt nhập hàng + 'đã chuyển lại' flag.
    batch_code = models.CharField(max_length=50, null=True, blank=True, db_index=True)
    restock_lot = models.ForeignKey("system.RestockLot", on_delete=models.SET_NULL, related_name="purchases", null=True, blank=True)
    cash_returned_at = models.DateTimeField(null=True, blank=True)
    note = models.TextField(null=True, blank=True)
    is_active = models.BooleanField(default=True)

    class Meta:
        db_table = "purchases"
        ordering = ['-purchase_date', '-id']
        constraints = [
            models.CheckConstraint(condition=models.Q(total_amount__gte=0), name="purchase_total_nonnegative"),
        ]

    def __str__(self):
        return str(self.purchase_no)

class PurchaseItem(SoftDeleteModel):
    purchase = models.ForeignKey("purchase.Purchase", on_delete=models.CASCADE, related_name="items")
    product_variant = models.ForeignKey("catalog.ProductVariant", on_delete=models.PROTECT, related_name="purchase_items")
    sku_snapshot = models.CharField(max_length=100)
    product_name_snapshot = models.CharField(max_length=255)
    quantity = models.DecimalField(max_digits=12, decimal_places=2)
    unit_cost = models.DecimalField(max_digits=14, decimal_places=2)
    # Deviation: per-line discount (Excel purchases); subtotal is net.
    discount_amount = models.DecimalField(max_digits=14, decimal_places=2, default=0)
    subtotal = models.DecimalField(max_digits=14, decimal_places=2)
    note = models.TextField(null=True, blank=True)

    class Meta:
        db_table = "purchase_items"
        constraints = [
            models.CheckConstraint(condition=models.Q(quantity__gt=0), name="purchase_item_quantity_positive"),
            models.CheckConstraint(condition=models.Q(unit_cost__gte=0, discount_amount__gte=0, subtotal__gte=0), name="purchase_item_amounts_nonnegative"),
        ]
