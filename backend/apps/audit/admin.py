"""Admin registrations."""

from django.contrib import admin

from core.admin import BaseAdmin, SoftDeleteAdmin

from .models import AuditLog

admin.site.register(AuditLog, BaseAdmin)
