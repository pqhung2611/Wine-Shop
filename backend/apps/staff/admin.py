"""Admin registrations."""

from django.contrib import admin

from core.admin import BaseAdmin, SoftDeleteAdmin

from .models import StaffPosition, StaffType, StaffStatus, Staff

admin.site.register(StaffPosition, SoftDeleteAdmin)
admin.site.register(StaffType, SoftDeleteAdmin)
admin.site.register(StaffStatus, SoftDeleteAdmin)
admin.site.register(Staff, SoftDeleteAdmin)
