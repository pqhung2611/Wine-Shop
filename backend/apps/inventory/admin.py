"""Admin registrations."""

from django.contrib import admin

from core.admin import BaseAdmin, SoftDeleteAdmin

from .models import InventoryTransactionType, InventoryTransaction, InventoryMovement, InventoryTransactionItem, AdjustmentReason, StockAdjustment, StockAdjustmentItem

admin.site.register(InventoryTransactionType, SoftDeleteAdmin)
admin.site.register(InventoryMovement, SoftDeleteAdmin)
admin.site.register(AdjustmentReason, SoftDeleteAdmin)
admin.site.register(StockAdjustment, SoftDeleteAdmin)
admin.site.register(StockAdjustmentItem, SoftDeleteAdmin)
admin.site.register(InventoryTransaction, BaseAdmin)
admin.site.register(InventoryTransactionItem, BaseAdmin)
