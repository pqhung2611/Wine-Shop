"""Models for the customer app — tables from docs/database/database_v1.md.

Table names are preserved via ``db_table``; audit/soft-delete columns come
from core.models bases (deleted_at/deleted_by, no is_deleted column).
"""

from django.db import models

from core.models import LookupModel, SoftDeleteModel

class Gender(LookupModel):
    code = models.CharField(max_length=20, unique=True)
    name = models.CharField(max_length=50)

    class Meta:
        db_table = "genders"

class CustomerSource(LookupModel):
    pass

    class Meta:
        db_table = "customer_sources"

class CustomerType(LookupModel):
    pass

    class Meta:
        db_table = "customer_types"

class ContactPlatform(LookupModel):
    pass

    class Meta:
        db_table = "contact_platforms"

class AddressType(LookupModel):
    pass

    class Meta:
        db_table = "address_types"

class Customer(SoftDeleteModel):
    customer_code = models.CharField(max_length=30, unique=True)
    full_name = models.CharField(max_length=200)
    phone = models.CharField(max_length=20, unique=True)
    email = models.EmailField(max_length=255, null=True, blank=True)
    birthday = models.DateField(null=True, blank=True)
    gender = models.ForeignKey("customer.Gender", on_delete=models.SET_NULL, related_name="customers", null=True, blank=True)
    customer_source = models.ForeignKey("customer.CustomerSource", on_delete=models.SET_NULL, related_name="customers", null=True, blank=True)
    customer_type = models.ForeignKey("customer.CustomerType", on_delete=models.SET_NULL, related_name="customers", null=True, blank=True)
    preferred_contact_platform = models.ForeignKey("customer.ContactPlatform", on_delete=models.SET_NULL, related_name="preferred_customers", null=True, blank=True)
    total_orders = models.PositiveIntegerField(default=0)
    total_spent = models.DecimalField(max_digits=14, decimal_places=2, default=0)
    last_order_at = models.DateTimeField(null=True, blank=True)
    # Deviation: loyalty point balance by phone (Excel operations).
    loyalty_points = models.IntegerField(default=0)
    note = models.TextField(null=True, blank=True)
    is_active = models.BooleanField(default=True)

    class Meta:
        db_table = "customers"
        ordering = ['full_name']
        constraints = [
            models.CheckConstraint(condition=models.Q(total_spent__gte=0), name="customer_total_spent_nonnegative"),
        ]
        indexes = [
            models.Index(fields=["last_order_at"], name="idx_customers_last_order_at"[:30]),
        ]

    def __str__(self):
        return str(self.full_name)

class CustomerAddress(SoftDeleteModel):
    customer = models.ForeignKey("customer.Customer", on_delete=models.CASCADE, related_name="addresses")
    address_type = models.ForeignKey("customer.AddressType", on_delete=models.SET_NULL, related_name="addresses", null=True, blank=True)
    receiver_name = models.CharField(max_length=200)
    receiver_phone = models.CharField(max_length=20)
    address = models.TextField()
    is_default = models.BooleanField(default=False)
    note = models.TextField(null=True, blank=True)

    class Meta:
        db_table = "customer_addresses"

    def __str__(self):
        return str(self.receiver_name)

class CustomerContact(SoftDeleteModel):
    customer = models.ForeignKey("customer.Customer", on_delete=models.CASCADE, related_name="contacts")
    contact_platform = models.ForeignKey("customer.ContactPlatform", on_delete=models.PROTECT, related_name="contacts")
    contact_value = models.CharField(max_length=255)
    is_primary = models.BooleanField(default=False)
    note = models.TextField(null=True, blank=True)

    class Meta:
        db_table = "customer_contacts"

    def __str__(self):
        return str(self.contact_value)
