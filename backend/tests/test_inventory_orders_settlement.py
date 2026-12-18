"""Inventory matrix/history, order workflow (deduct on COMPLETED),
admin offline orders, batch settlement, legacy migration backfill."""

import importlib
from decimal import Decimal

from django.apps import apps as django_apps
from django.test import TestCase
from django.utils import timezone
from rest_framework.test import APIClient

from apps.catalog.models import ProductVariant
from apps.customer.models import Customer
from apps.inventory.models import InventoryTransactionItem
from apps.orders.models import Order, OrderSource, OrderStatus
from apps.purchase.models import Supplier
from apps.staff.models import Staff, StaffPosition, StaffStatus, StaffType
from apps.warehouse.models import Warehouse, WarehouseInventory
from tests.helpers import add_stock, order_payload, seed_and_price


def variant(sku):
    return ProductVariant.objects.get(sku=sku)


def stock_of(sku, warehouse_code="WH-HUNG-LE"):
    row = WarehouseInventory.objects.filter(
        warehouse__warehouse_code=warehouse_code,
        product_variant__sku=sku).first()
    return row.quantity if row else None


class WorkflowBase(TestCase):
    @classmethod
    def setUpTestData(cls):
        cls.variant700 = seed_and_price("400000")
        cls.staff = {s.staff_code: s for s in Staff.objects.all()}
        # Login account linked to a seeded partner (as in production),
        # so settlement divides profit among the 3 active staff.
        from django.contrib.auth import get_user_model
        cls.user = get_user_model().objects.create_user(
            username="opsadmin", password="x",
            staff=cls.staff["EMP-HUNG-LE"])
        cls.hung = cls.staff["EMP-HUNG-LE"]
        cls.quang = cls.staff["EMP-QUANG-HUNG"]
        cls.phat = cls.staff["EMP-TIEN-PHAT"]
        cls.wh_hung = Warehouse.objects.get(warehouse_code="WH-HUNG-LE")
        cls.wh_quang = Warehouse.objects.get(
            warehouse_code="WH-QUANG-HUNG")
        cls.wh_phat = Warehouse.objects.get(warehouse_code="WH-TIEN-PHAT")
        cls.supplier = Supplier.objects.get(supplier_code="SUP0001")

    def setUp(self):
        self.client = APIClient()
        self.client.force_authenticate(self.user)
        self.anon = APIClient()
        self._phone = 0

    def create_order(self, items=None, **overrides):
        self._phone += 1
        payload = {
            "customer_name": "Khach Offline",
            "customer_phone": f"09100000{self._phone:02d}",
            "shipping_address": "Bien Hoa",
            "items": items or [{
                "product_variant_id": self.variant700.id, "quantity": 1}],
        }
        payload.update(overrides)
        response = self.client.post("/api/admin/orders/", payload,
                                    format="json")
        self.assertEqual(response.status_code, 201, response.data)
        return response.data["data"]

    def patch(self, order_id, payload, expect=200):
        response = self.client.patch(f"/api/admin/orders/{order_id}/",
                                     payload, format="json")
        self.assertEqual(response.status_code, expect, response.data)
        return response

    def walk(self, order_id, *codes):
        data = None
        for code in codes:
            data = self.patch(order_id, {"status_code": code}).data["data"]
        return data

    def complete(self, order_id, from_code="NEW"):
        flow = ["NEW", "CONFIRMED", "PREPARING", "SHIPPING", "COMPLETED"]
        return self.walk(order_id, *flow[flow.index(from_code) + 1:])


