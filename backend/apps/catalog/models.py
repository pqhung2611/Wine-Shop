"""Models for the catalog app — tables from docs/database/database_v1.md.

Table names are preserved via ``db_table``; audit/soft-delete columns come
from core.models bases (deleted_at/deleted_by, no is_deleted column).
"""

from django.db import models

from core.models import LookupModel, SoftDeleteModel

class Country(LookupModel):
    code = models.CharField(max_length=10, unique=True)

    class Meta:
        db_table = "countries"

class Unit(LookupModel):
    code = models.CharField(max_length=20, unique=True)
    name = models.CharField(max_length=50)

    class Meta:
        db_table = "units"

class ImageType(LookupModel):
    code = models.CharField(max_length=30, unique=True, null=True, blank=True)
    name = models.CharField(max_length=50, null=True, blank=True)
    sort_order = models.IntegerField(null=True, blank=True)
    is_active = models.BooleanField(null=True, blank=True)

    class Meta:
        db_table = "image_types"

class ProductStatus(LookupModel):
    code = models.CharField(max_length=30, unique=True, null=True, blank=True)
    name = models.CharField(max_length=100, null=True, blank=True)
    sort_order = models.IntegerField(null=True, blank=True)
    is_active = models.BooleanField(null=True, blank=True)

    class Meta:
        db_table = "product_statuses"

class Category(SoftDeleteModel):
    parent = models.ForeignKey("self", on_delete=models.SET_NULL, related_name="children", null=True, blank=True, db_column="parent_id")
    code = models.CharField(max_length=30, unique=True)
    name = models.CharField(max_length=100)
    slug = models.CharField(max_length=150, unique=True)
    description = models.TextField(null=True, blank=True)
    image_url = models.TextField(null=True, blank=True)
    meta_title = models.CharField(max_length=255, null=True, blank=True)
    meta_description = models.TextField(null=True, blank=True)
    sort_order = models.IntegerField(default=0)
    is_active = models.BooleanField(default=True)

    class Meta:
        db_table = "categories"
        ordering = ['sort_order', 'id']

    def __str__(self):
        return str(self.name)

class Brand(SoftDeleteModel):
    code = models.CharField(max_length=30, unique=True)
    name = models.CharField(max_length=100)
    slug = models.CharField(max_length=150, unique=True, null=True, blank=True)
    manufacturer_name = models.CharField(max_length=150, null=True, blank=True)
    country = models.ForeignKey("catalog.Country", on_delete=models.SET_NULL, related_name="brands", null=True, blank=True)
    website = models.URLField(max_length=255, null=True, blank=True)
    logo_url = models.TextField(null=True, blank=True)
    description = models.TextField(null=True, blank=True)
    meta_title = models.CharField(max_length=255, null=True, blank=True)
    meta_description = models.TextField(null=True, blank=True)
    founded_year = models.SmallIntegerField(null=True, blank=True)
    is_featured = models.BooleanField(default=False)
    is_active = models.BooleanField(default=True)

    class Meta:
        db_table = "brands"
        ordering = ['name']
        constraints = [
            models.CheckConstraint(condition=models.Q(founded_year__isnull=True) | models.Q(founded_year__gte=0, founded_year__lte=2100), name="brand_founded_year_range"),
        ]

    def __str__(self):
        return str(self.name)

class Product(SoftDeleteModel):
    category = models.ForeignKey("catalog.Category", on_delete=models.PROTECT, related_name="products")
    brand = models.ForeignKey("catalog.Brand", on_delete=models.PROTECT, related_name="products")
    code = models.CharField(max_length=30, unique=True)
    name = models.CharField(max_length=200)
    slug = models.CharField(max_length=255, unique=True, null=True, blank=True)
    short_description = models.TextField(null=True, blank=True)
    description = models.TextField(null=True, blank=True)
    origin_country = models.ForeignKey("catalog.Country", on_delete=models.SET_NULL, related_name="origin_products", null=True, blank=True)
    alcohol_percentage = models.DecimalField(max_digits=5, decimal_places=2, null=True, blank=True)
    meta_title = models.CharField(max_length=255, null=True, blank=True)
    meta_description = models.TextField(null=True, blank=True)
    status = models.ForeignKey("catalog.ProductStatus", on_delete=models.SET_NULL, related_name="products", null=True, blank=True)
    is_featured = models.BooleanField(default=False)
    is_active = models.BooleanField(default=True, db_index=True)
    sort_order = models.IntegerField(default=0)
    # Bundle (combo / gift box / starter pack): sold as one product but
    # has no stock of its own — inventory is deducted from its
    # ComboItem components (see api.services.expand_requirements).
    # Bundle variants must keep is_track_inventory=False.
    is_bundle = models.BooleanField(default=False, db_index=True)

    class Meta:
        db_table = "products"
        ordering = ['sort_order', 'name']
        constraints = [
            models.CheckConstraint(condition=models.Q(alcohol_percentage__isnull=True) | models.Q(alcohol_percentage__gte=0, alcohol_percentage__lte=100), name="product_alcohol_percentage_range"),
        ]

    def __str__(self):
        return str(self.name)

