from django.contrib import admin
from django.utils import timezone


def _field_names(model):
    return {f.name for f in model._meta.get_fields() if hasattr(f, "name")}


class BaseAdmin(admin.ModelAdmin):
    """ModelAdmin tolerant of tables without every audit column."""

    list_per_page = 50

    def get_readonly_fields(self, request, obj=None):
        candidates = ("created_at", "created_by", "updated_at", "updated_by",
                      "deleted_at", "deleted_by")
        fields = _field_names(self.model)
        return tuple(c for c in candidates if c in fields)

    def get_ordering(self, request):
        fields = _field_names(self.model)
        if "created_at" in fields:
            return ("-created_at", "-id")
        if "changed_at" in fields:
            return ("-changed_at", "-id")
        return ("-id",)

    def save_model(self, request, obj, form, change):
        fields = _field_names(self.model)
        if not change and "created_by" in fields and getattr(obj, "created_by_id", None) is None:
            obj.created_by = request.user
        if "updated_by" in fields:
            obj.updated_by = request.user
        super().save_model(request, obj, form, change)


class SoftDeleteAdmin(BaseAdmin):
    actions = ("soft_delete_selected", "restore_selected")

    def get_list_filter(self, request):
        fields = _field_names(self.model)
        return tuple(c for c in ("is_active", "deleted_at", "created_at") if c in fields)

    @admin.action(description="Soft delete selected records")
    def soft_delete_selected(self, request, queryset):
        queryset.update(deleted_at=timezone.now(), deleted_by=request.user)

    @admin.action(description="Restore selected records")
    def restore_selected(self, request, queryset):
        queryset.update(deleted_at=None, deleted_by=None)
