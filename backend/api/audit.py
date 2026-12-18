"""Shared audit-trail writer (AuditLog).

Kept dependency-light (services + AuditLog only) so every API module —
views, batches, admin_crud, bundles, customers, insights — can log
without circular imports. ``api.views.audit`` re-exports ``write_audit``
for the existing call sites.
"""

from django.utils import timezone

from api import services
from apps.audit.models import AuditLog

# Notification read-state lives in AuditLog under this module code so no
# extra table/migration is needed; the audit-log list API hides these
# rows by default (they are per-user read receipts, not business trace).
NOTIFICATION_MODULE = "NOTIFICATION"


def write_audit(request, module, entity, entity_id, action,
                new_data=None, old_data=None):
    """Append one AuditLog row for the acting staff user.

    Anonymous/public requests (no user pk) are skipped: changed_by is a
    required FK, and public order creation is surfaced to staff via the
    notifications API instead.
    """
    user = getattr(request, "user", None)
    if getattr(user, "pk", None) and entity_id is not None:
        return AuditLog.objects.create(
            module_code=module, entity_name=entity, entity_id=entity_id,
            action=action, changed_by=user,
            ip_address=services.client_ip(request),
            user_agent=(request.META.get("HTTP_USER_AGENT") or "")[:500]
            or None,
            old_data=old_data, new_data=new_data,
            changed_at=timezone.now())
    return None
