"""Admin registrations."""

from django.contrib import admin

from core.admin import BaseAdmin, SoftDeleteAdmin

from .models import Country, Unit, ImageType, ProductStatus, Category, Brand, Product, ProductVariant, ProductImage, ProductType, Recipe

admin.site.register(Country, SoftDeleteAdmin)
admin.site.register(Unit, SoftDeleteAdmin)
admin.site.register(ImageType, SoftDeleteAdmin)
admin.site.register(ProductStatus, SoftDeleteAdmin)
admin.site.register(Category, SoftDeleteAdmin)
admin.site.register(Brand, SoftDeleteAdmin)
admin.site.register(Product, SoftDeleteAdmin)
admin.site.register(ProductVariant, SoftDeleteAdmin)
admin.site.register(ProductImage, SoftDeleteAdmin)
admin.site.register(ProductType, SoftDeleteAdmin)
admin.site.register(Recipe, SoftDeleteAdmin)
