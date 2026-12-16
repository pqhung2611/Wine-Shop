"""Admin registrations."""

from django.contrib import admin

from core.admin import BaseAdmin, SoftDeleteAdmin

from .models import MoneyBagTransaction, SettingGroup, SystemModule, SystemSetting

admin.site.register(SystemModule, SoftDeleteAdmin)
admin.site.register(SettingGroup, SoftDeleteAdmin)
admin.site.register(SystemSetting, SoftDeleteAdmin)
admin.site.register(MoneyBagTransaction, SoftDeleteAdmin)
