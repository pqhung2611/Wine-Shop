"""Admin notifications, audit-trail list/logging, overview charts."""
from datetime import timedelta
from decimal import Decimal

from django.test import TestCase
from django.utils import timezone
from rest_framework.test import APIClient

from api import services
from apps.audit.models import AuditLog
from apps.catalog.models import Product, ProductVariant
from apps.customer.models import Customer
from apps.orders.models import Order, OrderItem, OrderSource, OrderStatus
from apps.system.models import RestockContribution, RestockLot, SalesBatch
from apps.warehouse.models import Warehouse
from tests.helpers import add_stock, make_staff_user, seed_and_price

_order_seq = 0


def make_order(status="NEW", source="WEBSITE", customer=None,
               product_total="400000", shipping_fee="30000",
               batch_code="1", when=None, variant=None, quantity="1"):
    global _order_seq
    _order_seq += 1
    when = when or timezone.now()
    product_total = Decimal(product_total)
    shipping_fee = Decimal(shipping_fee)
    order = Order.objects.create(
        order_no=f"TST{_order_seq:06d}", customer=customer,
        order_status=services.get_or_create_lookup(
            OrderStatus, status, services.ORDER_STATUS_NAMES.get(
                status, status)),
        order_source=services.get_or_create_lookup(
            OrderSource, source, source.title()),
        customer_name=customer.full_name if customer else "Khach Test",
        customer_phone="0901234567",
        shipping_receiver_name="Khach Test",
        shipping_address="Bien Hoa",
        order_date=when,
        completed_at=when if status in ("COMPLETED", "DELIVERED")
        else None,
        product_subtotal=product_total, product_total=product_total,
        shipping_fee=shipping_fee,
        order_total=product_total + shipping_fee,
        batch_code=batch_code)
    if variant is not None:
        OrderItem.objects.create(
            order=order, product_variant=variant,
            sku_snapshot=variant.sku,
            product_name_snapshot=variant.product.name,
            quantity=Decimal(quantity),
            unit_price=product_total / Decimal(quantity),
            subtotal=product_total)
    return order


class InsightsBase(TestCase):
    @classmethod
    def setUpTestData(cls):
        cls.variant700 = seed_and_price("400000")
        cls.user = make_staff_user("insightsadmin")
        cls.other_user = make_staff_user("insightsother")
        cls.wh_hung = Warehouse.objects.get(warehouse_code="WH-HUNG-LE")

    def setUp(self):
        self.client = APIClient()
        self.client.force_authenticate(self.user)
        self.anon = APIClient()


