"""Batch close/lock, restock lot fund, adjustment slips."""
from decimal import Decimal

from tests.helpers import add_stock, order_payload
from tests.test_inventory_orders_settlement import WorkflowBase, stock_of


class BatchManagementTests(WorkflowBase):
    def close(self, code, planned=None, expect=200):
        r = self.client.post(f"/api/admin/batches/{code}/close/",
                             {"planned_restock_amount": planned},
                             format="json")
        self.assertEqual(r.status_code, expect, r.data)
        return r

    def test_close_blocked_by_pending_then_locks_and_opens_next(self):
        add_stock(self.variant700, "10")
        order = self.create_order(
            batch_code="5", delivery_staff_id=self.hung.id,
            cash_collector_staff_id=self.hung.id)
        self.close("5", expect=400)
        self.complete(order["id"])
        # revenue 400k, planned 300k => withdrawal 100k split 3
        r = self.close("5", planned="300000")
        data = r.data["data"]
        self.assertEqual(data["next_batch_code"], "6")
        self.assertEqual(data["current_batch_code"], "6")
        lot = data["restock_lot"]
        self.assertEqual(Decimal(lot["planned_amount"]), Decimal("300000"))
        self.assertEqual(Decimal(lot["profit_withdrawal_total"]),
                         Decimal("100000"))
        self.assertEqual(Decimal(lot["extra_capital_total"]), Decimal("0"))
        dues = sum(Decimal(c["amount_due"]) for c in lot["contributions"])
        self.assertAlmostEqual(dues, Decimal("300000"), places=1)
        # closed batch: order edit + new order/purchase into it blocked
        self.patch(order["id"], {"customer_name": "X"}, expect=400)
        r = self.client.post("/api/admin/orders/", {
            "customer_name": "A", "customer_phone": "0901",
            "shipping_address": "BH", "batch_code": "5",
            "items": [{"product_variant_id": self.variant700.id,
                       "quantity": 1}]}, format="json")
        self.assertEqual(r.status_code, 400, r.data)
        r = self.client.post("/api/admin/purchases/", {
            "batch_code": "5",
            "items": [{"product_variant_id": self.variant700.id,
                       "quantity": 1, "unit_cost": "1000"}]},
            format="json")
        self.assertEqual(r.status_code, 400, r.data)
        # online + admin defaults go to current batch 6
        r = self.anon.post("/api/orders/",
                           order_payload(self.variant700.id), format="json")
        self.assertEqual(r.status_code, 201, r.data)
        self.assertEqual(r.data["data"]["batch_code"], "6")
        new_order = self.create_order()
        self.assertEqual(new_order["batch_code"], "6")

    def test_extra_capital_and_fund_purchase_not_in_settlement(self):
        add_stock(self.variant700, "10")
        order = self.create_order(
            batch_code="7", delivery_staff_id=self.hung.id,
            cash_collector_staff_id=self.hung.id)
        self.complete(order["id"])
        # pool 400k, planned 700k => extra capital 300k split 3
        lot = self.close("7", planned="700000").data["data"]["restock_lot"]
        self.assertEqual(Decimal(lot["extra_capital_total"]),
                         Decimal("300000"))
        for c in lot["contributions"]:
            self.assertEqual(Decimal(c["extra_capital"]), Decimal("100000"))
        # buy from fund before collecting: advance split equally,
        # purchase not counted in current batch settlement cost
        r = self.client.post("/api/admin/purchases/", {
            "restock_lot_id": lot["id"], "warehouse_id": self.wh_hung.id,
            "items": [{"product_variant_id": self.variant700.id,
                       "quantity": 2, "unit_cost": "300000"}]},
            format="json")
        self.assertEqual(r.status_code, 201, r.data)
        self.assertEqual(r.data["data"]["restock_lot_id"], lot["id"])
        lots = self.client.get("/api/admin/restock-lots/").data["data"]
        lot2 = [l for l in lots if l["id"] == lot["id"]][0]
        self.assertEqual(lot2["status"], "PURCHASED")
        self.assertEqual(Decimal(lot2["advance_per_person"]),
                         Decimal("233333.33"))
        report = self.client.get(
            "/api/admin/reports/batch-settlement/?batch_code=8").data["data"]
        self.assertEqual(Decimal(report["totals"]["purchase_cost"]),
                         Decimal("0"))
        # pay contribution
        c = lot2["contributions"][0]
        r = self.client.patch(
            f"/api/admin/restock-contributions/{c['id']}/",
            {"add_paid": "100000"}, format="json")
        self.assertEqual(r.status_code, 200, r.data)
        self.assertEqual(Decimal(r.data["data"]["paid_total"]),
                         Decimal("100000"))

    def test_adjustment_slip_current_batch_fund_and_stock(self):
        add_stock(self.variant700, "5")
        r = self.client.post("/api/admin/adjustment-slips/", {
            "adjustment_type": "RETURN", "staff_id": self.hung.id,
            "warehouse_id": self.wh_hung.id,
            "product_variant_id": self.variant700.id,
            "amount": "-400000", "quantity": "1",
            "reason": "Khách trả chai đợt trước",
            "reference_batch_code": "4"}, format="json")
        self.assertEqual(r.status_code, 201, r.data)
        self.assertEqual(stock_of("JAGER-700"), Decimal("6"))
        # reason required
        r = self.client.post("/api/admin/adjustment-slips/", {
            "adjustment_type": "FUND", "amount": "1000"}, format="json")
        self.assertEqual(r.status_code, 400, r.data)


    def test_preview_planned_items_and_saved_amount_used_at_close(self):
        # Latest purchase cost 250k for variant700 (batch 11 purchase).
        r = self.client.post("/api/admin/purchases/", {
            "batch_code": "11", "warehouse_id": self.wh_hung.id,
            "items": [{"product_variant_id": self.variant700.id,
                       "quantity": 1, "unit_cost": "250000"}]},
            format="json")
        self.assertEqual(r.status_code, 201, r.data)
        add_stock(self.variant700, "10")
        order = self.create_order(
            batch_code="11", delivery_staff_id=self.hung.id,
            cash_collector_staff_id=self.hung.id)
        self.complete(order["id"])
        # pool = 400k revenue - 250k purchase = 150k.
        # Estimate 2 x latest cost 250k = 500k planned -> extra 350k.
        r = self.client.post(
            "/api/admin/batches/11/restock-preview/",
            {"items": [{"product_variant_id": self.variant700.id,
                        "quantity": 2}]}, format="json")
        self.assertEqual(r.status_code, 200, r.data)
        data = r.data["data"]
        self.assertEqual(Decimal(data["estimate_total"]), Decimal("500000"))
        self.assertEqual(data["estimate_items"][0]["cost_source"],
                         "latest_purchase")
        self.assertEqual(Decimal(data["planned_restock_amount"]),
                         Decimal("500000"))
        self.assertEqual(Decimal(data["extra_capital_total"]),
                         Decimal("350000"))
        self.assertEqual(Decimal(data["profit_withdrawal_total"]),
                         Decimal("0"))
        self.assertEqual(len(data["contributions"]), 3)
        # Manually edited amount preview: planned 100k -> withdrawal 50k.
        r = self.client.post(
            "/api/admin/batches/11/restock-preview/",
            {"planned_restock_amount": "100000"}, format="json")
        self.assertEqual(Decimal(r.data["data"]["profit_withdrawal_total"]),
                         Decimal("50000"))
        # Save planned before closing; close without amount reuses it.
        r = self.client.patch("/api/admin/batches/11/planned/",
                              {"planned_restock_amount": "100000"},
                              format="json")
        self.assertEqual(r.status_code, 200, r.data)
        self.assertEqual(
            Decimal(r.data["data"]["batch"]["planned_restock_amount"]),
            Decimal("100000"))
        r = self.client.post("/api/admin/batches/11/close/", {},
                             format="json")
        self.assertEqual(r.status_code, 200, r.data)
        lot = r.data["data"]["restock_lot"]
        self.assertEqual(Decimal(lot["planned_amount"]), Decimal("100000"))
        self.assertEqual(Decimal(lot["profit_withdrawal_total"]),
                         Decimal("50000"))
        # Closed batch: planned no longer editable.
        r = self.client.patch("/api/admin/batches/11/planned/",
                              {"planned_restock_amount": "1"},
                              format="json")
        self.assertEqual(r.status_code, 400, r.data)

    def test_lot_multiple_purchase_slips_tracked_and_filterable(self):
        add_stock(self.variant700, "10")
        order = self.create_order(
            batch_code="21", delivery_staff_id=self.hung.id,
            cash_collector_staff_id=self.hung.id)
        self.complete(order["id"])
        lot = self.close("21", planned="700000").data["data"]["restock_lot"]
        for qty, cost in ((1, "300000"), (1, "250000")):
            r = self.client.post("/api/admin/purchases/", {
                "restock_lot_id": lot["id"],
                "warehouse_id": self.wh_hung.id,
                "items": [{"product_variant_id": self.variant700.id,
                           "quantity": qty, "unit_cost": cost}]},
                format="json")
            self.assertEqual(r.status_code, 201, r.data)
            self.assertEqual(r.data["data"]["restock_lot_code"], lot["code"])
        lots = self.client.get("/api/admin/restock-lots/").data["data"]
        lot2 = [l for l in lots if l["id"] == lot["id"]][0]
        self.assertEqual(Decimal(lot2["purchased_amount"]),
                         Decimal("550000"))
        self.assertEqual(Decimal(lot2["remaining_amount"]),
                         Decimal("150000"))
        self.assertEqual(lot2["purchases_count"], 2)
        self.assertEqual(len(lot2["purchases"]), 2)
        # Nhập hàng list filtered by lot shows both slips with lot code.
        r = self.client.get(
            f"/api/admin/purchases/?restock_lot_id={lot['id']}")
        self.assertEqual(r.status_code, 200, r.data)
        rows = r.data["data"]
        if isinstance(rows, dict):
            rows = rows.get("results", [])
        self.assertEqual(len(rows), 2)
        self.assertTrue(all(row["restock_lot_code"] == lot["code"]
                            for row in rows))
