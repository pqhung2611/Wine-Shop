"""Bundles (combo/gift-box), stock deduction on completion, server-side
pagination/search/filter/sort, admin overview, and the storefront
detail contract (envelope data + edited price/new variant)."""

import io
import tempfile
from decimal import Decimal

from django.core.files.uploadedfile import SimpleUploadedFile
from django.test import TestCase, override_settings
from django.utils import timezone
from PIL import Image
from rest_framework.test import APIClient

from apps.catalog.models import Product, ProductVariant
from apps.combo.models import ComboItem
from apps.customer.models import Customer
from apps.inventory.models import InventoryTransactionItem
from apps.orders.models import Order
from apps.purchase.models import Supplier
from apps.staff.models import Staff
from apps.warehouse.models import Warehouse, WarehouseInventory
from tests.helpers import add_stock, make_staff_user, order_payload, seed_and_price

MEDIA_TMP = tempfile.mkdtemp(prefix="wine-shop-test-media-bundle-")


def image_file(name="combo.png"):
    buffer = io.BytesIO()
    Image.new("RGB", (8, 8), color=(0, 80, 40)).save(buffer, format="PNG")
    return SimpleUploadedFile(name, buffer.getvalue(),
                              content_type="image/png")


def variant(sku):
    return ProductVariant.objects.get(sku=sku)


def stock_of(sku, warehouse_code="WH-HUNG-LE"):
    row = WarehouseInventory.objects.filter(
        warehouse__warehouse_code=warehouse_code,
        product_variant__sku=sku).first()
    return row.quantity if row else None


