from decimal import Decimal

from django.core import mail
from django.test import TestCase, override_settings
from rest_framework.test import APIClient

from apps.customer.models import Customer
from apps.inventory.models import InventoryTransactionItem
from apps.orders.models import Order
from apps.purchase.models import Supplier
from apps.warehouse.models import Warehouse, WarehouseInventory
from tests.helpers import (
    add_stock, make_staff_user, order_payload, seed_and_price,
)


@override_settings(
    EMAIL_BACKEND="django.core.mail.backends.locmem.EmailBackend",
    ORDER_NOTIFICATION_EMAILS=["orders@example.com"],
)
class PublicOrderTests(TestCase):
    @classmethod
    def setUpTestData(cls):
        cls.variant = seed_and_price("500000")
        add_stock(cls.variant, "100")

    def setUp(self):
        self.client = APIClient()

    def test_order_created_with_server_side_price(self):
        payload = order_payload(self.variant.id)
        # Tampered client prices/totals must be ignored.
        payload["items"][0]["unit_price"] = "1"
        payload["items"][0]["subtotal"] = "2"
        payload["order_total"] = "2"
        payload["shipping_fee"] = "999999"
        response = self.client.post("/api/orders/", payload, format="json")
        self.assertEqual(response.status_code, 201, response.data)
        data = response.data["data"]
        self.assertEqual(data["status_code"], "NEW")
        self.assertEqual(data["source_code"], "WEBSITE")
        self.assertEqual(Decimal(data["order_total"]), Decimal("1000000"))
        self.assertEqual(Decimal(data["items"][0]["unit_price"]),
                         Decimal("500000"))
        self.assertEqual(Customer.objects.filter(phone="0901234567").count(), 1)
        self.assertEqual(len(mail.outbox), 1)
        self.assertIn(data["order_no"], mail.outbox[0].subject)

    def test_customer_reused_by_phone(self):
        self.client.post("/api/orders/", order_payload(self.variant.id),
                         format="json")
        self.client.post(
            "/api/orders/",
            order_payload(self.variant.id, customer_name="Ten Khac"),
            format="json")
        self.assertEqual(Customer.objects.count(), 1)
        self.assertEqual(Order.objects.count(), 2)
        customer = Customer.objects.get()
        # Cached totals count completed orders only.
        self.assertEqual(customer.total_orders, 0)
        self.assertEqual(customer.orders.count(), 2)

    def test_honeypot_rejected(self):
        payload = order_payload(self.variant.id, website="http://spam.example")
        response = self.client.post("/api/orders/", payload, format="json")
        self.assertEqual(response.status_code, 400)
        self.assertEqual(Order.objects.count(), 0)

    def test_invalid_phone_and_unavailable_variant_rejected(self):
        response = self.client.post(
            "/api/orders/",
            order_payload(self.variant.id, customer_phone="abc"),
            format="json")
        self.assertEqual(response.status_code, 400)
        response = self.client.post(
            "/api/orders/", order_payload(999999), format="json")
        self.assertEqual(response.status_code, 400)
        self.assertEqual(Order.objects.count(), 0)