class PublicAndAdminCreateTests(WorkflowBase):
    def test_public_order_does_not_deduct_or_check_stock(self):
        add_stock(self.variant700, "1")  # order needs 2
        response = self.anon.post(
            "/api/orders/", order_payload(self.variant700.id), format="json")
        self.assertEqual(response.status_code, 201, response.data)
        data = response.data["data"]
        self.assertEqual(data["status_code"], "NEW")
        self.assertEqual(data["status_name"], "Mới")
        self.assertEqual(data["source_code"], "WEBSITE")
        self.assertEqual(data["allowed_transitions"],
                         ["CONFIRMED", "CANCELLED"])
        self.assertIsNone(data["completed_at"])
        self.assertIsNone(data["stock_deducted_at"])
        self.assertNotIn("flags", data)
        self.assertNotIn("is_delivered", data)
        self.assertNotIn("is_cash_remitted", data)
        self.assertEqual(stock_of("JAGER-700"), Decimal("1"))
        self.assertFalse(InventoryTransactionItem.objects.filter(
            inventory_transaction__reference_type="ORDER").exists())

    def test_admin_create_offline_order_no_deduction(self):
        add_stock(self.variant700, "10")
        data = self.create_order(
            items=[{"product_variant_id": self.variant700.id,
                    "quantity": 2, "unit_price": "350000",
                    "discount_amount": "50000"}],
            source_code="OFFLINE", status_code="CONFIRMED",
            batch_code="22", sale_staff_id=self.hung.id,
            delivery_staff_id=self.quang.id,
            cash_holder_id=self.phat.id,
            discount_amount="100000", shipping_fee="30000",
            internal_note="Khach quen")
        self.assertEqual(data["source_code"], "STORE")
        self.assertEqual(data["status_code"], "CONFIRMED")
        self.assertEqual(data["batch_code"], "22")
        self.assertEqual(data["sale_staff_name"], "Hùng Lê")
        self.assertEqual(data["delivery_staff_name"], "Quang Hùng")
        self.assertEqual(data["cash_collector_staff_id"], self.phat.id)
        self.assertEqual(data["cash_collector_staff_name"], "Tiến Phát")
        # 2x350k - 50k line - 100k order + 30k shipping
        self.assertEqual(Decimal(data["product_subtotal"]),
                         Decimal("700000"))
        self.assertEqual(Decimal(data["product_total"]), Decimal("550000"))
        self.assertEqual(Decimal(data["order_total"]), Decimal("580000"))
        self.assertEqual(stock_of("JAGER-700"), Decimal("10"))

        listing = self.client.get(
            "/api/admin/orders/?batch_code=22&source=STORE"
            f"&delivery_staff_id={self.quang.id}")
        self.assertEqual(listing.data["count"], 1)

    def test_admin_create_validation(self):
        for payload, field in (
                ({"status_code": "COMPLETED"}, "status_code"),
                ({"items": [{"product_variant_id": 999999,
                             "quantity": 1}]}, "items"),
                ({"delivery_staff_id": 999999}, "delivery_staff_id"),
                ({"source_code": "NOWHERE"}, "source_code"),
                ({"discount_amount": "99999999"}, "discount_amount")):
            self._phone += 1
            body = {
                "customer_name": "A",
                "customer_phone": f"09200000{self._phone:02d}",
                "items": [{"product_variant_id": self.variant700.id,
                           "quantity": 1}],
            }
            body.update(payload)
            response = self.client.post("/api/admin/orders/", body,
                                        format="json")
            self.assertEqual(response.status_code, 400, response.data)
            self.assertIn(field, response.data["errors"])
        self.assertEqual(Order.objects.count(), 0)


