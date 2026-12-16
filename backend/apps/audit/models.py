"""Models for the audit app — tables from docs/database/database_v1.md.

Table names are preserved via ``db_table``; audit/soft-delete columns come
from core.models bases (deleted_at/deleted_by, no is_deleted column).
"""

from django.conf import settings
from django.db import models
from django.utils import timezone

from core.managers import BaseManager

class AuditLog(models.Model):
    objects = BaseManager()

    module_code = models.CharField(max_length=50)
    entity_name = models.CharField(max_length=100)
    entity_id = models.BigIntegerField()
    action = models.CharField(max_length=20)
    changed_by = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.PROTECT, related_name="audit_logs", db_column="changed_by")
    ip_address = models.CharField(max_length=50, null=True, blank=True)
    user_agent = models.CharField(max_length=500, null=True, blank=True)
    old_data = models.JSONField(null=True, blank=True)
    new_data = models.JSONField(null=True, blank=True)
    changed_at = models.DateTimeField(default=timezone.now, db_index=True)

    class Meta:
        db_table = "audit_logs"
        ordering = ['-changed_at', '-id']
        indexes = [
            models.Index(fields=["entity_name", "entity_id"], name="idx_audit_logs_entity_name_entity_id"[:30]),
            models.Index(fields=["module_code", "changed_at"], name="idx_audit_logs_module_code_changed_at"[:30]),
        ]