class NotificationTests(InsightsBase):
    def notifications(self, query=""):
        response = self.client.get(f"/api/admin/notifications/{query}")
        self.assertEqual(response.status_code, 200, response.data)
        return response

    def test_new_online_order_low_stock_and_restock_shortfall(self):
        online = make_order()
        make_order(source="STORE")               # walk-in: no notify
        make_order(status="CONFIRMED")           # already handled
        add_stock(self.variant700, "3")          # alert 5 -> low
        batch = SalesBatch.objects.create(code="90", status="CLOSED")
        lot = RestockLot.objects.create(
            code="LOTEST1", source_batch=batch,
            planned_amount=Decimal("10000000"), status="COLLECTING")
        RestockContribution.objects.create(
            lot=lot, staff=self.user.staff,
            amount_due=Decimal("10000000"),
            amount_paid=Decimal("4000000"))

        response = self.notifications("?page_size=100")
        items = response.data["data"]
        by_id = {i["id"]: i for i in items}
        order_note = by_id[f"order:{online.id}"]
        self.assertEqual(order_note["type"], "NEW_ONLINE_ORDER")
        self.assertFalse(order_note["is_read"])
        self.assertEqual(order_note["data"]["order_no"], online.order_no)
        self.assertEqual(
            Decimal(order_note["data"]["order_total"]),
            Decimal("430000"))
        low = by_id[f"low_stock:{self.variant700.id}"]
        self.assertEqual(low["type"], "LOW_STOCK")
        self.assertEqual(Decimal(low["data"]["quantity"]), Decimal("3"))
        restock = by_id[f"restock_shortfall:{lot.id}"]
        self.assertEqual(restock["type"], "RESTOCK_SHORTFALL")
        self.assertEqual(Decimal(restock["data"]["shortfall"]),
                         Decimal("6000000"))
        self.assertEqual(
            Decimal(restock["data"]["contributions_remaining"][0]
                    ["remaining"]), Decimal("6000000"))
        counts = response.data["counts_by_type"]
        self.assertEqual(counts["NEW_ONLINE_ORDER"]["total"], 1)
        self.assertEqual(counts["RESTOCK_SHORTFALL"]["unread"], 1)
        self.assertGreaterEqual(response.data["unread_count"], 3)

        unread = self.client.get("/api/admin/notifications/unread-count/")
        self.assertEqual(unread.data["data"]["unread_count"],
                         response.data["unread_count"])

        # Type filter + pagination envelope.
        filtered = self.notifications(
            "?type=NEW_ONLINE_ORDER&page=1&page_size=10")
        self.assertEqual(filtered.data["count"], 1)
        self.assertEqual(filtered.data["pagination"]["total_pages"], 1)

        # Confirming the order clears its notification by itself.
        online.order_status = services.get_or_create_lookup(
            OrderStatus, "CONFIRMED", "Đã xác nhận")
        online.save(update_fields=["order_status", "updated_at"])
        items = self.notifications("?page_size=100").data["data"]
        self.assertNotIn(f"order:{online.id}",
                         {i["id"] for i in items})

    def test_mark_read_is_per_user_and_reopens_when_stock_drops(self):
        add_stock(self.variant700, "3")
        note_id = f"low_stock:{self.variant700.id}"
        marked = self.client.post(
            "/api/admin/notifications/mark-read/",
            {"ids": [note_id, "order:999999"]}, format="json")
        self.assertEqual(marked.status_code, 200, marked.data)
        self.assertEqual(marked.data["data"]["marked_read"], [note_id])
        self.assertEqual(marked.data["data"]["not_found"],
                         ["order:999999"])

        items = {i["id"]: i for i in
                 self.notifications("?page_size=100").data["data"]}
        self.assertTrue(items[note_id]["is_read"])
        unread_only = self.notifications(
            "?unread_only=true&page_size=100").data["data"]
        self.assertNotIn(note_id, {i["id"] for i in unread_only})

        # Another staff member still sees it unread.
        other = APIClient()
        other.force_authenticate(self.other_user)
        other_items = {i["id"]: i for i in other.get(
            "/api/admin/notifications/?page_size=100").data["data"]}
        self.assertFalse(other_items[note_id]["is_read"])

        # Stock drops further -> fingerprint changes -> unread again.
        add_stock(self.variant700, "1")
        items = {i["id"]: i for i in
                 self.notifications("?page_size=100").data["data"]}
        self.assertFalse(items[note_id]["is_read"])

        # Restock above the alert clears the notification entirely.
        add_stock(self.variant700, "50")
        items = self.notifications("?page_size=100").data["data"]
        self.assertNotIn(note_id, {i["id"] for i in items})

    def test_mark_all_read_and_validation(self):
        online = make_order()
        single = self.client.post(
            f"/api/admin/notifications/order:{online.id}/read/", {},
            format="json")
        self.assertEqual(single.status_code, 200, single.data)
        self.assertEqual(single.data["data"]["marked_read"],
                         [f"order:{online.id}"])
        response = self.client.post(
            "/api/admin/notifications/mark-all-read/", {}, format="json")
        self.assertEqual(response.status_code, 200, response.data)
        self.assertEqual(response.data["data"]["unread_count"], 0)
        bad = self.client.post("/api/admin/notifications/mark-read/",
                               {}, format="json")
        self.assertEqual(bad.status_code, 400)
        bad_type = self.client.get("/api/admin/notifications/?type=NOPE")
        self.assertEqual(bad_type.status_code, 400)
        self.assertIn(self.anon.get("/api/admin/notifications/")
                      .status_code, (401, 403))


