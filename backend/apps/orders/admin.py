"""Admin registrations."""

from django.contrib import admin

from core.admin import BaseAdmin, SoftDeleteAdmin

from .models import OrderStatus, OrderSource, Order, OrderItem

admin.site.register(OrderStatus, SoftDeleteAdmin)
admin.site.register(OrderSource, SoftDeleteAdmin)
admin.site.register(Order, SoftDeleteAdmin)
admin.site.register(OrderItem, SoftDeleteAdmin)