class OrderWorkflowTests(WorkflowBase):
    def test_deduct_only_on_completed_from_delivery_warehouse(self):
        add_stock(self.variant700, "10", "WH-HUNG-LE")
        add_stock(self.variant700, "10", "WH-QUANG-HUNG")
        order = self.create_order(
            items=[{"product_variant_id": self.variant700.id,
                    "quantity": 2}],
            delivery_staff_id=self.quang.id)
        oid = order["id"]
        # Invalid jumps leave the order untouched.
        self.patch(oid, {"status_code": "SHIPPING"}, expect=400)
        self.patch(oid, {"status_code": "COMPLETED"}, expect=400)
        self.patch(oid, {"status_code": "DELIVERED"}, expect=400)
        data = self.walk(oid, "CONFIRMED", "PREPARING", "SHIPPING")
        self.assertEqual(data["allowed_transitions"],
                         ["COMPLETED", "PREPARING", "CANCELLED"])
        self.assertEqual(stock_of("JAGER-700", "WH-QUANG-HUNG"),
                         Decimal("10"))
        self.patch(oid, {"status_code": "CONFIRMED"}, expect=400)

        data = self.walk(oid, "COMPLETED")
        self.assertIsNotNone(data["completed_at"])
        self.assertIsNotNone(data["stock_deducted_at"])
        self.assertEqual(data["stock_deducted_warehouse_id"],
                         self.wh_quang.id)
        self.assertEqual(stock_of("JAGER-700", "WH-QUANG-HUNG"),
                         Decimal("8"))
        self.assertEqual(stock_of("JAGER-700", "WH-HUNG-LE"),
                         Decimal("10"))
        # Idempotent: completing again does not deduct twice.
        self.walk(oid, "COMPLETED")
        self.assertEqual(stock_of("JAGER-700", "WH-QUANG-HUNG"),
                         Decimal("8"))
        # Completed: stock-affecting edits rejected, customer editable.
        self.patch(oid, {"items": [{
            "product_variant_id": self.variant700.id, "quantity": 5}]},
            expect=400)
        self.patch(oid, {"delivery_staff_id": self.hung.id}, expect=400)
        self.patch(oid, {"shipping_fee": "10000"}, expect=400)
        data = self.patch(oid, {"customer_name": "Ten Moi",
                                "batch_code": "23"}).data["data"]
        self.assertEqual(data["customer_name"], "Ten Moi")
        self.assertEqual(data["batch_code"], "23")
        self.patch(oid, {"status_code": "NEW"}, expect=400)

        # Back to SHIPPING restocks exactly; completing deducts again.
        data = self.walk(oid, "SHIPPING")
        self.assertIsNone(data["completed_at"])
        self.assertIsNone(data["stock_deducted_at"])
        self.assertEqual(stock_of("JAGER-700", "WH-QUANG-HUNG"),
                         Decimal("10"))
        self.walk(oid, "COMPLETED")
        self.assertEqual(stock_of("JAGER-700", "WH-QUANG-HUNG"),
                         Decimal("8"))
        # Cancelling a completed order restocks; reopening does not
        # deduct; completing after reopening deducts once more.
        self.walk(oid, "CANCELLED")
        self.assertEqual(stock_of("JAGER-700", "WH-QUANG-HUNG"),
                         Decimal("10"))
        self.patch(oid, {"status_code": "PREPARING"}, expect=400)
        self.walk(oid, "CONFIRMED")
        self.assertEqual(stock_of("JAGER-700", "WH-QUANG-HUNG"),
                         Decimal("10"))
        self.complete(oid, from_code="CONFIRMED")
        self.assertEqual(stock_of("JAGER-700", "WH-QUANG-HUNG"),
                         Decimal("8"))

    def test_complete_requires_delivery_staff_and_warehouse_stock(self):
        add_stock(self.variant700, "10", "WH-HUNG-LE")
        add_stock(self.variant700, "1", "WH-QUANG-HUNG")
        order = self.create_order(
            items=[{"product_variant_id": self.variant700.id,
                    "quantity": 2}])
        oid = order["id"]
        self.walk(oid, "CONFIRMED", "PREPARING", "SHIPPING")
        response = self.patch(oid, {"status_code": "COMPLETED"},
                              expect=400)
        self.assertIn("delivery_staff_id", response.data["errors"])
        self.assertEqual(Order.objects.get(pk=oid).order_status.code,
                         "SHIPPING")
        # Enough stock overall, but not in the delivery warehouse.
        self.patch(oid, {"delivery_staff_id": self.quang.id})
        response = self.patch(oid, {"status_code": "COMPLETED"},
                              expect=400)
        detail = response.data["errors"]["insufficient_stock"][0]
        self.assertEqual(detail["warehouse_code"], "WH-QUANG-HUNG")
        self.assertEqual(Order.objects.get(pk=oid).order_status.code,
                         "SHIPPING")
        self.assertEqual(stock_of("JAGER-700", "WH-QUANG-HUNG"),
                         Decimal("1"))
        # Delivery staff without any warehouse.
        orphan = Staff.objects.create(
            staff_code="EMP-ORPHAN", full_name="Khong Kho",
            staff_position=StaffPosition.objects.get(code="DELIVERY"),
            staff_type=StaffType.objects.get(code="FULLTIME"),
            staff_status=StaffStatus.objects.get(code="ACTIVE"))
        self.patch(oid, {"delivery_staff_id": orphan.id})
        response = self.patch(oid, {"status_code": "COMPLETED"},
                              expect=400)
        self.assertIn("delivery_staff_id", response.data["errors"])
        # Fix the warehouse stock and it completes.
        add_stock(self.variant700, "5", "WH-QUANG-HUNG")
        self.patch(oid, {"delivery_staff_id": self.quang.id})
        self.walk(oid, "COMPLETED")
        self.assertEqual(stock_of("JAGER-700", "WH-QUANG-HUNG"),
                         Decimal("3"))

    def test_bundle_completion_expands_components(self):
        add_stock(variant("JAGER-700"), "5")
        add_stock(variant("ACC-LY-ROCK"), "3")
        order = self.create_order(
            items=[{"product_variant_id": variant("COMBO-1").id,
                    "quantity": 2}],
            delivery_staff_id=self.hung.id, status_code="CONFIRMED")
        self.assertEqual(stock_of("JAGER-700"), Decimal("5"))
        self.complete(order["id"], from_code="CONFIRMED")
        self.assertEqual(stock_of("JAGER-700"), Decimal("3"))
        self.assertEqual(stock_of("ACC-LY-ROCK"), Decimal("1"))
        self.assertIsNone(stock_of("COMBO-1"))

    def test_edit_items_and_fields_before_completed(self):
        add_stock(self.variant700, "10")
        add_stock(variant("JAGER-1000"), "10")
        order = self.create_order(status_code="CONFIRMED")
        oid = order["id"]
        data = self.patch(oid, {
            "items": [{"product_variant_id": variant("JAGER-1000").id,
                       "quantity": 1, "unit_price": "500000"}],
            "customer_phone": "0933333333",
            "shipping_address": "Dia chi moi",
            "batch_code": "24", "sale_staff_id": self.phat.id,
            "delivery_staff_id": self.hung.id,
            "cash_collector_staff_id": self.quang.id,
            "discount_amount": "50000", "shipping_fee": "20000",
            "note": "Ghi chu",
        }).data["data"]
        self.assertEqual(len(data["items"]), 1)
        self.assertEqual(data["items"][0]["sku_snapshot"], "JAGER-1000")
        self.assertEqual(Decimal(data["order_total"]), Decimal("470000"))
        self.assertEqual(data["customer_phone"], "0933333333")
        self.assertEqual(data["batch_code"], "24")
        self.assertEqual(data["internal_note"], "Ghi chu")
        # No points before completion.
        self.assertEqual(data["points_earned"], 0)
        self.assertEqual(Customer.objects.get().loyalty_points, 0)
        # On completion points follow product_total (500k - 50k
        # discount = 450k -> 45 points; shipping excluded).
        completed = self.complete(oid, from_code="CONFIRMED")
        self.assertEqual(completed["points_earned"], 45)
        self.assertEqual(Customer.objects.get().loyalty_points, 45)
        # Cancelling reverses; reopening does not re-credit until
        # the order completes again.
        self.walk(oid, "CANCELLED")
        self.assertEqual(Customer.objects.get().loyalty_points, 0)
        self.walk(oid, "NEW")
        self.assertEqual(Customer.objects.get().loyalty_points, 0)

    def test_legacy_deducted_order_not_double_deducted(self):
        # Legacy order: stock already deducted at creation (10 -> 8),
        # stock_deducted_at backfilled from the ledger.
        add_stock(self.variant700, "8")
        order = self.create_order(
            items=[{"product_variant_id": self.variant700.id,
                    "quantity": 2}],
            delivery_staff_id=self.hung.id, status_code="CONFIRMED")
        Order.objects.filter(pk=order["id"]).update(
            stock_deducted_at=timezone.now(),
            stock_deducted_warehouse=self.wh_hung)
        self.complete(order["id"], from_code="CONFIRMED")
        self.assertEqual(stock_of("JAGER-700"), Decimal("8"))

    def test_staff_by_name_and_extra_fields_tolerated(self):
        data = self.create_order(
            delivery_staff_name="Quang Hùng",
            cash_holder_name="Tiến Phát",
            sales_staff_id=12345, discount="0")
        self.assertEqual(data["delivery_staff_id"], self.quang.id)
        self.assertEqual(data["cash_collector_staff_id"], self.phat.id)
        patched = self.patch(data["id"], {
            "status_code": "CONFIRMED", "status": "CONFIRMED"})
        self.assertEqual(patched.data["data"]["status_code"], "CONFIRMED")

    def test_same_patch_edit_and_complete_deducts_new_items(self):
        add_stock(self.variant700, "10")
        add_stock(variant("JAGER-1000"), "10")
        order = self.create_order(delivery_staff_id=self.hung.id)
        oid = order["id"]
        self.walk(oid, "CONFIRMED", "PREPARING", "SHIPPING")
        data = self.patch(oid, {
            "status_code": "COMPLETED",
            "items": [{"product_variant_id": variant("JAGER-1000").id,
                       "quantity": 3}],
        }).data["data"]
        self.assertEqual(data["status_code"], "COMPLETED")
        self.assertEqual(stock_of("JAGER-700"), Decimal("10"))
        self.assertEqual(stock_of("JAGER-1000"), Decimal("7"))
        # Leaving COMPLETED in the same PATCH as an item edit restocks
        # the old ledger first, then applies the edit.
        data = self.patch(oid, {
            "status_code": "SHIPPING",
            "items": [{"product_variant_id": self.variant700.id,
                       "quantity": 1}],
        }).data["data"]
        self.assertEqual(data["status_code"], "SHIPPING")
        self.assertEqual(stock_of("JAGER-1000"), Decimal("10"))
        self.assertEqual(data["items"][0]["sku_snapshot"], "JAGER-700")


