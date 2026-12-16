"""Models for the combo app — tables from docs/database/database_v1.md.

Table names are preserved via ``db_table``; audit/soft-delete columns come
from core.models bases (deleted_at/deleted_by, no is_deleted column).
"""

from django.db import models

from core.models import SoftDeleteModel

class ComboItem(SoftDeleteModel):
    combo_variant = models.ForeignKey("catalog.ProductVariant", on_delete=models.CASCADE, related_name="combo_items")
    component_variant = models.ForeignKey("catalog.ProductVariant", on_delete=models.PROTECT, related_name="component_in_combos")
    quantity = models.DecimalField(max_digits=12, decimal_places=2, default=1)
    default_unit_cost = models.DecimalField(max_digits=14, decimal_places=2, default=0)
    is_required = models.BooleanField(default=True)
    display_order = models.IntegerField(default=1)
    effective_from = models.DateTimeField(null=True, blank=True)
    effective_to = models.DateTimeField(null=True, blank=True)
    note = models.TextField(null=True, blank=True)

    class Meta:
        db_table = "combo_items"
        ordering = ['display_order', 'id']
        constraints = [
            models.UniqueConstraint(fields=["combo_variant", "component_variant"], name="combo_items_unique_combo_variant_component_variant"),
            models.CheckConstraint(condition=models.Q(quantity__gt=0), name="combo_quantity_positive"),
            models.CheckConstraint(condition=models.Q(default_unit_cost__gte=0), name="combo_cost_nonnegative"),
            models.CheckConstraint(condition=~models.Q(combo_variant=models.F('component_variant')), name="combo_component_not_self"),
            models.CheckConstraint(condition=models.Q(effective_from__isnull=True) | models.Q(effective_to__isnull=True) | models.Q(effective_to__gte=models.F('effective_from')), name="combo_effective_range"),
        ]
