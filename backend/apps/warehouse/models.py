"""Models for the warehouse app — tables from docs/database/database_v1.md.

Table names are preserved via ``db_table``; audit/soft-delete columns come
from core.models bases (deleted_at/deleted_by, no is_deleted column).
"""

from django.db import models

from core.models import SoftDeleteModel, UpdatedOnlyModel

class Warehouse(SoftDeleteModel):
    warehouse_code = models.CharField(max_length=20, unique=True)
    warehouse_name = models.CharField(max_length=200)
    manager_staff = models.ForeignKey("staff.Staff", on_delete=models.SET_NULL, related_name="managed_warehouses", null=True, blank=True)
    phone = models.CharField(max_length=20, null=True, blank=True)
    address = models.TextField(null=True, blank=True)
    description = models.TextField(null=True, blank=True)
    is_active = models.BooleanField(default=True)

    class Meta:
        db_table = "warehouses"
        ordering = ['warehouse_name']

    def __str__(self):
        return str(self.warehouse_name)

class WarehouseInventory(UpdatedOnlyModel):
    warehouse = models.ForeignKey("warehouse.Warehouse", on_delete=models.CASCADE, related_name="inventory_rows")
    product_variant = models.ForeignKey("catalog.ProductVariant", on_delete=models.CASCADE, related_name="inventory_rows")
    quantity = models.DecimalField(max_digits=12, decimal_places=2, default=0)

    class Meta:
        db_table = "warehouse_inventory"
        constraints = [
            models.UniqueConstraint(fields=["warehouse", "product_variant"], name="warehouse_inventory_unique_warehouse_product_variant"),
            models.CheckConstraint(condition=models.Q(quantity__gte=0), name="warehouse_inventory_quantity_nonnegative"),
        ]
        indexes = [
            models.Index(fields=["product_variant", "warehouse"], name="idx_warehouse_inventory_product_variant_warehouse"[:30]),
        ]