class InventoryMatrixHistoryTests(WorkflowBase):
    def _matrix_row(self, sku, query=""):
        response = self.client.get(
            f"/api/admin/inventory/matrix/?q={sku}{query}")
        self.assertEqual(response.status_code, 200, response.data)
        rows = [r for r in response.data["results"] if r["sku"] == sku]
        self.assertEqual(len(rows), 1, response.data)
        return response, rows[0]

    def test_matrix_totals_preparing_unassigned_low_stock(self):
        self.variant700.stock_alert = 5
        self.variant700.save(update_fields=["stock_alert", "updated_at"])
        add_stock(self.variant700, "3", "WH-HUNG-LE")
        add_stock(self.variant700, "3", "WH-QUANG-HUNG")
        add_stock(self.variant700, "0", "WH-TIEN-PHAT")
        add_stock(variant("ACC-LY-ROCK"), "10")
        # CONFIRMED with delivery staff -> allocated to his warehouse.
        self.create_order(
            items=[{"product_variant_id": self.variant700.id,
                    "quantity": 2}],
            delivery_staff_id=self.hung.id, status_code="CONFIRMED")
        # CONFIRMED without delivery staff -> unassigned.
        self.create_order(
            items=[{"product_variant_id": self.variant700.id,
                    "quantity": 1}], status_code="CONFIRMED")
        # NEW does not count as preparing.
        self.create_order(
            items=[{"product_variant_id": self.variant700.id,
                    "quantity": 4}])
        # Bundle CONFIRMED expands to components (COMBO-1 = 700 + ly).
        self.create_order(
            items=[{"product_variant_id": variant("COMBO-1").id,
                    "quantity": 1}],
            delivery_staff_id=self.quang.id, status_code="CONFIRMED")

        response, row = self._matrix_row("JAGER-700")
        self.assertEqual(Decimal(row["total_quantity"]), Decimal("6"))
        # Preparing: 2 (Hung) + 1 (unassigned) + 1 (bundle, Quang).
        self.assertEqual(Decimal(row["preparing_quantity"]), Decimal("4"))
        self.assertEqual(Decimal(row["unassigned_preparing_quantity"]),
                         Decimal("1"))
        self.assertEqual(row["stock_alert"], 5)
        # Total 6 > alert 5: row not low even though each cell is.
        self.assertFalse(row["is_low_stock"])
        cells = {c["warehouse_code"]: c for c in row["warehouses"]}
        self.assertEqual(Decimal(cells["WH-HUNG-LE"]["quantity"]),
                         Decimal("3"))
        self.assertEqual(
            Decimal(cells["WH-HUNG-LE"]["preparing_quantity"]),
            Decimal("2"))
        self.assertEqual(
            Decimal(cells["WH-QUANG-HUNG"]["preparing_quantity"]),
            Decimal("1"))
        self.assertTrue(cells["WH-HUNG-LE"]["is_low_stock"])
        self.assertEqual(cells["WH-HUNG-LE"]["staff_name"], "Hùng Lê")
        self.assertEqual(len(response.data["warehouses"]), 3)
        # No prices anywhere in the matrix payload.
        self.assertNotIn("cost_price", str(row))
        self.assertNotIn("sale_price", str(row))

        _, ly = self._matrix_row("ACC-LY-ROCK")
        self.assertEqual(Decimal(ly["preparing_quantity"]), Decimal("1"))

        # Filters / sort / pagination.
        low = self.client.get(
            "/api/admin/inventory/matrix/?low_stock=true&page_size=100")
        self.assertNotIn("JAGER-700",
                         {r["sku"] for r in low.data["results"]})
        page = self.client.get(
            "/api/admin/inventory/matrix/?page=1&page_size=2"
            "&sort=-total_quantity")
        self.assertEqual(len(page.data["results"]), 2)
        self.assertGreater(page.data["count"], 2)
        totals = [Decimal(r["total_quantity"])
                  for r in page.data["results"]]
        self.assertEqual(totals, sorted(totals, reverse=True))
        bad = self.client.get("/api/admin/inventory/matrix/?sort=price")
        self.assertEqual(bad.status_code, 400)
        # Bundles have no matrix row.
        bundles = self.client.get(
            "/api/admin/inventory/matrix/?q=COMBO-1")
        self.assertEqual(bundles.data["count"], 0)

    def test_overview_low_stock_uses_variant_total(self):
        self.variant700.stock_alert = 5
        self.variant700.save(update_fields=["stock_alert", "updated_at"])
        add_stock(self.variant700, "3", "WH-HUNG-LE")
        add_stock(self.variant700, "3", "WH-QUANG-HUNG")
        response = self.client.get(
            "/api/admin/overview/?low_stock_limit=100")
        self.assertEqual(response.status_code, 200, response.data)
        skus = {r["sku"] for r in response.data["data"]["low_stock"]}
        self.assertNotIn("JAGER-700", skus)

    def test_history_signed_ledger_with_filters(self):
        purchase = self.client.post("/api/admin/purchases/", {
            "supplier_id": self.supplier.id,
            "warehouse_id": self.wh_hung.id,
            "items": [{"product_variant_id": self.variant700.id,
                       "quantity": "10", "unit_cost": "300000"}],
        }, format="json")
        self.assertEqual(purchase.status_code, 201, purchase.data)
        order = self.create_order(
            items=[{"product_variant_id": self.variant700.id,
                    "quantity": 2}],
            delivery_staff_id=self.hung.id)
        self.complete(order["id"])

        response = self.client.get(
            "/api/admin/inventory/history/"
            f"?warehouse_id={self.wh_hung.id}"
            f"&product_variant_id={self.variant700.id}")
        self.assertEqual(response.status_code, 200, response.data)
        rows = response.data["results"]
        self.assertEqual(len(rows), 2)
        by_type = {r["type_code"]: r for r in rows}
        self.assertEqual(Decimal(by_type["PURCHASE"]["quantity"]),
                         Decimal("10"))
        self.assertEqual(Decimal(by_type["PURCHASE"]["delta"]),
                         Decimal("10"))
        self.assertEqual(by_type["PURCHASE"]["movement_code"], "IN")
        self.assertEqual(Decimal(by_type["SALE"]["quantity"]),
                         Decimal("-2"))
        self.assertEqual(by_type["SALE"]["movement_code"], "OUT")
        self.assertEqual(by_type["SALE"]["reference_type"], "ORDER")
        self.assertEqual(by_type["SALE"]["reference_id"], order["id"])
        self.assertEqual(by_type["SALE"]["sku"], "JAGER-700")
        self.assertEqual(by_type["SALE"]["warehouse_name"], "Kho Hùng Lê")
        other = self.client.get(
            "/api/admin/inventory/history/"
            f"?warehouse_id={self.wh_quang.id}")
        self.assertEqual(other.data["count"], 0)