@override_settings(MEDIA_ROOT=MEDIA_TMP)
class BundleAndStorefrontTests(TestCase):
    @classmethod
    def setUpTestData(cls):
        cls.variant700 = seed_and_price("400000")
        cls.user = make_staff_user("bundleadmin")
        cls.wh_hung = Warehouse.objects.get(warehouse_code="WH-HUNG-LE")
        cls.wh_quang = Warehouse.objects.get(
            warehouse_code="WH-QUANG-HUNG")
        cls.supplier = Supplier.objects.get(supplier_code="SUP0001")

    def setUp(self):
        self.client = APIClient()
        self.client.force_authenticate(self.user)
        self.anon = APIClient()

    # -- storefront detail contract -----------------------------------
    def test_detail_returns_edited_price_and_new_2000ml_variant(self):
        product = Product.objects.get(slug="jagermeister")
        detail = self.client.get(f"/api/admin/products/{product.id}/")
        variants = [{
            "id": v["id"], "sku": v["sku"], "volume_ml": v["volume_ml"],
            "sale_price": "90000" if v["volume_ml"] == 20
            else v["sale_price"],
            "is_active": True, "is_default": v["is_default"],
        } for v in detail.data["data"]["variants"]]
        variants.append({"volume_ml": 2000, "sale_price": "900000",
                         "is_active": True})
        patched = self.client.patch(
            f"/api/admin/products/{product.id}/",
            {"variants": variants}, format="json")
        self.assertEqual(patched.status_code, 200, patched.data)

        response = self.anon.get("/api/products/jagermeister/")
        self.assertEqual(response.status_code, 200, response.data)
        # Envelope contract the frontend must unwrap: data is product.
        self.assertTrue(response.data["success"])
        data = response.data["data"]
        self.assertEqual(data["slug"], "jagermeister")
        self.assertEqual(data["category"]["name"], "Bản thường")
        self.assertEqual(data["category_name"], "Bản thường")
        self.assertEqual(data["brand"]["name"], "Jagermeister")
        by_volume = {v["volume_ml"]: v for v in data["variants"]}
        self.assertEqual(Decimal(by_volume[20]["sale_price"]),
                         Decimal("90000"))
        self.assertIn(2000, by_volume)
        self.assertEqual(Decimal(by_volume[2000]["sale_price"]),
                         Decimal("900000"))
        self.assertTrue(by_volume[2000]["is_active"])

    def test_seed_bundles_marked_untracked_without_stock_rows(self):
        bundles = Product.objects.filter(is_bundle=True)
        self.assertEqual(bundles.count(), 17)  # 6 combo+10 gift+starter
        self.assertTrue(Product.objects.get(code="STARTER-PACK").is_bundle)
        self.assertFalse(
            ProductVariant.objects.filter(
                product__is_bundle=True,
                is_track_inventory=True).exists())
        self.assertFalse(WarehouseInventory.objects.filter(
            product_variant__product__is_bundle=True).exists())

        response = self.anon.get("/api/products/?is_bundle=true"
                                 "&page_size=100")
        self.assertEqual(response.data["count"], 17)
        combo1 = next(p for p in response.data["data"]
                      if p["slug"] == "combo-1")
        self.assertTrue(combo1["is_bundle"])
        self.assertEqual(combo1["category"]["slug"], "combo")
        component_skus = {c["sku"] for c in combo1["components"]}
        self.assertEqual(component_skus, {"JAGER-700", "ACC-LY-ROCK"})
        self.assertEqual(
            {c["sku"] for c in combo1["variants"][0]["components"]},
            component_skus)
        # Parent category filter includes children.
        parent = self.anon.get("/api/products/?category=jagermeister"
                               "&page_size=100")
        slugs = {p["slug"] for p in parent.data["data"]}
        self.assertIn("combo-1", slugs)
        self.assertIn("gift-box-1", slugs)
        self.assertIn("jagermeister", slugs)

    # -- bundle CRUD ----------------------------------------------------
    def test_bundle_crud_lifecycle(self):
        jager700, ly_rock = variant("JAGER-700"), variant("ACC-LY-ROCK")
        created = self.client.post("/api/admin/bundles/", {
            "name": "Combo Test Đặc Biệt", "category": "combo",
            "description": "2 chai 700 + ly rock",
            "image_url": "https://example.com/combo.jpg",
            "price": "850000", "sort_order": 5, "is_active": True,
            "components": [
                {"variant_id": jager700.id, "quantity": 2},
                {"variant_id": ly_rock.id, "quantity": 1},
            ],
        }, format="json")
        self.assertEqual(created.status_code, 201, created.data)
        data = created.data["data"]
        self.assertTrue(data["is_bundle"])
        self.assertEqual(data["category"], "combo")
        self.assertEqual(data["slug"], "combo-test-dac-biet")
        self.assertEqual(Decimal(data["price"]), Decimal("850000"))
        self.assertEqual(len(data["components"]), 2)
        bundle_id = data["id"]
        bundle_variant = ProductVariant.objects.get(pk=data["variant_id"])
        self.assertFalse(bundle_variant.is_track_inventory)
        self.assertFalse(WarehouseInventory.objects.filter(
            product_variant=bundle_variant).exists())

        listing = self.client.get(
            "/api/admin/bundles/?category=combo&q=Đặc&page=1&page_size=5")
        self.assertEqual(listing.data["count"], 1)
        self.assertEqual(listing.data["results"][0]["id"], bundle_id)
        self.assertEqual(listing.data["data"][0]["id"], bundle_id)
        self.assertEqual(listing.data["pagination"]["count"], 1)

        patched = self.client.patch(f"/api/admin/bundles/{bundle_id}/", {
            "category": "gift-box", "price": "799000",
            "components": [{"variant_id": jager700.id, "quantity": 1}],
        }, format="json")
        self.assertEqual(patched.status_code, 200, patched.data)
        self.assertEqual(patched.data["data"]["category"], "gift-box")
        self.assertEqual(Decimal(patched.data["data"]["price"]),
                         Decimal("799000"))
        self.assertEqual(len(patched.data["data"]["components"]), 1)

        uploaded = self.client.post(
            f"/api/admin/bundles/{bundle_id}/images/",
            {"image": image_file()}, format="multipart")
        self.assertEqual(uploaded.status_code, 201, uploaded.data)
        self.assertIn("/media/products/",
                      uploaded.data["data"]["image_url"])

        public = self.anon.get(f"/api/products/{data['slug']}/")
        self.assertEqual(public.status_code, 200)
        self.assertTrue(public.data["data"]["is_bundle"])

        deleted = self.client.delete(f"/api/admin/bundles/{bundle_id}/")
        self.assertEqual(deleted.status_code, 200)
        product = Product.objects.get(pk=bundle_id)
        self.assertIsNotNone(product.deleted_at)
        self.assertFalse(product.is_active)
        self.assertFalse(ComboItem.objects.filter(
            combo_variant__product=product,
            deleted_at__isnull=True).exists())
        self.assertEqual(
            self.anon.get(f"/api/products/{data['slug']}/").status_code,
            404)
        self.assertEqual(
            self.client.get(f"/api/admin/bundles/{bundle_id}/")
            .status_code, 404)

    def test_bundle_create_multipart_with_image_and_json_components(self):
        import json
        created = self.client.post("/api/admin/bundles/", {
            "name": "Gift Box Upload", "category": "gift-box",
            "price": "700000", "image": image_file("gift.png"),
            "components": json.dumps(
                [{"variant_id": variant("JAGER-1000").id,
                  "quantity": 1}]),
        }, format="multipart")
        self.assertEqual(created.status_code, 201, created.data)
        self.assertIn("/media/products/",
                      created.data["data"]["image_url"])

    def test_bundle_validation(self):
        combo_variant = variant("COMBO-1")
        for payload, field in (
                ({"name": "X", "category": "combo", "price": "1"},
                 "components"),
                ({"name": "X", "category": "combo", "price": "1",
                  "components": [{"variant_id": combo_variant.id}]},
                 "components"),
                ({"name": "X", "category": "combo", "price": "1",
                  "components": [{"variant_id": 999999}]}, "components"),
                ({"name": "X", "category": "khong-co", "price": "1",
                  "components": [{"variant_id": variant("JAGER-700").id}]},
                 "category"),
                ({"name": "X", "category": "combo",
                  "components": [{"variant_id": variant("JAGER-700").id}]},
                 "price")):
            response = self.client.post("/api/admin/bundles/", payload,
                                        format="json")
            self.assertEqual(response.status_code, 400, payload)
            self.assertIn(field, str(response.data))
        anon = APIClient().get("/api/admin/bundles/")
        self.assertIn(anon.status_code, (401, 403))

    # -- public order stock ---------------------------------------------
    def _complete(self, order_id, delivery_staff):
        self.client.patch(f"/api/admin/orders/{order_id}/",
                          {"delivery_staff_id": delivery_staff.id},
                          format="json")
        for code in ("CONFIRMED", "PREPARING", "SHIPPING", "COMPLETED"):
            response = self.client.patch(
                f"/api/admin/orders/{order_id}/",
                {"status_code": code}, format="json")
            self.assertEqual(response.status_code, 200, response.data)
        return response

    def test_bundle_order_deducts_components_and_snapshots(self):
        add_stock(variant("JAGER-700"), "5")
        add_stock(variant("ACC-LY-ROCK"), "3")
        combo = variant("COMBO-1")
        response = self.anon.post(
            "/api/orders/", order_payload(combo.id), format="json")
        # order_payload quantity=2 -> 2x JAGER-700 + 2x ly rock.
        # Creation does not deduct; completion does.
        self.assertEqual(response.status_code, 201, response.data)
        data = response.data["data"]
        self.assertEqual(stock_of("JAGER-700"), Decimal("5"))
        self.assertEqual(stock_of("ACC-LY-ROCK"), Decimal("3"))
        note = data["items"][0]["note"]
        self.assertIn("Bundle:", note)
        self.assertIn("JAGER-700", note)
        self.assertIn("ACC-LY-ROCK", note)
        hung = Staff.objects.get(staff_code="EMP-HUNG-LE")
        self._complete(data["id"], hung)
        self.assertEqual(stock_of("JAGER-700"), Decimal("3"))
        self.assertEqual(stock_of("ACC-LY-ROCK"), Decimal("1"))
        self.assertIsNone(stock_of("COMBO-1"))
        ledger = InventoryTransactionItem.objects.filter(
            inventory_transaction__reference_type="ORDER",
            inventory_transaction__reference_id=data["id"],
            inventory_movement__code="OUT")
        self.assertEqual(ledger.count(), 2)
        self.assertEqual(
            ledger.first().inventory_transaction
            .inventory_transaction_type.code, "SALE")

    def test_bundle_order_insufficient_component_rejected(self):
        # Insufficient stock no longer blocks order creation; it blocks
        # completion (400, status stays SHIPPING).
        add_stock(variant("JAGER-700"), "10")
        add_stock(variant("ACC-LY-ROCK"), "1")  # need 2
        response = self.anon.post(
            "/api/orders/", order_payload(variant("COMBO-1").id),
            format="json")
        self.assertEqual(response.status_code, 201, response.data)
        order_id = response.data["data"]["id"]
        hung = Staff.objects.get(staff_code="EMP-HUNG-LE")
        self.client.patch(f"/api/admin/orders/{order_id}/",
                          {"delivery_staff_id": hung.id}, format="json")
        for code in ("CONFIRMED", "PREPARING", "SHIPPING"):
            self.client.patch(f"/api/admin/orders/{order_id}/",
                              {"status_code": code}, format="json")
        rejected = self.client.patch(
            f"/api/admin/orders/{order_id}/",
            {"status_code": "COMPLETED"}, format="json")
        self.assertEqual(rejected.status_code, 400, rejected.data)
        details = rejected.data["errors"]["insufficient_stock"]
        self.assertEqual(details[0]["sku"], "ACC-LY-ROCK")
        self.assertEqual(Order.objects.get(pk=order_id).order_status.code,
                         "SHIPPING")
        self.assertEqual(stock_of("JAGER-700"), Decimal("10"))

    def test_normal_order_deducts_delivery_warehouse_only(self):
        add_stock(self.variant700, "1", "WH-HUNG-LE")
        add_stock(self.variant700, "5", "WH-QUANG-HUNG")
        response = self.anon.post(
            "/api/orders/", order_payload(self.variant700.id),
            format="json")
        self.assertEqual(response.status_code, 201, response.data)
        quang = Staff.objects.get(staff_code="EMP-QUANG-HUNG")
        self._complete(response.data["data"]["id"], quang)
        self.assertEqual(stock_of("JAGER-700", "WH-HUNG-LE"),
                         Decimal("1"))
        self.assertEqual(stock_of("JAGER-700", "WH-QUANG-HUNG"),
                         Decimal("3"))

    def test_order_cancel_restocks_and_reopen_deducts(self):
        add_stock(self.variant700, "10")
        created = self.anon.post(
            "/api/orders/", order_payload(self.variant700.id),
            format="json")
        order_id = created.data["data"]["id"]
        self.assertEqual(stock_of("JAGER-700"), Decimal("10"))
        hung = Staff.objects.get(staff_code="EMP-HUNG-LE")
        self._complete(order_id, hung)
        self.assertEqual(stock_of("JAGER-700"), Decimal("8"))
        cancelled = self.client.patch(
            f"/api/admin/orders/{order_id}/",
            {"status_code": "CANCELLED"}, format="json")
        self.assertEqual(cancelled.status_code, 200, cancelled.data)
        self.assertEqual(stock_of("JAGER-700"), Decimal("10"))
        # Reopening does not deduct; completing again does.
        reopened = self.client.patch(
            f"/api/admin/orders/{order_id}/",
            {"status_code": "CONFIRMED"}, format="json")
        self.assertEqual(reopened.status_code, 200, reopened.data)
        self.assertEqual(stock_of("JAGER-700"), Decimal("10"))
        for code in ("PREPARING", "SHIPPING", "COMPLETED"):
            self.client.patch(f"/api/admin/orders/{order_id}/",
                              {"status_code": code}, format="json")
        self.assertEqual(stock_of("JAGER-700"), Decimal("8"))

    def test_purchase_and_transfer_bundle_expand_components(self):
        combo = variant("COMBO-1")
        purchase = self.client.post("/api/admin/purchases/", {
            "supplier_id": self.supplier.id,
            "warehouse_id": self.wh_hung.id,
            "items": [{"product_variant_id": combo.id, "quantity": "4",
                       "unit_cost": "300000"}],
        }, format="json")
        self.assertEqual(purchase.status_code, 201, purchase.data)
        self.assertEqual(stock_of("JAGER-700"), Decimal("4"))
        self.assertEqual(stock_of("ACC-LY-ROCK"), Decimal("4"))
        self.assertIsNone(stock_of("COMBO-1"))

        transfer = self.client.post("/api/admin/transfers/", {
            "source_warehouse_id": self.wh_hung.id,
            "destination_warehouse_id": self.wh_quang.id,
            "items": [{"product_variant_id": combo.id, "quantity": "1"}],
        }, format="json")
        self.assertEqual(transfer.status_code, 201, transfer.data)
        self.assertEqual(stock_of("JAGER-700", "WH-QUANG-HUNG"),
                         Decimal("1"))
        self.assertEqual(stock_of("ACC-LY-ROCK", "WH-HUNG-LE"),
                         Decimal("3"))

        adjustment = self.client.post(
            "/api/admin/inventory/adjustments/", {
                "warehouse_id": self.wh_hung.id,
                "items": [{"product_variant_id": combo.id,
                           "actual_quantity": "9"}],
            }, format="json")
        self.assertEqual(adjustment.status_code, 400, adjustment.data)


