"""Excel operations: per-person warehouses/transfers, order workflow,
loyalty points, purchase batch/discount, Money Bag and reports."""

from decimal import Decimal

from django.test import TestCase
from django.utils import timezone
from rest_framework.test import APIClient

from apps.customer.models import Customer
from apps.inventory.models import InventoryTransactionItem
from apps.purchase.models import Supplier
from apps.staff.models import Staff
from apps.warehouse.models import Warehouse, WarehouseInventory
from tests.helpers import (
    add_stock, make_staff_user, order_payload, seed_and_price,
)


class OperationsTests(TestCase):
    @classmethod
    def setUpTestData(cls):
        cls.variant = seed_and_price("400000")
        cls.user = make_staff_user()
        cls.supplier = Supplier.objects.get(supplier_code="SUP0001")
        cls.wh_hung = Warehouse.objects.get(warehouse_code="WH-HUNG-LE")
        cls.wh_quang = Warehouse.objects.get(warehouse_code="WH-QUANG-HUNG")
        cls.staff_hung = Staff.objects.get(staff_code="EMP-HUNG-LE")

    def setUp(self):
        self.client = APIClient()
        self.client.force_authenticate(self.user)

    def _stock(self, warehouse):
        return WarehouseInventory.objects.get(
            warehouse=warehouse, product_variant=self.variant).quantity

    def _purchase(self, warehouse, quantity="10", **extra):
        payload = {
            "supplier_id": self.supplier.id,
            "warehouse_id": warehouse.id,
            "items": [{"product_variant_id": self.variant.id,
                       "quantity": quantity, "unit_cost": "300000"}],
        }
        payload.update(extra)
        return self.client.post("/api/admin/purchases/", payload,
                                format="json")

    def test_seed_three_staff_with_person_warehouses(self):
        names = set(Staff.objects.filter(
            staff_code__in=["EMP-HUNG-LE", "EMP-QUANG-HUNG",
                                    "EMP-TIEN-PHAT"]).values_list("full_name", flat=True))
        self.assertEqual(names, {"Hùng Lê", "Quang Hùng", "Tiến Phát"})
        warehouses = Warehouse.objects.filter(is_active=True)
        self.assertEqual(warehouses.count(), 3)
        for warehouse in warehouses:
            self.assertIsNotNone(warehouse.manager_staff_id)
            self.assertEqual(warehouse.manager_staff.default_warehouse_id,
                             warehouse.id)

    def test_transfer_moves_stock_with_ledger(self):
        self._purchase(self.wh_hung, "10")
        response = self.client.post("/api/admin/transfers/", {
            "source_warehouse_id": self.wh_hung.id,
            "destination_warehouse_id": self.wh_quang.id,
            "items": [{"product_variant_id": self.variant.id,
                       "quantity": "4"}],
            "note": "Chia hàng",
        }, format="json")
        self.assertEqual(response.status_code, 201, response.data)
        self.assertTrue(response.data["data"]["transfer_no"].startswith("TF"))
        self.assertEqual(self._stock(self.wh_hung), Decimal("6"))
        self.assertEqual(self._stock(self.wh_quang), Decimal("4"))
        ledger = InventoryTransactionItem.objects.filter(
            inventory_transaction__reference_type="TRANSFER")
        self.assertEqual(ledger.count(), 2)
        self.assertEqual(
            set(ledger.values_list("inventory_movement__code", flat=True)),
            {"IN", "OUT"})
        listing = self.client.get("/api/admin/transfers/")
        self.assertEqual(len(listing.data["data"]), 1)

    def test_transfer_insufficient_stock_and_same_warehouse_rejected(self):
        response = self.client.post("/api/admin/transfers/", {
            "source_warehouse_id": self.wh_hung.id,
            "destination_warehouse_id": self.wh_quang.id,
            "items": [{"product_variant_id": self.variant.id,
                       "quantity": "1"}],
        }, format="json")
        self.assertEqual(response.status_code, 400)
        response = self.client.post("/api/admin/transfers/", {
            "source_warehouse_id": self.wh_hung.id,
            "destination_warehouse_id": self.wh_hung.id,
            "items": [{"product_variant_id": self.variant.id,
                       "quantity": "1"}],
        }, format="json")
        self.assertEqual(response.status_code, 400)

    def test_order_workflow_cash_holder_and_points(self):
        add_stock(self.variant, "10")
        anon = APIClient()
        created = anon.post("/api/orders/", order_payload(self.variant.id),
                            format="json")
        self.assertEqual(created.status_code, 201, created.data)
        data = created.data["data"]
        # Points are credited only on COMPLETED: 2 x 400,000 =
        # 800,000 product_total -> 80 points at completion.
        self.assertEqual(data["points_earned"], 0)
        self.assertEqual(data["customer_loyalty_points"], 0)
        # Excel flags are gone from the serializer.
        self.assertNotIn("flags", data)
        self.assertNotIn("is_confirmed", data)
        order_id = data["id"]
        # Legacy flag inputs are accepted but ignored.
        patched = self.client.patch(f"/api/admin/orders/{order_id}/", {
            "chot_don": True, "da_giao": True, "da_chuyen_quy": True,
            "cash_holder_id": self.staff_hung.id,
            "delivery_staff_id": self.staff_hung.id,
            "sale_staff_id": self.staff_hung.id,
            "shipping_fee": "30000",
        }, format="json")
        self.assertEqual(patched.status_code, 200, patched.data)
        data = patched.data["data"]
        self.assertEqual(data["status_code"], "NEW")
        self.assertEqual(data["cash_holder_id"], self.staff_hung.id)
        self.assertEqual(Decimal(data["order_total"]), Decimal("830000"))
        for code in ("CONFIRMED", "PREPARING", "SHIPPING", "COMPLETED"):
            patched = self.client.patch(
                f"/api/admin/orders/{order_id}/",
                {"status_code": code}, format="json")
            self.assertEqual(patched.status_code, 200, patched.data)
        self.assertEqual(patched.data["data"]["status_code"], "COMPLETED")
        self.assertEqual(patched.data["data"]["points_earned"], 80)
        self.assertEqual(Customer.objects.get().loyalty_points, 80)
        self.assertEqual(self._stock(self.wh_hung), Decimal("8"))
        # Cancelling restocks and reverses loyalty points.
        self.client.patch(f"/api/admin/orders/{order_id}/",
                          {"status_code": "CANCELLED"}, format="json")
        self.assertEqual(Customer.objects.get().loyalty_points, 0)
        self.assertEqual(self._stock(self.wh_hung), Decimal("10"))

    def test_redeem_points_for_product(self):
        add_stock(self.variant, "10")
        anon = APIClient()
        created = anon.post("/api/orders/", order_payload(self.variant.id),
                            format="json")
        order_id = created.data["data"]["id"]
        # Points land only when the order completes.
        self.client.patch(f"/api/admin/orders/{order_id}/",
                          {"delivery_staff_id": self.staff_hung.id},
                          format="json")
        for code in ("CONFIRMED", "PREPARING", "SHIPPING", "COMPLETED"):
            self.client.patch(f"/api/admin/orders/{order_id}/",
                              {"status_code": code}, format="json")
        customer = Customer.objects.get()
        self.assertEqual(customer.loyalty_points, 80)
        response = self.client.post(
            f"/api/admin/customers/{customer.id}/redeem-points/",
            {"points": 50, "product_variant_id": self.variant.id},
            format="json")
        self.assertEqual(response.status_code, 201, response.data)
        self.assertEqual(response.data["data"]["loyalty_points"], 30)
        self.assertEqual(
            Decimal(response.data["data"]["order"]["order_total"]),
            Decimal("0"))
        too_many = self.client.post(
            f"/api/admin/customers/{customer.id}/redeem-points/",
            {"points": 999}, format="json")
        self.assertEqual(too_many.status_code, 400)
        listing = self.client.get("/api/admin/customers/?search=0901234567")
        self.assertEqual(listing.data["data"][0]["loyalty_points"], 30)

    def test_purchase_batch_discount_and_cash_returned(self):
        response = self.client.post("/api/admin/purchases/", {
            "supplier_id": self.supplier.id,
            "warehouse_id": self.wh_hung.id,
            "batch_code": "DOT-2026-01",
            "items": [{"product_variant_id": self.variant.id,
                       "quantity": "10", "unit_cost": "300000",
                       "discount_amount": "200000"}],
        }, format="json")
        self.assertEqual(response.status_code, 201, response.data)
        data = response.data["data"]
        self.assertEqual(data["batch_code"], "DOT-2026-01")
        self.assertEqual(Decimal(data["total_amount"]),
                         Decimal("2800000"))
        self.assertEqual(Decimal(data["items"][0]["discount_amount"]),
                         Decimal("200000"))
        self.assertFalse(data["is_cash_returned"])
        patched = self.client.patch(f"/api/admin/purchases/{data['id']}/",
                                    {"da_chuyen_lai": True}, format="json")
        self.assertTrue(patched.data["data"]["is_cash_returned"])
        self.assertIsNotNone(patched.data["data"]["cash_returned_at"])
        listing = self.client.get(
            "/api/admin/purchases/?batch_code=DOT-2026-01")
        self.assertEqual(len(listing.data["data"]), 1)

    def test_reports_quantity_revenue_inventory_staff_money_bag(self):
        self._purchase(self.wh_hung, "10")
        anon = APIClient()
        created = anon.post("/api/orders/", order_payload(self.variant.id),
                            format="json")
        order_id = created.data["data"]["id"]
        self.client.patch(f"/api/admin/orders/{order_id}/", {
            "sale_staff_id": self.staff_hung.id,
            "delivery_staff_id": self.staff_hung.id,
            "cash_holder_id": self.staff_hung.id,
        }, format="json")
        for code in ("CONFIRMED", "PREPARING", "SHIPPING", "COMPLETED"):
            r = self.client.patch(f"/api/admin/orders/{order_id}/",
                                  {"status_code": code}, format="json")
            self.assertEqual(r.status_code, 200, r.data)
        # Money Bag: capital in, withdrawal out, fund transfer to bag.
        for payload in (
                {"transaction_type": "CAPITAL", "amount": "10000000"},
                {"transaction_type": "WITHDRAWAL", "amount": "1000000"},
                {"transaction_type": "FUND_TRANSFER", "amount": "800000",
                 "from_staff_id": self.staff_hung.id}):
            r = self.client.post("/api/admin/money-bag/transactions/",
                                 payload, format="json")
            self.assertEqual(r.status_code, 201, r.data)

        year = timezone.localdate().year
        qty = self.client.get(
            f"/api/admin/reports/quantity-by-month/?year={year}")
        rows = [r for r in qty.data["data"]["rows"]
                if r["sku"] == "JAGER-700"]
        self.assertEqual(Decimal(rows[0]["quantity_sold"]), Decimal("2"))

        revenue = self.client.get("/api/admin/reports/revenue-by-year/")
        row = next(r for r in revenue.data["data"]["rows"]
                   if r["year"] == year)
        self.assertEqual(Decimal(row["revenue"]), Decimal("800000"))
        # 10 x 300,000 purchase in the same year (Doanh Thu theo năm).
        self.assertEqual(Decimal(row["purchases_total"]),
                         Decimal("3000000"))
        self.assertEqual(Decimal(row["profit"]), Decimal("-2200000"))

        inventory = self.client.get(
            f"/api/admin/reports/inventory-value/"
            f"?warehouse_id={self.wh_hung.id}")
        totals = inventory.data["data"]["totals"]
        # 10 purchased - 2 sold = 8 left at sale price 400,000
        # (cost unknown = 0); completing the order deducted stock.
        self.assertEqual(Decimal(totals["expected_revenue"]),
                         Decimal("3200000"))

        staff_money = self.client.get("/api/admin/reports/staff-money/")
        hung = next(r for r in staff_money.data["data"]["staff"]
                    if r["staff_code"] == "EMP-HUNG-LE")
        self.assertEqual(hung["orders_count"], 1)
        self.assertEqual(hung["delivered_count"], 1)
        self.assertEqual(Decimal(hung["cash_held"]), Decimal("800000"))
        self.assertEqual(Decimal(hung["fund_transfers_out"]),
                         Decimal("800000"))
        bag = staff_money.data["data"]["money_bag"]
        self.assertEqual(Decimal(bag["capital"]), Decimal("10000000"))
        self.assertEqual(Decimal(bag["balance"]), Decimal("9800000"))

        bag_report = self.client.get("/api/admin/reports/money-bag/")
        self.assertEqual(Decimal(bag_report.data["data"]["balance"]),
                         Decimal("9800000"))


    def test_transfer_by_staff_ids_and_order_batch(self):
        self._purchase(self.wh_hung, "5")
        staff_quang = Staff.objects.get(staff_code="EMP-QUANG-HUNG")
        response = self.client.post("/api/admin/transfers/", {
            "from_staff_id": self.staff_hung.id,
            "to_staff_id": staff_quang.id,
            "items": [{"product_variant_id": self.variant.id,
                       "quantity": "2"}],
        }, format="json")
        self.assertEqual(response.status_code, 201, response.data)
        self.assertEqual(response.data["data"]["source_warehouse_id"],
                         self.wh_hung.id)
        self.assertEqual(response.data["data"]["destination_warehouse_id"],
                         self.wh_quang.id)
        self.assertEqual(self._stock(self.wh_quang), Decimal("2"))

        anon = APIClient()
        created = anon.post("/api/orders/", order_payload(self.variant.id),
                            format="json")
        order_id = created.data["data"]["id"]
        patched = self.client.patch(f"/api/admin/orders/{order_id}/",
                                    {"batch_code": "DOT-1"}, format="json")
        self.assertEqual(patched.data["data"]["batch_code"], "DOT-1")
        listing = self.client.get("/api/admin/orders/?batch_code=DOT-1")
        self.assertEqual(len(listing.data["data"]), 1)