class AuditLogTests(InsightsBase):
    def test_key_actions_are_logged(self):
        # Order status change.
        order = make_order(source="STORE")
        patched = self.client.patch(
            f"/api/admin/orders/{order.id}/",
            {"status_code": "CONFIRMED"}, format="json")
        self.assertEqual(patched.status_code, 200, patched.data)
        log = AuditLog.objects.get(entity_name="orders",
                                   entity_id=order.id,
                                   action="STATUS_CHANGED")
        self.assertEqual(log.changed_by, self.user)
        self.assertEqual(log.new_data["from_status"], "NEW")
        self.assertEqual(log.new_data["to_status"], "CONFIRMED")

        # Product price edit records old -> new per variant.
        product = Product.objects.get(slug="jagermeister")
        detail = self.client.get(f"/api/admin/products/{product.id}/")
        variants = [{
            "id": v["id"], "sku": v["sku"],
            "sale_price": "450000" if v["sku"] == "JAGER-700"
            else v["sale_price"],
            "is_active": True, "is_default": v["is_default"],
        } for v in detail.data["data"]["variants"]]
        patched = self.client.patch(
            f"/api/admin/products/{product.id}/",
            {"variants": variants}, format="json")
        self.assertEqual(patched.status_code, 200, patched.data)
        log = AuditLog.objects.filter(
            entity_name="products", entity_id=product.id,
            action="UPDATE").latest("id")
        changes = {(c["sku"], c["field"]): (c["old"], c["new"])
                   for c in log.new_data["price_changes"]}
        self.assertEqual(changes[("JAGER-700", "sale_price")],
                         ("400000.00", "450000.00"))

        # Stock adjustment.
        add_stock(self.variant700, "10")
        adjusted = self.client.post(
            "/api/admin/inventory/adjustments/", {
                "warehouse_id": self.wh_hung.id,
                "items": [{"product_variant_id": self.variant700.id,
                           "actual_quantity": "8"}],
            }, format="json")
        self.assertEqual(adjusted.status_code, 201, adjusted.data)
        log = AuditLog.objects.get(entity_name="stock_adjustments",
                                   action="CREATED")
        self.assertEqual(log.module_code, "INVENTORY")
        self.assertEqual(log.new_data["items"][0]["sku"], "JAGER-700")
        self.assertEqual(
            Decimal(log.new_data["items"][0]["adjustment_quantity"]),
            Decimal("-2"))

        # Batch close.
        SalesBatch.objects.create(code="91", status="OPEN")
        closed = self.client.post("/api/admin/batches/91/close/", {},
                                  format="json")
        self.assertEqual(closed.status_code, 200, closed.data)
        log = AuditLog.objects.get(entity_name="sales_batches",
                                   action="CLOSED")
        self.assertEqual(log.new_data["code"], "91")
        self.assertEqual(log.old_data["status"], "OPEN")

    def test_list_filters_pagination_and_read_receipts_hidden(self):
        now = timezone.now()
        for i in range(3):
            AuditLog.objects.create(
                module_code="ORDER", entity_name="orders",
                entity_id=100 + i, action="UPDATED",
                changed_by=self.user, changed_at=now,
                new_data={"order_no": f"SO{i}"})
        AuditLog.objects.create(
            module_code="CATALOG", entity_name="products", entity_id=5,
            action="DELETE", changed_by=self.other_user,
            changed_at=now - timedelta(days=10))
        AuditLog.objects.create(
            module_code="NOTIFICATION", entity_name="order", entity_id=1,
            action="READ", changed_by=self.user, changed_at=now,
            new_data={"notification_id": "order:1",
                      "fingerprint": "NEW"})

        response = self.client.get("/api/admin/audit-logs/?page_size=2")
        self.assertEqual(response.status_code, 200, response.data)
        self.assertEqual(response.data["count"], 4)  # receipt hidden
        self.assertEqual(len(response.data["data"]), 2)
        row = response.data["data"][0]
        self.assertEqual(row["username"], self.user.username)
        self.assertIn("changed_at", row)

        by_user = self.client.get(
            f"/api/admin/audit-logs/?user_id={self.other_user.id}")
        self.assertEqual(by_user.data["count"], 1)
        self.assertEqual(by_user.data["data"][0]["action"], "DELETE")

        by_action_entity = self.client.get(
            "/api/admin/audit-logs/?action=UPDATED&entity=orders"
            "&entity_id=101")
        self.assertEqual(by_action_entity.data["count"], 1)

        today = timezone.localdate().isoformat()
        by_date = self.client.get(
            f"/api/admin/audit-logs/?date_from={today}&date_to={today}")
        self.assertEqual(by_date.data["count"], 3)

        with_receipts = self.client.get(
            "/api/admin/audit-logs/?include_notifications=true")
        self.assertEqual(with_receipts.data["count"], 5)

        filters = self.client.get("/api/admin/audit-logs/filters/")
        self.assertIn("UPDATED", filters.data["data"]["actions"])
        self.assertIn("orders", filters.data["data"]["entities"])
        self.assertIn(self.user.username,
                      {u["username"]
                       for u in filters.data["data"]["users"]})


