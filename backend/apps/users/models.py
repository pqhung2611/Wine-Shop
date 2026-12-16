"""Models for the users app — tables from docs/database/database_v1.md.

Table names are preserved via ``db_table``; audit/soft-delete columns come
from core.models bases (deleted_at/deleted_by, no is_deleted column).
"""

from django.contrib.auth.base_user import AbstractBaseUser, BaseUserManager
from django.db import models

from core.models import CreatedOnlyModel, LookupModel, SoftDeleteModel

class UserStatus(LookupModel):
    pass

    class Meta:
        db_table = "user_statuses"

class UserManager(BaseUserManager):
    """Manager for the custom user; auto-provisions staff/status if omitted.

    The design requires every account to link 1-1 to a staff record with a
    user status.  ``create_user``/``create_superuser`` create minimal lookup
    + staff rows when the caller does not supply them, so Django's
    ``createsuperuser`` command works without seeded data.
    """

    use_in_migrations = True

    def _provision_staff(self, username, full_name=None, position_code="SALES"):
        from apps.staff.models import Staff, StaffPosition, StaffStatus, StaffType

        position, _ = StaffPosition.objects.get_or_create(
            code=position_code, defaults={"name": position_code.title()})
        staff_type, _ = StaffType.objects.get_or_create(
            code="FULLTIME", defaults={"name": "Full-time"})
        staff_status, _ = StaffStatus.objects.get_or_create(
            code="ACTIVE", defaults={"name": "Active"})
        base_code = ("EMP-" + "".join(
            ch for ch in username.upper() if ch.isalnum() or ch == "-"))[:20]
        staff_code, suffix = base_code or "EMP-USER", 1
        while Staff.objects.filter(staff_code=staff_code).exists():
            suffix += 1
            staff_code = f"{base_code[:16]}-{suffix}"
        return Staff.objects.create(
            staff_code=staff_code,
            full_name=full_name or username,
            staff_position=position,
            staff_type=staff_type,
            staff_status=staff_status,
        )

    def create_user(self, username, password=None, staff=None, user_status=None,
                    full_name=None, position_code="SALES", **extra_fields):
        if not username:
            raise ValueError("Username is required.")
        username = username.strip()
        if user_status is None:
            user_status, _ = UserStatus.objects.get_or_create(
                code="ACTIVE", defaults={"name": "Active"})
        if staff is None:
            staff = self._provision_staff(username, full_name, position_code)
        user = self.model(username=username, staff=staff,
                          user_status=user_status, **extra_fields)
        user.set_password(password)
        user.save(using=self._db)
        return user

    def create_superuser(self, username, password=None, **extra_fields):
        extra_fields.setdefault("is_active", True)
        return self.create_user(username, password=password,
                                position_code="OWNER", **extra_fields)


class User(SoftDeleteModel, AbstractBaseUser):
    """Login account mapping the design's ``users`` table.

    Django's ``password`` field is stored in the ``password_hash`` column and
    ``last_login`` in ``last_login_at``.  There are no is_staff/is_superuser
    columns in the design: both are properties derived from the linked staff
    record / position (OWNER and ADMIN are superusers).  Setters accept a
    transient override for Django internals but nothing extra is persisted.
    """

    username = models.CharField(max_length=100, unique=True)
    password = models.CharField(max_length=255, db_column="password_hash")
    staff = models.OneToOneField(
        "staff.Staff", on_delete=models.PROTECT,
        related_name="user_account", db_column="staff_id",
    )
    user_status = models.ForeignKey(
        "users.UserStatus", on_delete=models.PROTECT,
        related_name="users", db_column="user_status_id",
    )
    last_login = models.DateTimeField(
        null=True, blank=True, db_column="last_login_at")
    last_login_ip = models.CharField(max_length=50, null=True, blank=True)
    failed_login_attempt = models.PositiveIntegerField(default=0)
    locked_until = models.DateTimeField(null=True, blank=True)
    must_change_password = models.BooleanField(default=False)
    is_active = models.BooleanField(default=True, db_index=True)

    objects = UserManager()

    USERNAME_FIELD = "username"
    REQUIRED_FIELDS = []

    class Meta:
        db_table = "users"
        ordering = ["username"]
        constraints = [
            models.CheckConstraint(
                condition=models.Q(failed_login_attempt__gte=0),
                name="user_failed_login_attempt_nonnegative"),
        ]

    def __str__(self):
        return self.username

    @property
    def last_login_at(self):
        return self.last_login

    @last_login_at.setter
    def last_login_at(self, value):
        self.last_login = value

    @property
    def _position_code(self):
        staff = getattr(self, "staff", None)
        position = getattr(staff, "staff_position", None) if staff else None
        return getattr(position, "code", None)

    @property
    def is_staff(self):
        if getattr(self, "_is_staff_override", None) is not None:
            return self._is_staff_override
        return bool(self.staff_id and self.is_active and self.deleted_at is None)

    @is_staff.setter
    def is_staff(self, value):
        self._is_staff_override = bool(value)

    @property
    def is_superuser(self):
        if getattr(self, "_is_superuser_override", None) is not None:
            return self._is_superuser_override
        return self._position_code in {"OWNER", "ADMIN"}

    @is_superuser.setter
    def is_superuser(self, value):
        self._is_superuser_override = bool(value)

    def get_full_name(self):
        staff = getattr(self, "staff", None)
        return staff.full_name if staff and staff.full_name else self.username

    def get_short_name(self):
        return self.username

    def has_perm(self, perm, obj=None):
        return bool(self.is_active and self.is_superuser)

    def has_module_perms(self, app_label):
        return bool(self.is_active and self.is_superuser)


class LoginHistory(CreatedOnlyModel):
    user = models.ForeignKey("users.User", on_delete=models.CASCADE, related_name="login_histories")
    login_at = models.DateTimeField()
    ip_address = models.CharField(max_length=50, null=True, blank=True)
    user_agent = models.CharField(max_length=500, null=True, blank=True)
    is_success = models.BooleanField()
    failure_reason = models.CharField(max_length=255, null=True, blank=True)

    class Meta:
        db_table = "login_histories"
        ordering = ['-login_at', '-id']
        indexes = [
            models.Index(fields=["user", "login_at"], name="idx_login_histories_user_login_at"[:30]),
        ]
