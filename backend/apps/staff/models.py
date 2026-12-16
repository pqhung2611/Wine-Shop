"""Models for the staff app — tables from docs/database/database_v1.md.

Table names are preserved via ``db_table``; audit/soft-delete columns come
from core.models bases (deleted_at/deleted_by, no is_deleted column).
"""

from django.db import models

from core.models import LookupModel, SoftDeleteModel

class StaffPosition(LookupModel):
    pass

    class Meta:
        db_table = "staff_positions"

class StaffType(LookupModel):
    pass

    class Meta:
        db_table = "staff_types"

class StaffStatus(LookupModel):
    pass

    class Meta:
        db_table = "staff_statuses"

class Staff(SoftDeleteModel):
    staff_code = models.CharField(max_length=20, unique=True)
    full_name = models.CharField(max_length=255)
    phone = models.CharField(max_length=20, null=True, blank=True)
    email = models.EmailField(max_length=255, null=True, blank=True)
    staff_position = models.ForeignKey("staff.StaffPosition", on_delete=models.PROTECT, related_name="staffs")
    staff_type = models.ForeignKey("staff.StaffType", on_delete=models.PROTECT, related_name="staffs")
    staff_status = models.ForeignKey("staff.StaffStatus", on_delete=models.PROTECT, related_name="staffs")
    default_warehouse = models.ForeignKey("warehouse.Warehouse", on_delete=models.SET_NULL, related_name="default_staffs", null=True, blank=True)
    hire_date = models.DateField(null=True, blank=True)
    avatar_url = models.CharField(max_length=500, null=True, blank=True)
    note = models.TextField(null=True, blank=True)
    is_active = models.BooleanField(default=True)

    class Meta:
        db_table = "staffs"
        ordering = ['full_name']

    def __str__(self):
        return str(self.full_name)
