"""Abstract base models matching docs/database/database_v1.md.

The database design does not have an ``is_deleted`` column: soft deletion is
represented solely by ``deleted_at``/``deleted_by``.  Likewise ``is_active``
only exists on the tables that declare it, so it is defined per-model rather
than on a shared base.  Audit user references use the string
``settings.AUTH_USER_MODEL`` to avoid circular imports between apps.
"""

from django.conf import settings
from django.db import models
from django.utils import timezone

from core.managers import BaseManager


class TimeStampedModel(models.Model):
    """created_at / updated_at only."""

    objects = BaseManager()

    created_at = models.DateTimeField(auto_now_add=True, null=True, blank=True, db_index=True)
    updated_at = models.DateTimeField(auto_now=True, null=True, blank=True)

    class Meta:
        abstract = True


class AuditModel(TimeStampedModel):
    """Timestamps plus created_by / updated_by user references."""

    created_by = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name="%(class)s_created",
        db_column="created_by",
    )
    updated_by = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name="%(class)s_updated",
        db_column="updated_by",
    )

    class Meta:
        abstract = True


class SoftDeleteModel(AuditModel):
    """Audit fields plus deleted_at / deleted_by (no is_deleted column)."""

    deleted_at = models.DateTimeField(null=True, blank=True, db_index=True)
    deleted_by = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name="%(class)s_deleted",
        db_column="deleted_by",
    )

    class Meta:
        abstract = True

    @property
    def is_deleted(self):
        return self.deleted_at is not None

    def soft_delete(self, user=None, *, save=True):
        self.deleted_at = timezone.now()
        if user is not None and getattr(user, "pk", None):
            self.deleted_by = user
        if save:
            self.save(update_fields=["deleted_at", "deleted_by", "updated_at"])
        return self

    def restore(self, *, save=True):
        self.deleted_at = None
        self.deleted_by = None
        if save:
            self.save(update_fields=["deleted_at", "deleted_by", "updated_at"])
        return self


class CreatedAuditModel(models.Model):
    """created_at / created_by only (append-only ledger tables)."""

    objects = BaseManager()

    created_at = models.DateTimeField(auto_now_add=True, null=True, blank=True, db_index=True)
    created_by = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name="%(class)s_created",
        db_column="created_by",
    )

    class Meta:
        abstract = True


class CreatedOnlyModel(models.Model):
    """created_at only (login_histories)."""

    objects = BaseManager()

    created_at = models.DateTimeField(auto_now_add=True, null=True, blank=True, db_index=True)

    class Meta:
        abstract = True


class UpdatedOnlyModel(models.Model):
    """updated_at only (warehouse_inventory)."""

    objects = BaseManager()

    updated_at = models.DateTimeField(auto_now=True, null=True, blank=True)

    class Meta:
        abstract = True


class LookupModel(SoftDeleteModel):
    """Standard code/name lookup table shape used across the design.

    Tables whose design leaves code/name/sort_order/is_active nullable
    (image_types, product_statuses) override those fields.
    """

    code = models.CharField(max_length=30, unique=True)
    name = models.CharField(max_length=100)
    description = models.TextField(null=True, blank=True)
    sort_order = models.IntegerField(default=0)
    is_active = models.BooleanField(default=True, db_index=True)

    class Meta:
        abstract = True
        ordering = ["sort_order", "id"]

    def __str__(self):
        return f"{self.code} - {self.name}" if self.code else str(self.name or self.pk)
