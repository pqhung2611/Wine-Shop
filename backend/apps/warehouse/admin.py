"""Admin registrations."""

from django.contrib import admin

from core.admin import BaseAdmin, SoftDeleteAdmin

from .models import Warehouse, WarehouseInventory

admin.site.register(Warehouse, SoftDeleteAdmin)
admin.site.register(WarehouseInventory, BaseAdmin)
