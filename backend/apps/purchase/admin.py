"""Admin registrations."""

from django.contrib import admin

from core.admin import BaseAdmin, SoftDeleteAdmin

from .models import SupplierType, PurchaseStatus, Supplier, Purchase, PurchaseItem

admin.site.register(SupplierType, SoftDeleteAdmin)
admin.site.register(PurchaseStatus, SoftDeleteAdmin)
admin.site.register(Supplier, SoftDeleteAdmin)
admin.site.register(Purchase, SoftDeleteAdmin)
admin.site.register(PurchaseItem, SoftDeleteAdmin)
