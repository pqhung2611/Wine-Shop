"""Admin registrations."""

from django.contrib import admin

from core.admin import BaseAdmin, SoftDeleteAdmin

from .models import UserStatus, LoginHistory, User

admin.site.register(UserStatus, SoftDeleteAdmin)
admin.site.register(LoginHistory, BaseAdmin)


@admin.register(User)
class UserAdmin(BaseAdmin):
    list_display = ("username", "staff", "user_status", "is_active",
                    "failed_login_attempt", "locked_until", "last_login")
    list_filter = ("user_status", "is_active")
    search_fields = ("username", "staff__full_name", "staff__staff_code")
    readonly_fields = ("password", "last_login", "created_at", "created_by",
                       "updated_at", "updated_by", "deleted_at", "deleted_by")