class BatchSettlementTests(WorkflowBase):
    def _purchase(self, staff, batch, amount):
        response = self.client.post("/api/admin/purchases/", {
            "supplier_id": self.supplier.id,
            "warehouse_id": self.wh_hung.id,
            "purchase_staff_id": staff.id,
            "batch_code": batch,
            "items": [{"product_variant_id": self.variant700.id,
                       "quantity": "1", "unit_cost": amount}],
        }, format="json")
        self.assertEqual(response.status_code, 201, response.data)

    def test_batch_settlement_and_batches(self):
        add_stock(self.variant700, "10", "WH-HUNG-LE")
        add_stock(self.variant700, "10", "WH-TIEN-PHAT")
        order_a = self.create_order(
            batch_code="22", delivery_staff_id=self.hung.id,
            cash_collector_staff_id=self.hung.id)
        self.complete(order_a["id"])  # 400k, cash+delivery Hung
        order_b = self.create_order(
            items=[{"product_variant_id": self.variant700.id,
                    "quantity": 2}],
            batch_code="22", delivery_staff_id=self.phat.id,
            cash_collector_staff_id=self.quang.id)
        self.complete(order_b["id"])  # 800k, cash Quang, delivery Phat
        # Not completed: excluded from settlement, counted in batches.
        self.create_order(batch_code="22", status_code="CONFIRMED",
                          cash_collector_staff_id=self.hung.id)
        self._purchase(self.hung, "22", "300000")
        self._purchase(self.quang, "22", "100000")
        self._purchase(self.phat, "16", "600000")
        transfer = self.client.post("/api/admin/money-bag/transactions/", {
            "transaction_type": "FUND_TRANSFER", "amount": "100000",
            "from_staff_id": self.hung.id, "batch_code": "22",
            "note": "Chuyen quy dot 22",
        }, format="json")
        self.assertEqual(transfer.status_code, 201, transfer.data)
        self.assertEqual(transfer.data["data"]["batch_code"], "22")
        listing = self.client.get(
            "/api/admin/money-bag/transactions/?batch_code=22")
        self.assertEqual(listing.data["count"], 1)

        batches = self.client.get("/api/admin/orders/batches/")
        self.assertEqual(batches.status_code, 200, batches.data)
        batch22 = next(r for r in batches.data["results"]
                       if r["batch_code"] == "22")
        self.assertEqual(batch22["orders_count"], 3)
        self.assertEqual(batch22["completed_orders_count"], 2)

        response = self.client.get(
            "/api/admin/reports/batch-settlement/?batch_code=22")
        self.assertEqual(response.status_code, 200, response.data)
        data = response.data["data"]
        self.assertEqual(data["batch_code"], "22")
        self.assertEqual(data["purchase_batch_code"], "22")
        totals = data["totals"]
        self.assertEqual(Decimal(totals["revenue"]), Decimal("1200000"))
        self.assertEqual(Decimal(totals["purchase_cost"]),
                         Decimal("400000"))
        self.assertEqual(Decimal(totals["profit"]), Decimal("800000"))
        self.assertEqual(Decimal(totals["profit_share"]),
                         Decimal("266666.67"))
        self.assertEqual(totals["orders_count"], 2)
        self.assertEqual(totals["delivered_orders_count"], 2)
        staff = {r["staff_name"]: r for r in data["staff"]}
        self.assertEqual(set(staff), {"Hùng Lê", "Quang Hùng",
                                      "Tiến Phát"})
        hung = staff["Hùng Lê"]
        self.assertEqual(Decimal(hung["money_held"]), Decimal("400000"))
        self.assertEqual(hung["cash_orders_count"], 1)
        self.assertEqual(hung["delivered_orders_count"], 1)
        self.assertEqual(Decimal(hung["purchase_amount"]),
                         Decimal("300000"))
        self.assertEqual(Decimal(hung["fund_transferred"]),
                         Decimal("100000"))
        self.assertEqual(Decimal(hung["settlement_due"]),
                         Decimal("-266666.67"))
        quang = staff["Quang Hùng"]
        self.assertEqual(Decimal(quang["money_held"]), Decimal("800000"))
        self.assertEqual(Decimal(quang["settlement_due"]),
                         Decimal("433333.33"))
        phat = staff["Tiến Phát"]
        self.assertEqual(phat["delivered_orders_count"], 1)
        self.assertEqual(Decimal(phat["settlement_due"]),
                         Decimal("-266666.67"))
        self.assertTrue(any(b["batch_code"] == "22"
                            for b in data["batches"]))

        # Đợt nhập luôn bằng Đợt bán: purchase_batch_code override
        # is ignored even when explicitly requested.
        override = self.client.get(
            "/api/admin/reports/batch-settlement/?batch_code=22"
            "&purchase_batch_code=16").data["data"]
        self.assertEqual(override["purchase_batch_code"], "22")


