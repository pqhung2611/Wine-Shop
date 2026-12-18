"""Admin registrations."""

from django.contrib import admin

from core.admin import BaseAdmin, SoftDeleteAdmin

from .models import Gender, CustomerSource, CustomerType, ContactPlatform, AddressType, Customer, CustomerAddress, CustomerContact, LoyaltyPointTransaction

admin.site.register(Gender, SoftDeleteAdmin)
admin.site.register(CustomerSource, SoftDeleteAdmin)
admin.site.register(CustomerType, SoftDeleteAdmin)
admin.site.register(ContactPlatform, SoftDeleteAdmin)
admin.site.register(AddressType, SoftDeleteAdmin)
admin.site.register(Customer, SoftDeleteAdmin)
admin.site.register(CustomerAddress, SoftDeleteAdmin)
admin.site.register(CustomerContact, SoftDeleteAdmin)
admin.site.register(LoyaltyPointTransaction, SoftDeleteAdmin)
