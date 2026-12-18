"""Regressions: PostgreSQL FOR UPDATE outer-join 500 on order PATCH,
purchase-create 400 from the exact admin UI payload, transfer
single-line payload, current đợt, shipping excluded from revenue,
and order invoice data."""

import re
from decimal import Decimal
from pathlib import Path

from django.test import SimpleTestCase
from rest_framework.test import APITestCase

from apps.orders.models import Order
from apps.purchase.models import Purchase
from apps.warehouse.models import Warehouse, WarehouseInventory
from tests.helpers import add_stock, make_staff_user, seed_and_price


class SelectForUpdateAuditTests(SimpleTestCase):
    def test_no_for_update_over_select_related_without_of_self(self):
        api_dir = Path(__file__).resolve().parent.parent / "api"
        offenders = []
        for path in api_dir.glob("*.py"):
            text = path.read_text()
            for match in re.finditer(
                    r"select_for_update\(([^)]*)\)\s*(?:\\\n\s*)?"
                    r"\.select_related", text):
                if 'of=(' not in match.group(1):
                    offenders.append(f"{path.name}: {match.group(0)}")
        self.assertEqual(offenders, [])


class AdminApiRegressionTests(APITestCase):
    def setUp(self):
        self.variant = seed_and_price()
        self.user = make_staff_user("admin-regression")
        self.client.force_authenticate(self.user)
        add_stock(self.variant, "50")

    def _create_order(self, **extra):
        payload = {
            "source_code": "STORE",
            "customer_name": "Khách Test",
            "customer_phone": "0901234567",
            "shipping_address": "Biên Hòa",
            "batch_code": "7",
            "shipping_fee": 30000,
            "items": [{"product_variant_id": self.variant.id,
                       "quantity": 1, "unit_price": 500000}],
        }
        payload.update(extra)
        response = self.client.post("/api/admin/orders/", payload,
                                    format="json")
        self.assertEqual(response.status_code, 201, response.data)
        return response.data["data"]

    def test_order_status_patch_and_invoice_and_totals(self):
        order = self._create_order()
        self.assertEqual(Decimal(order["product_total"]), Decimal("500000"))
        self.assertEqual(Decimal(order["shipping_fee"]), Decimal("30000"))
        self.assertEqual(Decimal(order["order_total"]), Decimal("530000"))
        # Exact transition payload the admin UI sends.
        response = self.client.patch(
            f"/api/admin/orders/{order['id']}/",
            {"status_code": "CONFIRMED", "status": "CONFIRMED"},
            format="json")
        self.assertEqual(response.status_code, 200, response.data)

        invoice = self.client.get(f"/api/admin/orders/{order['id']}/invoice/")
        self.assertEqual(invoice.status_code, 200, invoice.data)
        data = invoice.data["data"]
        self.assertEqual(data["shop"]["name"], "HoLe The Spirits")
        self.assertEqual(data["customer"]["name"], "Khách Test")
        self.assertEqual(len(data["items"]), 1)
        self.assertEqual(Decimal(data["product_total"]), Decimal("500000"))
        self.assertEqual(Decimal(data["shipping_fee"]), Decimal("30000"))
        self.assertEqual(Decimal(data["order_total"]), Decimal("530000"))

    def test_purchase_with_exact_admin_ui_payload(self):
        warehouse = Warehouse.objects.get(warehouse_code="WH-HUNG-LE")
        before = WarehouseInventory.objects.get(
            warehouse=warehouse, product_variant=self.variant).quantity
        # No supplier_id, optional supplier_name, imported_by_name,
        # purchase_batch + order-level discount: the real UI payload.
        response = self.client.post("/api/admin/purchases/", {
            "supplier_name": "Nhà cung cấp Test",
            "warehouse_id": warehouse.id,
            "warehouse_name": "Hùng Lê",
            "batch_code": "7", "purchase_batch": "7",
            "discount_amount": 10000,
            "imported_by_name": "Hùng Lê",
            "items": [{"product_variant_id": self.variant.id,
                       "quantity": 2, "unit_cost": 300000}],
        }, format="json")
        self.assertEqual(response.status_code, 201, response.data)
        purchase = Purchase.objects.get()
        self.assertEqual(purchase.batch_code, "7")
        self.assertEqual(purchase.total_amount, Decimal("590000"))
        after = WarehouseInventory.objects.get(
            warehouse=warehouse, product_variant=self.variant).quantity
        self.assertEqual(after - before, Decimal("2"))

        # Supplier omitted entirely must also work.
        response = self.client.post("/api/admin/purchases/", {
            "warehouse_id": warehouse.id,
            "items": [{"product_variant_id": self.variant.id,
                       "quantity": 1, "unit_cost": 300000}],
        }, format="json")
        self.assertEqual(response.status_code, 201, response.data)

    def test_transfer_single_line_ui_payload(self):
        warehouses = list(Warehouse.objects.filter(
            is_active=True, deleted_at__isnull=True).order_by("id")[:2])
        self.assertGreaterEqual(len(warehouses), 2)
        response = self.client.post("/api/admin/transfers/", {
            "from_warehouse_id": warehouses[0].id,
            "to_warehouse_id": warehouses[1].id,
            "from_staff_name": "A", "to_staff_name": "B",
            "product_variant_id": self.variant.id, "quantity": 1,
        }, format="json")
        self.assertEqual(response.status_code, 201, response.data)

    def test_current_batch_and_settlement_excludes_shipping(self):
        order = self._create_order(batch_code="9")
        Order.objects.filter(pk=order["id"]).update(
            order_status_id=Order.objects.get(pk=order["id"])
            .order_status_id)
        # Complete via workflow needs delivery staff; set status
        # directly for settlement math only.
        from apps.orders.models import OrderStatus
        completed, _ = OrderStatus.objects.get_or_create(
            code="COMPLETED", defaults={"name": "Hoàn thành"})
        Order.objects.filter(pk=order["id"]).update(
            order_status=completed)
        self.client.post("/api/admin/purchases/", {
            "warehouse_id": Warehouse.objects.get(
                warehouse_code="WH-HUNG-LE").id,
            "batch_code": "12",
            "items": [{"product_variant_id": self.variant.id,
                       "quantity": 1, "unit_cost": 300000}],
        }, format="json")

        batches = self.client.get("/api/admin/orders/batches/")
        self.assertEqual(batches.status_code, 200, batches.data)
        self.assertEqual(batches.data["current_batch_code"], "12")

        settlement = self.client.get(
            "/api/admin/reports/batch-settlement/?batch_code=9"
            "&purchase_batch_code=12")
        self.assertEqual(settlement.status_code, 200, settlement.data)
        data = settlement.data["data"]
        # Purchase đợt is forced to sale đợt; shipping not revenue.
        self.assertEqual(data["purchase_batch_code"], "9")
        self.assertEqual(Decimal(data["totals"]["revenue"]),
                         Decimal("500000"))
        self.assertEqual(Decimal(data["totals"]["shipping_total"]),
                         Decimal("30000"))
        self.assertEqual(Decimal(data["totals"]["order_total"]),
                         Decimal("530000"))