class SeedAndMigrationTests(WorkflowBase):
    def test_seed_statuses_and_sources(self):
        statuses = {s.code: s.name for s in OrderStatus.objects.filter(
            is_active=True, deleted_at__isnull=True)}
        self.assertEqual(statuses, {
            "NEW": "Mới", "CONFIRMED": "Đã xác nhận",
            "PREPARING": "Chuẩn bị giao", "SHIPPING": "Đang giao",
            "COMPLETED": "Hoàn thành", "CANCELLED": "Đã hủy"})
        sources = {s.code for s in OrderSource.objects.filter(
            is_active=True, deleted_at__isnull=True)}
        self.assertEqual(sources, {"WEBSITE", "STORE"})

    def test_migration_backfill_legacy_orders(self):
        from api import services

        add_stock(self.variant700, "10")
        delivered_status, _ = OrderStatus.objects.get_or_create(
            code="DELIVERED", defaults={"name": "Đã giao"})
        returned_status, _ = OrderStatus.objects.get_or_create(
            code="RETURNED", defaults={"name": "Đã trả hàng"})
        in_store, _ = OrderSource.objects.get_or_create(
            code="IN_STORE", defaults={"name": "Tại cửa hàng"})
        order = self.create_order(
            items=[{"product_variant_id": self.variant700.id,
                    "quantity": 2}])
        # Simulate the old workflow: deducted at creation, DELIVERED.
        services.deduct_stock(
            requirements=services.expand_requirements(
                [(self.variant700, Decimal("2"))]),
            reference_type="ORDER", reference_id=order["id"],
            note="legacy")
        Order.objects.filter(pk=order["id"]).update(
            order_status=delivered_status, order_source=in_store,
            delivery_date=timezone.now())
        returned = self.create_order()
        Order.objects.filter(pk=returned["id"]).update(
            order_status=returned_status)

        module = importlib.import_module(
            "apps.orders.migrations.0005_order_completed_stock_deducted")
        module.backfill(django_apps, None)

        order_obj = Order.objects.get(pk=order["id"])
        self.assertEqual(order_obj.order_status.code, "COMPLETED")
        self.assertEqual(order_obj.order_source.code, "STORE")
        self.assertIsNotNone(order_obj.completed_at)
        self.assertIsNotNone(order_obj.stock_deducted_at)
        self.assertEqual(order_obj.stock_deducted_warehouse_id,
                         self.wh_hung.id)
        self.assertEqual(
            Order.objects.get(pk=returned["id"]).order_status.code,
            "CANCELLED")
        self.assertFalse(OrderStatus.objects.get(
            code="DELIVERED").is_active)
        # Cancelling the migrated completed order restocks the ledger.
        self.assertEqual(stock_of("JAGER-700"), Decimal("8"))
        self.walk(order["id"], "CANCELLED")
        self.assertEqual(stock_of("JAGER-700"), Decimal("10"))