class ProductVariant(SoftDeleteModel):
    product = models.ForeignKey("catalog.Product", on_delete=models.CASCADE, related_name="variants")
    sku = models.CharField(max_length=50, unique=True)
    barcode = models.CharField(max_length=100, null=True, blank=True)
    volume_ml = models.PositiveIntegerField(null=True, blank=True)
    unit = models.ForeignKey("catalog.Unit", on_delete=models.SET_NULL, related_name="variants", null=True, blank=True)
    cost_price = models.DecimalField(max_digits=12, decimal_places=2, null=True, blank=True)
    sale_price = models.DecimalField(max_digits=12, decimal_places=2, null=True, blank=True)
    compare_price = models.DecimalField(max_digits=12, decimal_places=2, null=True, blank=True)
    weight_gram = models.PositiveIntegerField(null=True, blank=True)
    stock_alert = models.PositiveIntegerField(default=0)
    is_track_inventory = models.BooleanField(default=True)
    is_default = models.BooleanField(default=False)
    status = models.ForeignKey("catalog.ProductStatus", on_delete=models.SET_NULL, related_name="variants", null=True, blank=True)
    sort_order = models.IntegerField(default=0)
    is_active = models.BooleanField(default=True)

    class Meta:
        db_table = "product_variants"
        ordering = ['sort_order', 'id']
        constraints = [
            models.CheckConstraint(condition=models.Q(cost_price__isnull=True) | models.Q(cost_price__gte=0), name="variant_prices_nonnegative"),
            models.CheckConstraint(condition=models.Q(sale_price__isnull=True) | models.Q(sale_price__gte=0), name="variant_sale_price_nonnegative"),
            models.CheckConstraint(condition=models.Q(compare_price__isnull=True) | models.Q(compare_price__gte=0), name="variant_compare_price_nonnegative"),
        ]

    def __str__(self):
        return str(self.sku)

class ProductImage(SoftDeleteModel):
    product_variant = models.ForeignKey("catalog.ProductVariant", on_delete=models.CASCADE, related_name="images", null=True, blank=True)
    image_url = models.TextField(null=True, blank=True)
    image = models.FileField(upload_to="products/%Y/%m/", null=True, blank=True)
    title = models.CharField(max_length=255, null=True, blank=True)
    alt_text = models.CharField(max_length=255, null=True, blank=True)
    caption = models.TextField(null=True, blank=True)
    image_type = models.ForeignKey("catalog.ImageType", on_delete=models.SET_NULL, related_name="images", null=True, blank=True)
    display_order = models.PositiveSmallIntegerField(default=0)
    is_thumbnail = models.BooleanField(default=False)

    class Meta:
        db_table = "product_images"
        ordering = ['display_order', 'id']

class ProductType(LookupModel):
    pass

    class Meta:
        db_table = "product_types"


class Recipe(SoftDeleteModel):
    """Cocktail / serving recipe shown on the public site."""

    name = models.CharField(max_length=200)
    slug = models.CharField(max_length=255, unique=True)
    description = models.TextField(null=True, blank=True)
    ingredients = models.TextField(null=True, blank=True)
    instructions = models.TextField(null=True, blank=True)
    image_url = models.TextField(null=True, blank=True)
    image = models.FileField(upload_to="recipes/%Y/%m/", null=True, blank=True)
    is_active = models.BooleanField(default=True, db_index=True)
    sort_order = models.IntegerField(default=0)
    product = models.ForeignKey(
        "catalog.Product", on_delete=models.SET_NULL,
        related_name="recipes", null=True, blank=True)

    class Meta:
        db_table = "recipes"
        ordering = ['sort_order', 'id']

    def __str__(self):
        return str(self.name)