class PaginationFilterSortOverviewTests(TestCase):
    @classmethod
    def setUpTestData(cls):
        cls.variant700 = seed_and_price("400000")
        cls.user = make_staff_user("pagingadmin")
        cls.wh_hung = Warehouse.objects.get(warehouse_code="WH-HUNG-LE")
        cls.wh_quang = Warehouse.objects.get(
            warehouse_code="WH-QUANG-HUNG")
        cls.staff_hung = Staff.objects.get(staff_code="EMP-HUNG-LE")
        cls.staff_quang = Staff.objects.get(staff_code="EMP-QUANG-HUNG")
        cls.supplier = Supplier.objects.get(supplier_code="SUP0001")
        add_stock(cls.variant700, "100")
        add_stock(variant("JAGER-1000"), "2")  # low stock (alert 5)

    def setUp(self):
        self.client = APIClient()
        self.client.force_authenticate(self.user)
        self.anon = APIClient()

    def _order(self, phone, quantity=1, variant_id=None):
        payload = order_payload(variant_id or self.variant700.id,
                                customer_phone=phone)
        payload["items"][0]["quantity"] = quantity
        response = self.anon.post("/api/orders/", payload, format="json")
        self.assertEqual(response.status_code, 201, response.data)
        return response.data["data"]["id"]

    def test_orders_pagination_search_filter_sort(self):
        first = self._order("0901111111", quantity=1)
        second = self._order("0902222222", quantity=3)
        third = self._order("0903333333", quantity=2)
        Order.objects.filter(pk=first).update(
            order_date=timezone.now() - timezone.timedelta(days=10),
            sale_staff=self.staff_hung)
        Order.objects.filter(pk=second).update(
            sale_staff=self.staff_quang)
        self.client.patch(f"/api/admin/orders/{second}/",
                          {"status_code": "CONFIRMED"}, format="json")

        page = self.client.get(
            "/api/admin/orders/?page=1&page_size=2&sort=-order_total")
        self.assertEqual(page.status_code, 200, page.data)
        self.assertEqual(page.data["count"], 3)
        self.assertEqual(page.data["page"], 1)
        self.assertEqual(page.data["page_size"], 2)
        self.assertEqual(len(page.data["results"]), 2)
        self.assertEqual(page.data["results"], page.data["data"])
        self.assertEqual(page.data["pagination"]["total_records"], 3)
        self.assertEqual(page.data["results"][0]["id"], second)

        by_q = self.client.get("/api/admin/orders/?q=0901111111")
        self.assertEqual([r["id"] for r in by_q.data["results"]],
                         [first])
        by_status = self.client.get(
            "/api/admin/orders/?status=CONFIRMED")
        self.assertEqual([r["id"] for r in by_status.data["results"]],
                         [second])
        today = timezone.localdate().isoformat()
        by_date = self.client.get(
            f"/api/admin/orders/?date_from={today}&date_to={today}")
        self.assertEqual(by_date.data["count"], 2)
        by_staff = self.client.get(
            f"/api/admin/orders/?staff_id={self.staff_quang.id}")
        self.assertEqual([r["id"] for r in by_staff.data["results"]],
                         [second])
        by_staff_name = self.client.get(
            "/api/admin/orders/?person=Quang")
        self.assertEqual(by_staff_name.data["count"], 1)
        by_product = self.client.get(
            f"/api/admin/orders/?product_id="
            f"{self.variant700.product_id}")
        self.assertEqual(by_product.data["count"], 3)
        bad_sort = self.client.get("/api/admin/orders/?sort=password")
        self.assertEqual(bad_sort.status_code, 400)
        capped = self.client.get("/api/admin/orders/?page_size=500")
        self.assertEqual(capped.data["page_size"], 100)
        self.assertIn(third, [r["id"] for r in
                              self.client.get(
                                  "/api/admin/orders/?page_size=100")
                              .data["results"]])

    def test_purchases_transfers_inventory_products_filters(self):
        purchase = self.client.post("/api/admin/purchases/", {
            "supplier_id": self.supplier.id,
            "warehouse_id": self.wh_hung.id,
            "batch_code": "DOT-PAGE-1",
            "items": [{"product_variant_id": self.variant700.id,
                       "quantity": "5", "unit_cost": "300000"}],
        }, format="json")
        self.assertEqual(purchase.status_code, 201, purchase.data)
        transfer = self.client.post("/api/admin/transfers/", {
            "from_staff_id": self.staff_hung.id,
            "to_staff_id": self.staff_quang.id,
            "items": [{"product_variant_id": self.variant700.id,
                       "quantity": "2"}],
        }, format="json")
        self.assertEqual(transfer.status_code, 201, transfer.data)

        purchases = self.client.get(
            "/api/admin/purchases/?q=DOT-PAGE-1&status=RECEIVED"
            f"&staff_id={self.user.staff_id}&sort=-total_amount")
        self.assertEqual(purchases.data["count"], 1)
        self.assertEqual(purchases.data["results"][0]["batch_code"],
                         "DOT-PAGE-1")

        transfers = self.client.get(
            f"/api/admin/transfers/?person_id={self.staff_quang.id}"
            "&q=JAGER-700&sort=-transfer_date")
        self.assertEqual(transfers.data["count"], 1)
        transfers_from = self.client.get(
            f"/api/admin/transfers/?from_staff_id={self.staff_hung.id}")
        self.assertEqual(transfers_from.data["count"], 1)

        inventory = self.client.get(
            "/api/admin/inventory/?q=JAGER-1000&low_stock=true"
            f"&staff_id={self.staff_hung.id}&sort=quantity")
        self.assertEqual(inventory.data["count"], 1)
        row = inventory.data["results"][0]
        self.assertEqual(row["sku"], "JAGER-1000")
        self.assertTrue(row["is_low_stock"])
        self.assertEqual(row["staff_name"], "Hùng Lê")
        # Bundles excluded from inventory by default.
        all_inventory = self.client.get(
            "/api/admin/inventory/?page_size=100")
        self.assertFalse(any(r["is_bundle"]
                             for r in all_inventory.data["results"]))

        products = self.client.get(
            "/api/admin/products/?is_bundle=true&category=combo"
            "&sort=name&page_size=100")
        self.assertEqual(products.data["count"], 6)
        by_price = self.client.get(
            "/api/admin/products/?sort=-price&page_size=5")
        prices = [Decimal(p["price"]) for p in by_price.data["results"]]
        self.assertEqual(prices, sorted(prices, reverse=True))

    def test_overview_counts_revenue_low_stock(self):
        self._order("0904444444", quantity=2)  # 800,000 revenue
        response = self.client.get("/api/admin/overview/")
        self.assertEqual(response.status_code, 200, response.data)
        data = response.data["data"]
        self.assertEqual(data["counts"]["orders_total"], 1)
        self.assertEqual(data["counts"]["orders_new"], 1)
        self.assertEqual(data["counts"]["bundles_total"], 17)
        self.assertGreaterEqual(data["counts"]["low_stock_count"], 1)
        self.assertEqual(
            Decimal(data["revenue"]["today"]["revenue"]),
            Decimal("800000"))
        self.assertEqual(
            Decimal(data["revenue"]["this_month"]["revenue"]),
            Decimal("800000"))
        low_skus = {row["sku"] for row in data["low_stock"]}
        self.assertIn("JAGER-1000", low_skus)
        self.assertTrue(data["inventory"]["warehouses"])
        self.assertIn("money_bag", data)
        self.assertEqual(len(data["recent_orders"]), 1)

        today = timezone.localdate().isoformat()
        ranged = self.client.get(
            f"/api/admin/overview/?date_from={today}&date_to={today}")
        self.assertEqual(
            Decimal(ranged.data["data"]["revenue"]["range"]["revenue"]),
            Decimal("800000"))
        anon = APIClient().get("/api/admin/overview/")
        self.assertIn(anon.status_code, (401, 403))
        dashboard = self.client.get("/api/admin/dashboard/")
        self.assertEqual(dashboard.status_code, 200)


class BundleMigrationBackfillTests(TestCase):
    @classmethod
    def setUpTestData(cls):
        seed_and_price()

    def test_backfill_marks_legacy_combo_and_clears_zero_stock(self):
        import importlib

        from django.apps import apps as django_apps

        combo = Product.objects.get(code="COMBO-1")
        combo_variant = variant("COMBO-1")
        Product.objects.filter(pk=combo.pk).update(is_bundle=False)
        ProductVariant.objects.filter(pk=combo_variant.pk).update(
            is_track_inventory=True)
        warehouse = Warehouse.objects.get(warehouse_code="WH-HUNG-LE")
        WarehouseInventory.objects.create(
            warehouse=warehouse, product_variant=combo_variant,
            quantity=Decimal("0"))
        module = importlib.import_module(
            "apps.catalog.migrations.0004_product_is_bundle")
        module.backfill_bundles(django_apps, None)
        combo.refresh_from_db()
        combo_variant.refresh_from_db()
        self.assertTrue(combo.is_bundle)
        self.assertFalse(combo_variant.is_track_inventory)
        self.assertFalse(WarehouseInventory.objects.filter(
            product_variant=combo_variant).exists())