class WarehouseStaffGapTests(WorkflowBase):
    def test_masterdata_warehouse_shows_and_syncs_manager(self):
        r = self.client.get("/api/admin/masterdata/warehouses/")
        self.assertEqual(r.status_code, 200, r.data)
        rows = r.data["data"]
        hung = [w for w in rows if w["warehouse_code"] == "WH-HUNG-LE"][0]
        self.assertEqual(hung["manager_staff_id"], self.hung.id)
        self.assertEqual(hung["manager_staff_name"], self.hung.full_name)
        # Reassign manager -> staff.default_warehouse syncs.
        self.phat.default_warehouse = None
        self.phat.save(update_fields=["default_warehouse"])
        r = self.client.patch(
            f"/api/admin/masterdata/warehouses/{self.wh_phat.id}/",
            {"manager_staff_id": self.phat.id}, format="json")
        self.assertEqual(r.status_code, 200, r.data)
        self.phat.refresh_from_db()
        self.assertEqual(self.phat.default_warehouse_id, self.wh_phat.id)

    def test_me_exposes_default_warehouse(self):
        r = self.client.get("/api/auth/me/")
        self.assertEqual(r.status_code, 200, r.data)
        self.assertEqual(r.data["data"]["default_warehouse_id"],
                         self.wh_hung.id)
        self.assertEqual(r.data["data"]["staff_id"], self.hung.id)

    def test_shortage_suggests_transfer_from_other_warehouse(self):
        add_stock(self.variant700, 5, "WH-QUANG-HUNG")
        order = self.create_order(
            items=[{"product_variant_id": self.variant700.id,
                    "quantity": 2}],
            delivery_staff_id=self.hung.id,
            cash_collector_staff_id=self.quang.id)
        self.walk(order["id"], "CONFIRMED", "PREPARING", "SHIPPING")
        r = self.patch(order["id"], {"status_code": "COMPLETED"},
                       expect=400)
        text = str(r.data)
        self.assertIn("Gợi ý", text)
        self.assertIn("chia", text)
        self.assertIn(self.quang.full_name, text)

    def test_history_filter_warehouse_and_staff(self):
        for wh in (self.wh_quang, self.wh_hung):
            purchase = self.client.post("/api/admin/purchases/", {
                "supplier_id": self.supplier.id,
                "warehouse_id": wh.id,
                "items": [{"product_variant_id": self.variant700.id,
                           "quantity": "3", "unit_cost": "300000"}],
            }, format="json")
            self.assertEqual(purchase.status_code, 201, purchase.data)
        r = self.client.get("/api/admin/inventory/history/",
                            {"staff_id": self.quang.id})
        self.assertEqual(r.status_code, 200, r.data)
        rows = r.data["results"]
        self.assertTrue(rows)
        self.assertTrue(all(row["staff_id"] == self.quang.id
                            for row in rows))
        self.assertTrue(all(row["warehouse_id"] == self.wh_quang.id
                            for row in rows))

    def test_no_direct_stock_edit_endpoint(self):
        add_stock(self.variant700, 3, "WH-HUNG-LE")
        row = WarehouseInventory.objects.get(
            warehouse=self.wh_hung, product_variant=self.variant700)
        for url in (f"/api/admin/inventory/{row.id}/",
                    "/api/admin/inventory/"):
            r = self.client.patch(url, {"quantity": 99}, format="json")
            self.assertIn(r.status_code, (404, 405), url)
        row.refresh_from_db()
        self.assertEqual(row.quantity, Decimal("3"))
