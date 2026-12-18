from django.apps import apps
from django.test import TestCase
from rest_framework.test import APIClient

from apps.catalog.models import Category, Product, ProductStatus, ProductVariant
from apps.combo.models import ComboItem
from apps.system.models import SystemSetting
from tests.helpers import seed_and_price

EXPECTED_TABLES = {
    "countries", "units", "image_types", "product_statuses", "categories",
    "brands", "products", "product_variants", "product_images", "genders",
    "customer_sources", "customer_types", "contact_platforms",
    "address_types", "customers", "customer_addresses", "customer_contacts",
    "order_statuses", "order_sources", "orders", "order_items",
    "inventory_transaction_types", "warehouses", "warehouse_inventory",
    "inventory_transactions", "inventory_movements",
    "inventory_transaction_items", "supplier_types", "purchase_statuses",
    "suppliers", "purchases", "purchase_items", "product_types",
    "combo_items", "transfer_statuses", "transfer_reasons", "transfers",
    "transfer_items", "adjustment_reasons", "stock_adjustments",
    "stock_adjustment_items", "staff_positions", "staff_types",
    "staff_statuses", "staffs", "user_statuses", "users", "login_histories",
    "system_modules", "audit_logs", "setting_groups", "system_settings",
    "money_bag_transactions", "sales_batches", "restock_lots",
    "restock_contributions", "adjustment_slips",  # documented deviation, see docs/excel-mapping.md
    "recipes", "loyalty_point_transactions",  # loyalty ledger deviation
}


class ModelCoverageTests(TestCase):
    def test_all_design_tables_exist_plus_documented_deviation(self):
        local_labels = {"catalog", "customer", "staff", "users", "warehouse",
                        "inventory", "orders", "purchase", "combo", "transfer",
                        "system", "audit"}
        tables = {m._meta.db_table for m in apps.get_models()
                  if m._meta.app_label in local_labels}
        self.assertEqual(len(EXPECTED_TABLES), 59)
        self.assertEqual(tables, EXPECTED_TABLES)

    def test_user_password_column_is_password_hash(self):
        user_model = apps.get_model("users", "User")
        self.assertEqual(user_model._meta.get_field("password").column,
                         "password_hash")
        self.assertEqual(user_model._meta.get_field("last_login").column,
                         "last_login_at")


