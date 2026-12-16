"""Admin registrations."""

from django.contrib import admin

from core.admin import BaseAdmin, SoftDeleteAdmin

from .models import ComboItem

admin.site.register(ComboItem, SoftDeleteAdmin)