class OverviewChartTests(InsightsBase):
    def test_charts_revenue_excludes_shipping(self):
        now = timezone.now()
        today = timezone.localdate()
        yesterday = now - timedelta(days=1)
        # Completed today: goods 400k + ship 30k; yesterday: 200k.
        make_order(status="COMPLETED", source="STORE",
                   product_total="400000", shipping_fee="30000",
                   batch_code="2", when=now, variant=self.variant700,
                   quantity="1")
        make_order(status="COMPLETED", source="STORE",
                   product_total="200000", shipping_fee="20000",
                   batch_code="1", when=yesterday,
                   variant=self.variant700, quantity="1")
        # Not completed / cancelled never count as revenue.
        make_order(status="SHIPPING", source="STORE",
                   product_total="999000", batch_code="2", when=now)
        make_order(status="CANCELLED", source="STORE",
                   product_total="888000", batch_code="2", when=now)

        # New VIP inside range: 5th completed order lands today.
        vip = Customer.objects.create(
            customer_code="KH-VIP1", full_name="Khach VIP",
            phone="0909999999")
        for days_ago in (4, 3, 2, 1, 0):
            make_order(status="COMPLETED", source="STORE", customer=vip,
                       product_total="100000", shipping_fee="0",
                       batch_code="2",
                       when=now - timedelta(days=days_ago))
        # VIP long before the range: not "new".
        old_vip = Customer.objects.create(
            customer_code="KH-VIP2", full_name="Khach VIP Cu",
            phone="0908888888")
        for days_ago in (50, 49, 48, 47, 46):
            make_order(status="COMPLETED", source="STORE",
                       customer=old_vip, product_total="100000",
                       shipping_fee="0", batch_code="1",
                       when=now - timedelta(days=days_ago))

        response = self.client.get(
            "/api/admin/overview/charts/?days=7")
        self.assertEqual(response.status_code, 200, response.data)
        data = response.data["data"]
        self.assertEqual(len(data["revenue_by_day"]), 7)
        by_date = {r["date"]: r for r in data["revenue_by_day"]}
        # Today: 400k (order) + 100k (VIP's 5th) goods, ship separate.
        self.assertEqual(Decimal(by_date[today.isoformat()]["revenue"]),
                         Decimal("500000"))
        self.assertEqual(
            Decimal(by_date[today.isoformat()]["shipping_fee"]),
            Decimal("30000"))
        yesterday_key = (today - timedelta(days=1)).isoformat()
        self.assertEqual(Decimal(by_date[yesterday_key]["revenue"]),
                         Decimal("300000"))  # 200k + VIP 100k
        # Zero-filled day with no completions.
        empty_key = (today - timedelta(days=6)).isoformat()
        self.assertEqual(Decimal(by_date[empty_key]["revenue"]),
                         Decimal("0"))
        self.assertEqual(Decimal(data["totals"]["revenue"]),
                         Decimal("1100000"))  # 600k + 5 x 100k VIP

        by_batch = {r["batch_code"]: r
                    for r in data["revenue_by_batch"]}
        # Batch 2: 400k + 5x100k; batch 1 all-time incl. old VIP.
        self.assertEqual(Decimal(by_batch["2"]["revenue"]),
                         Decimal("900000"))
        self.assertEqual(Decimal(by_batch["1"]["revenue"]),
                         Decimal("700000"))
        self.assertEqual(
            [r["batch_code"] for r in data["revenue_by_batch"]],
            ["1", "2"])

        top = data["top_products"]
        self.assertEqual(top[0]["product_id"],
                         self.variant700.product_id)
        self.assertEqual(Decimal(top[0]["quantity_sold"]), Decimal("2"))
        self.assertEqual(Decimal(top[0]["revenue"]),
                         Decimal("600000"))

        self.assertEqual(data["new_vip_count"], 1)
        self.assertEqual(data["new_vip_customers"][0]["customer_id"],
                         vip.id)
        self.assertEqual(
            data["new_vip_customers"][0]["completed_orders"], 5)

    def test_charts_range_validation(self):
        self.assertEqual(self.client.get(
            "/api/admin/overview/charts/?days=0").status_code, 400)
        self.assertEqual(self.client.get(
            "/api/admin/overview/charts/?days=abc").status_code, 400)
        self.assertEqual(self.client.get(
            "/api/admin/overview/charts/"
            "?date_from=2026-01-10&date_to=2026-01-01").status_code, 400)
        ok = self.client.get(
            "/api/admin/overview/charts/"
            "?date_from=2026-01-01&date_to=2026-01-31")
        self.assertEqual(ok.status_code, 200, ok.data)
        self.assertEqual(len(ok.data["data"]["revenue_by_day"]), 31)
        self.assertIn(self.anon.get("/api/admin/overview/charts/")
                      .status_code, (401, 403))
        self.assertIn(self.anon.get("/api/admin/audit-logs/")
                      .status_code, (401, 403))