class PublicCatalogTests(TestCase):
    @classmethod
    def setUpTestData(cls):
        cls.variant = seed_and_price()

    def setUp(self):
        self.client = APIClient()

    def test_health(self):
        response = self.client.get("/api/health/")
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.data["data"]["status"], "ok")

    def test_categories_and_brands_public(self):
        for url in ("/api/categories/", "/api/brands/"):
            response = self.client.get(url)
            self.assertEqual(response.status_code, 200, url)
            self.assertTrue(response.data["data"], url)

    def test_products_include_variants_and_images(self):
        response = self.client.get("/api/products/?page_size=100")
        self.assertEqual(response.status_code, 200)
        products = response.data["data"]
        self.assertEqual(response.data["pagination"]["total_records"], 33)
        product = next(p for p in products if p["slug"] == "jagermeister")
        self.assertEqual(product["brand_code"], "JAGERMEISTER")
        self.assertEqual(product["category_code"], "JAGER_REGULAR")
        skus = {v["sku"] for v in product["variants"]}
        self.assertEqual(skus, {"JAGER-20", "JAGER-200-LIMITED", "JAGER-700", "JAGER-1000"})
        self.assertTrue(product["images"])

    def test_real_menu_categories_prices_and_combo_items(self):
        self.assertEqual(
            set(Category.objects.filter(is_active=True)
                .values_list("name", flat=True)),
            {"Jagermeister", "Bản thường", "Gift Box", "Combo", "Special",
             "Accessories", "Gin", "Whisky", "Cream / Liqueur", "Mixer",
             "Khác"})
        prices = {v.sku: str(v.sale_price)
                  for v in ProductVariant.objects.all()}
        expected = {
            "JAGER-20": "55000.00", "JAGER-200-LIMITED": "290000.00",
            "JAGER-1000": "500000.00", "ACC-LY-SHOT": "100000.00",
            "ACC-LY-ROCK": "40000.00", "ACC-VOI-VANG": "70000.00",
            "ACC-VOI-BAC": "70000.00", "ACC-VOI-DEN": "70000.00",
            "MIX-STARTER-PACK": "69000.00", "MIX-RED-BULL": "15000.00",
            "MIX-BAILEYS": "550000.00", "MIX-MALIBU": "450000.00",
            "MIX-GIN-GORDON": "400000.00", "MIX-GIN-BOMBAY": "450000.00",
            "MIX-JACK-DANIEL-NO7": "600000.00",
            "SPECIAL-YEGO-HUNTER-700": "680000.00",
            "SPECIAL-JAGER-COOLPACK-350": "900000.00",
            "SPECIAL-JAGER-SCHARF-700": "1100000.00",
            "SPECIAL-JAGER-COLDBREW-700": "1200000.00",
            "SPECIAL-JAGER-SPICE-700": "1300000.00",
            "SPECIAL-JAGER-MANIFEST-1000": "2300000.00",
            "COMBO-1": "420000.00", "COMBO-2": "520000.00",
            "COMBO-3": "465000.00", "COMBO-4": "565000.00",
            "COMBO-5": "485000.00", "COMBO-6": "585000.00",
            "GIFT-BOX-1": "730000.00", "GIFT-BOX-2": "620000.00",
            "GIFT-BOX-3": "680000.00", "GIFT-BOX-4": "605000.00",
            "GIFT-BOX-5": "665000.00", "GIFT-BOX-6": "830000.00",
            "GIFT-BOX-7": "720000.00", "GIFT-BOX-8": "780000.00",
            "GIFT-BOX-9": "705000.00", "GIFT-BOX-10": "765000.00",
        }
        for sku, price in expected.items():
            self.assertEqual(prices[sku], price, sku)
        # JAGER-700 was edited to 500000 by seed_and_price in setUpTestData.
        self.assertEqual(Product.objects.count(), 33)
        self.assertEqual(ProductVariant.objects.count(), 38)
        self.assertEqual(
            ComboItem.objects.filter(deleted_at__isnull=True).count(), 48)
        box1 = set(ComboItem.objects.filter(
            combo_variant__sku="GIFT-BOX-1")
            .values_list("component_variant__sku", flat=True))
        self.assertEqual(box1, {"JAGER-700", "JAGER-20", "ACC-VOI-VANG",
                                "ACC-LY-SHOT"})
        settings = dict(SystemSetting.objects.values_list(
            "setting_key", "setting_value"))
        self.assertEqual(settings["SHOP_NAME"], "HoLe The Spirits")
        self.assertEqual(settings["SHOP_SLOGAN"], "Hold The Spirit, Own The Night")
        self.assertEqual(settings["SHOP_PHONES"],
                         "0945.814.050,0962.894.967,0343.497.924")
        self.assertIn("3km", settings["FREE_SHIPPING_NOTE"])
        self.assertIn("Tam Hiệp", settings["FREE_SHIPPING_NOTE"])
        self.assertEqual(settings["AGE_RESTRICTION"], "18+")
        self.assertEqual(settings["DRINK_DRIVING_WARNING"],
                         "Đã uống không lái xe")
        self.assertNotIn("PROMOTION_NOTE", settings)

    def test_inactive_product_hidden(self):
        inactive = ProductStatus.objects.get(code="INACTIVE")
        Product.objects.filter(code="JAGERMEISTER").update(status=inactive)
        response = self.client.get("/api/products/?page_size=100")
        slugs = {p["slug"] for p in response.data["data"]}
        self.assertNotIn("jagermeister", slugs)
        self.assertEqual(len(slugs), 32)

    def test_seed_is_idempotent_and_keeps_edited_price(self):
        from django.core.management import call_command
        call_command("seed_initial_data", verbosity=0)
        variant = ProductVariant.objects.get(sku="JAGER-700")
        self.assertEqual(str(variant.sale_price), "500000.00")
        self.assertEqual(Product.objects.filter(code="JAGERMEISTER").count(), 1)
        self.assertEqual(Product.objects.count(), 33)
        self.assertEqual(ProductVariant.objects.count(), 38)
