from django.db import models
from django.utils import timezone


class BaseQuerySet(models.QuerySet):
    """QuerySet helpers based on the design's deleted_at soft-delete."""

    def _has_field(self, name):
        return any(f.name == name for f in self.model._meta.get_fields())

    def alive(self):
        if self._has_field("deleted_at"):
            return self.filter(deleted_at__isnull=True)
        return self.all()

    def deleted(self):
        if self._has_field("deleted_at"):
            return self.filter(deleted_at__isnull=False)
        return self.none()

    def active(self):
        qs = self.alive()
        if self._has_field("is_active"):
            qs = qs.filter(is_active=True)
        return qs

    def inactive(self):
        qs = self.alive()
        if self._has_field("is_active"):
            qs = qs.filter(is_active=False)
        return qs

    def created_today(self):
        return self.filter(created_at__date=timezone.localdate())

    def created_this_month(self):
        today = timezone.localdate()
        return self.filter(created_at__year=today.year, created_at__month=today.month)

    def soft_delete(self, user=None):
        updates = {"deleted_at": timezone.now()}
        if user is not None and getattr(user, "pk", None) and self._has_field("deleted_by"):
            updates["deleted_by"] = user
        return self.update(**updates)

    def restore(self):
        return self.update(deleted_at=None, deleted_by=None)
