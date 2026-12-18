"""Editing purchases/transfers: serializer money split + staff names,
PATCH items/warehouse/status with stock-delta adjustment, negative
stock rejection with rollback, cancel/uncancel stock reversal."""

from decimal import Decimal

from django.test import TestCase
from rest_framework.test import APIClient

from apps.catalog.models import ProductVariant
from apps.inventory.models import InventoryTransactionItem
from apps.purchase.models import Purchase, PurchaseItem, Supplier
from apps.staff.models import Staff
from apps.transfer.models import Transfer
from apps.warehouse.models import Warehouse, WarehouseInventory
from tests.helpers import make_staff_user, seed_and_price


def variant(sku):
    return ProductVariant.objects.get(sku=sku)


class PurchaseTransferEditTests(TestCase):
    @classmethod
    def setUpTestData(cls):
        cls.variant = seed_and_price("400000")  # JAGER-700
        cls.variant1000 = variant("JAGER-1000")
        cls.combo = variant("COMBO-1")  # JAGER-700 + ACC-LY-ROCK
        cls.user = make_staff_user("editadmin")
        cls.supplier = Supplier.objects.get(supplier_code="SUP0001")
        cls.wh_hung = Warehouse.objects.get(warehouse_code="WH-HUNG-LE")
        cls.wh_quang = Warehouse.objects.get(
            warehouse_code="WH-QUANG-HUNG")
        cls.wh_phat = Warehouse.objects.get(warehouse_code="WH-TIEN-PHAT")
        cls.staff_hung = Staff.objects.get(staff_code="EMP-HUNG-LE")
        cls.staff_quang = Staff.objects.get(staff_code="EMP-QUANG-HUNG")

    def setUp(self):
        self.client = APIClient()
        self.client.force_authenticate(self.user)

    def _stock(self, warehouse, var=None):
        row = WarehouseInventory.objects.filter(
            warehouse=warehouse,
            product_variant=var or self.variant).first()
        return row.quantity if row else Decimal("0")

    def _purchase(self, warehouse=None, quantity="10", **extra):
        payload = {
            "supplier_id": self.supplier.id,
            "warehouse_id": (warehouse or self.wh_hung).id,
            "items": [{"product_variant_id": self.variant.id,
                       "quantity": quantity, "unit_cost": "300000"}],
        }
        payload.update(extra)
        response = self.client.post("/api/admin/purchases/", payload,
                                    format="json")
        self.assertEqual(response.status_code, 201, response.data)
        return response.data["data"]

    def _transfer(self, quantity="4", source=None, destination=None,
                  **extra):
        payload = {
            "source_warehouse_id": (source or self.wh_hung).id,
            "destination_warehouse_id": (destination or self.wh_quang).id,
            "items": [{"product_variant_id": self.variant.id,
                       "quantity": quantity}],
        }
        payload.update(extra)
        response = self.client.post("/api/admin/transfers/", payload,
                                    format="json")
        self.assertEqual(response.status_code, 201, response.data)
        return response.data["data"]

    def _patch_purchase(self, purchase_id, payload):
        return self.client.patch(
            f"/api/admin/purchases/{purchase_id}/", payload, format="json")

    def _patch_transfer(self, transfer_id, payload):
        return self.client.patch(
            f"/api/admin/transfers/{transfer_id}/", payload, format="json")

    # -- serializer fields -------------------------------------------
    def test_purchase_serializer_money_split_and_staff_name(self):
        data = self._purchase(
            purchase_staff_id=self.staff_hung.id,
            discount_amount="100000",
            items=[
                {"product_variant_id": self.variant.id, "quantity": "10",
                 "unit_cost": "300000", "discount_amount": "200000"},
                {"product_variant_id": self.variant1000.id,
                 "quantity": "2", "unit_cost": "400000"},
            ])
        # Gross 3,000,000 + 800,000; off: 200,000 line + 100,000 order.
        self.assertEqual(Decimal(data["product_subtotal"]),
                         Decimal("3800000"))
        self.assertEqual(Decimal(data["discount_amount"]),
                         Decimal("300000"))
        self.assertEqual(Decimal(data["total_amount"]),
                         Decimal("3500000"))
        self.assertEqual(Decimal(data["total_quantity"]), Decimal("12"))
        self.assertEqual(data["purchase_staff_name"], "Hùng Lê")

        detail = self.client.get(f"/api/admin/purchases/{data['id']}/")
        self.assertEqual(Decimal(detail.data["data"]["product_subtotal"]),
                         Decimal("3800000"))
        listing = self.client.get("/api/admin/purchases/")
        row = listing.data["results"][0]
        self.assertEqual(Decimal(row["discount_amount"]),
                         Decimal("300000"))
        self.assertEqual(row["purchase_staff_name"], "Hùng Lê")

    def test_transfer_serializer_staff_names_and_total_quantity(self):
        self._purchase(quantity="10")
        data = self._transfer(quantity="4", note="Chia hàng")
        self.assertEqual(data["source_staff_name"], "Hùng Lê")
        self.assertEqual(data["destination_staff_name"], "Quang Hùng")
        self.assertEqual(data["source_staff_id"], self.staff_hung.id)
        self.assertEqual(data["destination_staff_id"], self.staff_quang.id)
        self.assertEqual(data["received_staff_name"], "Quang Hùng")
        self.assertIn("transfer_staff_name", data)
        self.assertEqual(Decimal(data["total_quantity"]), Decimal("4"))

        patched = self._patch_transfer(data["id"], {
            "transfer_staff_id": self.staff_hung.id,
            "note": "Chia hàng đợt 1",
        })
        self.assertEqual(patched.status_code, 200, patched.data)
        self.assertEqual(patched.data["data"]["transfer_staff_name"],
                         "Hùng Lê")
        self.assertEqual(patched.data["data"]["note"], "Chia hàng đợt 1")
        # Note/staff-only edit must not touch stock.
        self.assertEqual(self._stock(self.wh_hung), Decimal("6"))
        self.assertEqual(self._stock(self.wh_quang), Decimal("4"))

    # -- purchase PATCH: items delta ---------------------------------
    def test_purchase_patch_items_increase_and_decrease_stock(self):
        data = self._purchase(quantity="10")
        self.assertEqual(self._stock(self.wh_hung), Decimal("10"))
        ledger_before = InventoryTransactionItem.objects.filter(
            inventory_transaction__reference_type="PURCHASE",
            inventory_transaction__reference_id=data["id"]).count()

        patched = self._patch_purchase(data["id"], {"items": [
            {"product_variant_id": self.variant.id, "quantity": "14",
             "unit_cost": "300000"}]})
        self.assertEqual(patched.status_code, 200, patched.data)
        self.assertEqual(self._stock(self.wh_hung), Decimal("14"))
        self.assertEqual(
            Decimal(patched.data["data"]["total_amount"]),
            Decimal("4200000"))
        self.assertEqual(len(patched.data["data"]["items"]), 1)
        self.assertEqual(
            Decimal(patched.data["data"]["items"][0]["quantity"]),
            Decimal("14"))
        # Old line soft-deleted, edit wrote a ledger row.
        self.assertEqual(PurchaseItem.objects.filter(
            purchase_id=data["id"], deleted_at__isnull=False).count(), 1)
        self.assertGreater(InventoryTransactionItem.objects.filter(
            inventory_transaction__reference_type="PURCHASE",
            inventory_transaction__reference_id=data["id"]).count(),
            ledger_before)

        patched = self._patch_purchase(data["id"], {"items": [
            {"product_variant_id": self.variant.id, "quantity": "5",
             "unit_cost": "310000", "discount_amount": "50000"}]})
        self.assertEqual(patched.status_code, 200, patched.data)
        self.assertEqual(self._stock(self.wh_hung), Decimal("5"))
        self.assertEqual(
            Decimal(patched.data["data"]["product_subtotal"]),
            Decimal("1550000"))
        self.assertEqual(
            Decimal(patched.data["data"]["total_amount"]),
            Decimal("1500000"))

    def test_purchase_patch_decrease_below_stock_400_rollback(self):
        data = self._purchase(quantity="10")
        self._transfer(quantity="8")  # Hùng còn 2, Quang 8

        # 10 -> 5 needs -5 from Hùng but only 2 remain.
        patched = self._patch_purchase(data["id"], {"items": [
            {"product_variant_id": self.variant.id, "quantity": "5",
             "unit_cost": "300000"}]})
        self.assertEqual(patched.status_code, 400, patched.data)
        self.assertIn("insufficient_stock",
                      patched.data.get("errors", {}))
        self.assertEqual(self._stock(self.wh_hung), Decimal("2"))
        self.assertEqual(self._stock(self.wh_quang), Decimal("8"))
        purchase = Purchase.objects.get(pk=data["id"])
        self.assertEqual(purchase.total_amount, Decimal("3000000"))
        self.assertEqual(purchase.items.filter(
            deleted_at__isnull=True).get().quantity, Decimal("10"))

        # Cancelling would need -10: also 400, status unchanged.
        patched = self._patch_purchase(data["id"],
                                       {"status_code": "CANCELLED"})
        self.assertEqual(patched.status_code, 400, patched.data)
        self.assertEqual(
            Purchase.objects.get(pk=data["id"]).purchase_status.code,
            "RECEIVED")
        self.assertEqual(self._stock(self.wh_hung), Decimal("2"))

    def test_purchase_cancel_and_uncancel_restores_stock(self):
        data = self._purchase(quantity="10")
        patched = self._patch_purchase(data["id"],
                                       {"status_code": "CANCELLED"})
        self.assertEqual(patched.status_code, 200, patched.data)
        self.assertEqual(patched.data["data"]["status_code"], "CANCELLED")
        self.assertEqual(self._stock(self.wh_hung), Decimal("0"))

        # Editing lines while cancelled does not move stock.
        patched = self._patch_purchase(data["id"], {"items": [
            {"product_variant_id": self.variant.id, "quantity": "6",
             "unit_cost": "300000"}]})
        self.assertEqual(patched.status_code, 200, patched.data)
        self.assertEqual(self._stock(self.wh_hung), Decimal("0"))
        self.assertEqual(
            Decimal(patched.data["data"]["total_amount"]),
            Decimal("1800000"))

        # Leaving CANCELLED re-applies the (edited) stock-in.
        patched = self._patch_purchase(data["id"],
                                       {"status_code": "RECEIVED"})
        self.assertEqual(patched.status_code, 200, patched.data)
        self.assertEqual(self._stock(self.wh_hung), Decimal("6"))

    def test_purchase_patch_supplier_warehouse_date_discount(self):
        data = self._purchase(quantity="10")
        patched = self._patch_purchase(data["id"], {
            "supplier_name": "Nhà cung cấp Mới",
            "warehouse_id": self.wh_quang.id,
            "purchase_date": "2026-12-01T09:30:00+07:00",
            "discount_amount": "500000",
        })
        self.assertEqual(patched.status_code, 200, patched.data)
        body = patched.data["data"]
        self.assertEqual(body["supplier_name_snapshot"],
                         "Nhà cung cấp Mới")
        self.assertNotEqual(body["supplier_id"], self.supplier.id)
        self.assertEqual(body["warehouse_id"], self.wh_quang.id)
        self.assertTrue(body["purchase_date"].startswith("2026-12-01"))
        # Stock moved Hùng -> Quang; total = 3,000,000 - 500,000.
        self.assertEqual(self._stock(self.wh_hung), Decimal("0"))
        self.assertEqual(self._stock(self.wh_quang), Decimal("10"))
        self.assertEqual(Decimal(body["total_amount"]),
                         Decimal("2500000"))
        self.assertEqual(Decimal(body["discount_amount"]),
                         Decimal("500000"))

        # Same supplier name (different case) is found, not recreated.
        patched = self._patch_purchase(
            data["id"], {"supplier_name": "nhà cung cấp mới"})
        self.assertEqual(patched.data["data"]["supplier_id"],
                         body["supplier_id"])
        self.assertEqual(Supplier.objects.filter(
            supplier_name__iexact="Nhà cung cấp Mới").count(), 1)

        # Replacing items without discount_amount keeps the
        # order-level discount.
        patched = self._patch_purchase(data["id"], {"items": [
            {"product_variant_id": self.variant.id, "quantity": "8",
             "unit_cost": "300000"}]})
        self.assertEqual(patched.status_code, 200, patched.data)
        self.assertEqual(self._stock(self.wh_quang), Decimal("8"))
        self.assertEqual(
            Decimal(patched.data["data"]["total_amount"]),
            Decimal("1900000"))  # 2,400,000 - 500,000

        # Discount above the line total is a clear 400.
        patched = self._patch_purchase(data["id"],
                                       {"discount_amount": "9999999"})
        self.assertEqual(patched.status_code, 400, patched.data)
        self.assertEqual(
            Purchase.objects.get(pk=data["id"]).total_amount,
            Decimal("1900000"))

    def test_purchase_patch_bundle_items_expand_components(self):
        data = self._purchase(items=[
            {"product_variant_id": self.combo.id, "quantity": "4",
             "unit_cost": "350000"}])
        ly_rock = variant("ACC-LY-ROCK")
        self.assertEqual(self._stock(self.wh_hung), Decimal("4"))
        self.assertEqual(self._stock(self.wh_hung, ly_rock), Decimal("4"))

        patched = self._patch_purchase(data["id"], {"items": [
            {"product_variant_id": self.combo.id, "quantity": "6",
             "unit_cost": "350000"}]})
        self.assertEqual(patched.status_code, 200, patched.data)
        self.assertEqual(self._stock(self.wh_hung), Decimal("6"))
        self.assertEqual(self._stock(self.wh_hung, ly_rock), Decimal("6"))

        patched = self._patch_purchase(data["id"],
                                       {"status_code": "CANCELLED"})
        self.assertEqual(patched.status_code, 200, patched.data)
        self.assertEqual(self._stock(self.wh_hung), Decimal("0"))
        self.assertEqual(self._stock(self.wh_hung, ly_rock), Decimal("0"))

    def test_purchase_patch_invalid_input_400_rollback(self):
        data = self._purchase(quantity="10")
        patched = self._patch_purchase(data["id"], {"items": [
            {"product_variant_id": 999999, "quantity": "1",
             "unit_cost": "1000"}]})
        self.assertEqual(patched.status_code, 400, patched.data)
        patched = self._patch_purchase(data["id"],
                                       {"status_code": "NOPE"})
        self.assertEqual(patched.status_code, 400, patched.data)
        patched = self._patch_purchase(data["id"], {"items": []})
        self.assertEqual(patched.status_code, 400, patched.data)
        self.assertEqual(self._stock(self.wh_hung), Decimal("10"))
        self.assertEqual(
            Purchase.objects.get(pk=data["id"]).total_amount,
            Decimal("3000000"))

    # -- transfer PATCH ----------------------------------------------
    def test_transfer_patch_items_delta_both_warehouses(self):
        self._purchase(quantity="10")
        data = self._transfer(quantity="4")
        self.assertEqual(self._stock(self.wh_hung), Decimal("6"))
        self.assertEqual(self._stock(self.wh_quang), Decimal("4"))
        ledger_before = InventoryTransactionItem.objects.filter(
            inventory_transaction__reference_type="TRANSFER",
            inventory_transaction__reference_id=data["id"]).count()

        patched = self._patch_transfer(data["id"], {"items": [
            {"product_variant_id": self.variant.id, "quantity": "7"}]})
        self.assertEqual(patched.status_code, 200, patched.data)
        self.assertEqual(self._stock(self.wh_hung), Decimal("3"))
        self.assertEqual(self._stock(self.wh_quang), Decimal("7"))
        self.assertEqual(
            Decimal(patched.data["data"]["total_quantity"]),
            Decimal("7"))
        self.assertGreater(InventoryTransactionItem.objects.filter(
            inventory_transaction__reference_type="TRANSFER",
            inventory_transaction__reference_id=data["id"]).count(),
            ledger_before)

        patched = self._patch_transfer(data["id"], {"items": [
            {"product_variant_id": self.variant.id, "quantity": "2"}]})
        self.assertEqual(patched.status_code, 200, patched.data)
        self.assertEqual(self._stock(self.wh_hung), Decimal("8"))
        self.assertEqual(self._stock(self.wh_quang), Decimal("2"))

    def test_transfer_patch_beyond_source_stock_400_rollback(self):
        self._purchase(quantity="10")
        data = self._transfer(quantity="4")  # Hùng còn 6

        # 4 -> 11 needs 7 more from Hùng, only 6 remain.
        patched = self._patch_transfer(data["id"], {"items": [
            {"product_variant_id": self.variant.id, "quantity": "11"}]})
        self.assertEqual(patched.status_code, 400, patched.data)
        self.assertIn("insufficient_stock",
                      patched.data.get("errors", {}))
        self.assertEqual(self._stock(self.wh_hung), Decimal("6"))
        self.assertEqual(self._stock(self.wh_quang), Decimal("4"))
        transfer = Transfer.objects.get(pk=data["id"])
        self.assertEqual(transfer.items.filter(
            deleted_at__isnull=True).get().quantity, Decimal("4"))
        self.assertEqual(transfer.transfer_status.code, "COMPLETED")

    def test_transfer_patch_beyond_destination_stock_400_rollback(self):
        self._purchase(quantity="10")
        data = self._transfer(quantity="4")  # Quang 4
        # Quang chia tiếp 3 cho Phát: Quang còn 1.
        self._transfer(quantity="3", source=self.wh_quang,
                       destination=self.wh_phat)

        # 4 -> 1 would take 3 back from Quang, only 1 remains.
        patched = self._patch_transfer(data["id"], {"items": [
            {"product_variant_id": self.variant.id, "quantity": "1"}]})
        self.assertEqual(patched.status_code, 400, patched.data)
        self.assertEqual(self._stock(self.wh_hung), Decimal("6"))
        self.assertEqual(self._stock(self.wh_quang), Decimal("1"))
        self.assertEqual(self._stock(self.wh_phat), Decimal("3"))

        # Cancelling likewise cannot pull back what already moved on.
        patched = self._patch_transfer(data["id"],
                                       {"status_code": "CANCELLED"})
        self.assertEqual(patched.status_code, 400, patched.data)
        self.assertEqual(
            Transfer.objects.get(pk=data["id"]).transfer_status.code,
            "COMPLETED")

    def test_transfer_cancel_and_uncancel_restores_stock(self):
        self._purchase(quantity="10")
        data = self._transfer(quantity="4")

        patched = self._patch_transfer(data["id"],
                                       {"status_code": "CANCELLED"})
        self.assertEqual(patched.status_code, 200, patched.data)
        self.assertEqual(patched.data["data"]["status_code"], "CANCELLED")
        self.assertEqual(self._stock(self.wh_hung), Decimal("10"))
        self.assertEqual(self._stock(self.wh_quang), Decimal("0"))

        # Editing lines while cancelled does not move stock.
        patched = self._patch_transfer(data["id"], {
            "items": [{"product_variant_id": self.variant.id,
                       "quantity": "6"}],
            "note": "Sửa số lượng khi đã hủy",
        })
        self.assertEqual(patched.status_code, 200, patched.data)
        self.assertEqual(self._stock(self.wh_hung), Decimal("10"))
        self.assertEqual(self._stock(self.wh_quang), Decimal("0"))

        # Back to COMPLETED re-applies the edited move.
        patched = self._patch_transfer(data["id"],
                                       {"status_code": "COMPLETED"})
        self.assertEqual(patched.status_code, 200, patched.data)
        self.assertEqual(self._stock(self.wh_hung), Decimal("4"))
        self.assertEqual(self._stock(self.wh_quang), Decimal("6"))

    def test_transfer_patch_bundle_and_invalid_status(self):
        self._purchase(items=[
            {"product_variant_id": self.combo.id, "quantity": "5",
             "unit_cost": "350000"}])
        ly_rock = variant("ACC-LY-ROCK")
        data = self._transfer(items=[
            {"product_variant_id": self.combo.id, "quantity": "2"}])
        self.assertEqual(self._stock(self.wh_quang), Decimal("2"))
        self.assertEqual(self._stock(self.wh_quang, ly_rock),
                         Decimal("2"))

        patched = self._patch_transfer(data["id"], {"items": [
            {"product_variant_id": self.combo.id, "quantity": "3"}]})
        self.assertEqual(patched.status_code, 200, patched.data)
        self.assertEqual(self._stock(self.wh_hung), Decimal("2"))
        self.assertEqual(self._stock(self.wh_hung, ly_rock), Decimal("2"))
        self.assertEqual(self._stock(self.wh_quang), Decimal("3"))
        self.assertEqual(self._stock(self.wh_quang, ly_rock),
                         Decimal("3"))

        patched = self._patch_transfer(data["id"],
                                       {"status_code": "NOPE"})
        self.assertEqual(patched.status_code, 400, patched.data)
        patched = self._patch_transfer(data["id"], {"items": []})
        self.assertEqual(patched.status_code, 400, patched.data)
        self.assertEqual(self._stock(self.wh_quang), Decimal("3"))
