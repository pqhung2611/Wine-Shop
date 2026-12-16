"""Permission classes tied to the staff/user design.

A user account (users table) is always linked 1-1 to a staff record; the
staff position code drives admin/manager checks.  ``is_staff`` /
``is_superuser`` are properties on the custom user model, not columns.
"""

from rest_framework.permissions import SAFE_METHODS, BasePermission

ADMIN_POSITION_CODES = {"OWNER", "ADMIN"}
MANAGER_POSITION_CODES = ADMIN_POSITION_CODES | {"MANAGER"}


def _position_code(user):
    staff = getattr(user, "staff", None)
    position = getattr(staff, "staff_position", None) if staff else None
    return getattr(position, "code", None)


def _is_active_staff(user):
    if not (user and user.is_authenticated and getattr(user, "is_active", False)):
        return False
    if getattr(user, "deleted_at", None) is not None:
        return False
    status = getattr(user, "user_status", None)
    if status is not None and status.code != "ACTIVE":
        return False
    return getattr(user, "staff_id", None) is not None


class IsAuthenticatedUser(BasePermission):
    def has_permission(self, request, view):
        return bool(request.user and request.user.is_authenticated)


class IsStaff(BasePermission):
    """Authenticated, active account linked to a staff record."""

    def has_permission(self, request, view):
        return _is_active_staff(request.user)


class IsManager(BasePermission):
    def has_permission(self, request, view):
        return _is_active_staff(request.user) and (
            request.user.is_superuser
            or _position_code(request.user) in MANAGER_POSITION_CODES
        )


class IsAdmin(BasePermission):
    def has_permission(self, request, view):
        return _is_active_staff(request.user) and (
            request.user.is_superuser
            or _position_code(request.user) in ADMIN_POSITION_CODES
        )


class ReadOnly(BasePermission):
    def has_permission(self, request, view):
        return request.method in SAFE_METHODS
