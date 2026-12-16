"""Admin registrations."""

from django.contrib import admin

from core.admin import BaseAdmin, SoftDeleteAdmin

from .models import TransferStatus, TransferReason, Transfer, TransferItem

admin.site.register(TransferStatus, SoftDeleteAdmin)
admin.site.register(TransferReason, SoftDeleteAdmin)
admin.site.register(Transfer, SoftDeleteAdmin)
admin.site.register(TransferItem, SoftDeleteAdmin)