class AdminOperationsTests(TestCase):
    @classmethod
    def setUpTestData(cls):
        cls.variant = seed_and_price("500000")
        cls.user = make_staff_user()
        cls.warehouse = Warehouse.objects.get(warehouse_code="WH-HUNG-LE")
        cls.supplier = Supplier.objects.get(supplier_code="SUP0001")

    def setUp(self):
        self.client = APIClient()
        self.client.force_authenticate(self.user)

    def _stock(self):
        return WarehouseInventory.objects.get(
            warehouse=self.warehouse, product_variant=self.variant).quantity

    def test_admin_endpoints_require_auth(self):
        anon = APIClient()
        for url in ("/api/admin/orders/", "/api/admin/inventory/",
                    "/api/admin/reports/sales/"):
            self.assertIn(anon.get(url).status_code, (401, 403), url)

    def test_purchase_increases_stock_and_writes_ledger(self):
        self.assertEqual(self._stock(), Decimal("0"))
        response = self.client.post("/api/admin/purchases/", {
            "supplier_id": self.supplier.id,
            "warehouse_id": self.warehouse.id,
            "items": [{"product_variant_id": self.variant.id,
                       "quantity": "10", "unit_cost": "300000"}],
        }, format="json")
        self.assertEqual(response.status_code, 201, response.data)
        self.assertEqual(Decimal(response.data["data"]["total_amount"]),
                         Decimal("3000000"))
        self.assertEqual(self._stock(), Decimal("10"))
        ledger = InventoryTransactionItem.objects.get()
        self.assertEqual(ledger.inventory_movement.code, "IN")
        self.assertEqual(ledger.quantity, Decimal("10"))
        self.assertEqual(ledger.inventory_transaction.reference_type,
                         "PURCHASE")

    def test_adjustment_sets_actual_quantity_and_writes_ledger(self):
        self.client.post("/api/admin/purchases/", {
            "supplier_id": self.supplier.id,
            "warehouse_id": self.warehouse.id,
            "items": [{"product_variant_id": self.variant.id,
                       "quantity": "10", "unit_cost": "300000"}],
        }, format="json")
        response = self.client.post("/api/admin/inventory/adjustments/", {
            "warehouse_id": self.warehouse.id,
            "reason_code": "STOCKTAKE",
            "items": [{"product_variant_id": self.variant.id,
                       "actual_quantity": "7"}],
        }, format="json")
        self.assertEqual(response.status_code, 201, response.data)
        item = response.data["data"]["items"][0]
        self.assertEqual(Decimal(item["system_quantity"]), Decimal("10"))
        self.assertEqual(Decimal(item["adjustment_quantity"]), Decimal("-3"))
        self.assertEqual(self._stock(), Decimal("7"))
        out = InventoryTransactionItem.objects.filter(
            inventory_movement__code="OUT").get()
        self.assertEqual(out.quantity, Decimal("3"))

    def test_admin_order_status_and_note_update(self):
        add_stock(self.variant, "10")
        anon = APIClient()
        created = anon.post("/api/orders/", order_payload(self.variant.id),
                            format="json")
        order_id = created.data["data"]["id"]
        response = self.client.patch(f"/api/admin/orders/{order_id}/", {
            "status_code": "CONFIRMED", "internal_note": "Da goi khach",
        }, format="json")
        self.assertEqual(response.status_code, 200, response.data)
        self.assertEqual(response.data["data"]["status_code"], "CONFIRMED")
        self.assertEqual(response.data["data"]["internal_note"], "Da goi khach")
        listing = self.client.get("/api/admin/orders/?status=CONFIRMED")
        self.assertEqual(len(listing.data["data"]), 1)

    def test_sales_report_day_and_month(self):
        add_stock(self.variant, "10")
        anon = APIClient()
        anon.post("/api/orders/", order_payload(self.variant.id),
                  format="json")
        for period in ("day", "month"):
            response = self.client.get(
                f"/api/admin/reports/sales/?period={period}")
            self.assertEqual(response.status_code, 200, response.data)
            data = response.data["data"]
            self.assertEqual(data["totals"]["orders_count"], 1)
            self.assertEqual(Decimal(data["totals"]["order_total"]),
                             Decimal("1000000"))
            self.assertEqual(data["by_product"][0]["sku"], "JAGER-700")
            self.assertEqual(
                Decimal(data["by_product"][0]["quantity_sold"]),
                Decimal("2"))
        bad = self.client.get("/api/admin/reports/sales/?period=year")
        self.assertEqual(bad.status_code, 400)

    def test_inventory_list(self):
        response = self.client.get("/api/admin/inventory/?page_size=100")
        self.assertEqual(response.status_code, 200)
        skus = {row["sku"] for row in response.data["data"]}
        self.assertIn("JAGER-700", skus)
