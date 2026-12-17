"""Product.is_bundle + backfill for existing combo/gift-box/starter rows.

Bundles have no stock of their own: their variants stop tracking
inventory and zero-quantity warehouse_inventory rows for them are
removed (rows with real quantity are left for an admin to adjust).
"""

from django.db import migrations, models
from django.db.models import Q


def backfill_bundles(apps, schema_editor):
    Product = apps.get_model("catalog", "Product")
    ProductVariant = apps.get_model("catalog", "ProductVariant")
    ComboItem = apps.get_model("combo", "ComboItem")
    WarehouseInventory = apps.get_model("warehouse", "WarehouseInventory")

    bundle_product_ids = set(
        Product.objects.filter(
            Q(category__code__in=["COMBO", "GIFT_BOX"])
            | Q(code="STARTER-PACK")
            | Q(slug="starter-pack")
        ).values_list("id", flat=True))
    # Anything already linked as a combo (combo_items) is a bundle too.
    bundle_product_ids.update(
        ComboItem.objects.filter(deleted_at__isnull=True)
        .values_list("combo_variant__product_id", flat=True))
    if not bundle_product_ids:
        return
    Product.objects.filter(id__in=bundle_product_ids).update(is_bundle=True)
    bundle_variant_ids = list(
        ProductVariant.objects.filter(
            product_id__in=bundle_product_ids).values_list("id", flat=True))
    ProductVariant.objects.filter(id__in=bundle_variant_ids).update(
        is_track_inventory=False)
    WarehouseInventory.objects.filter(
        product_variant_id__in=bundle_variant_ids, quantity=0).delete()


class Migration(migrations.Migration):

    dependencies = [
        ("catalog", "0003_product_active_sort_recipe_image"),
        ("combo", "0002_initial"),
        ("warehouse", "0001_initial"),
    ]

    operations = [
        migrations.AddField(
            model_name="product",
            name="is_bundle",
            field=models.BooleanField(db_index=True, default=False),
        ),
        migrations.RunPython(backfill_bundles, migrations.RunPython.noop),
    ]
