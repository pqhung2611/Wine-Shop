"""Customer identity (phone / Facebook / TikTok / Zalo / guest),
completion-only loyalty points with ledger, tiers, merge/assign."""

from decimal import Decimal

from django.db import IntegrityError, transaction
from django.test import TestCase
from rest_framework.test import APIClient

from apps.customer.models import (
    Customer, CustomerContact, LoyaltyPointTransaction,
    normalize_contact_handle,
)
from apps.orders.models import Order
from apps.staff.models import Staff
from tests.helpers import add_stock, make_staff_user, seed_and_price


class CustomerBase(TestCase):
    @classmethod
    def setUpTestData(cls):
        cls.variant = seed_and_price("500000")
        add_stock(cls.variant, "1000")
        cls.user = make_staff_user()
        cls.delivery = Staff.objects.get(staff_code="EMP-HUNG-LE")

    def setUp(self):
        self.client = APIClient()
        self.client.force_authenticate(self.user)
        self.anon = APIClient()

    def create_order(self, quantity=1, **overrides):
        payload = {
            "items": [{"product_variant_id": self.variant.id,
                       "quantity": quantity}],
            "delivery_staff_id": self.delivery.id,
        }
        payload.update(overrides)
        response = self.client.post("/api/admin/orders/", payload,
                                    format="json")
        self.assertEqual(response.status_code, 201, response.data)
        return response.data["data"]

    def patch_order(self, order_id, payload, expect=200):
        response = self.client.patch(
            f"/api/admin/orders/{order_id}/", payload, format="json")
        self.assertEqual(response.status_code, expect, response.data)
        return response

    def complete(self, order_id):
        order = Order.objects.get(pk=order_id)
        flow = ["NEW", "CONFIRMED", "PREPARING", "SHIPPING", "COMPLETED"]
        current = flow.index(order.order_status.code)
        for code in flow[current + 1:]:
            self.patch_order(order_id, {"status_code": code})
        return Order.objects.get(pk=order_id)

    def completed_order(self, quantity=1, **overrides):
        order = self.create_order(quantity=quantity, **overrides)
        return self.complete(order["id"])


class IdentityTests(CustomerBase):
    def test_contact_only_profile_normalized_and_reused(self):
        first = self.create_order(
            customer_name="Chi Facebook", contact_platform="FB",
            contact_handle="https://facebook.com/@Chi.Shop/",
            shipping_address="1 Duong A")
        self.assertFalse(first["is_guest"])
        self.assertEqual(first["contact_platform"], "FACEBOOK")
        self.assertEqual(first["contact_handle"], "chi.shop")
        customer = Customer.objects.get()
        self.assertIsNone(customer.phone)
        self.assertEqual(
            customer.contacts.get().normalized_value, "chi.shop")

        second = self.create_order(
            customer_name="Ten Khac", contact_platform="facebook",
            contact_handle="@CHI.SHOP", shipping_address="2 Duong B")
        self.assertEqual(second["customer_id"], customer.id)
        self.assertEqual(Customer.objects.count(), 1)
        # Snapshot keeps the name given on each order.
        self.assertEqual(second["customer_name"], "Ten Khac")
        self.assertIsNone(second["customer_phone"])

    def test_phone_attaches_to_contact_profile_and_vice_versa(self):
        self.create_order(contact_platform="TIKTOK",
                          contact_handle="@tiktok.user",
                          customer_name="Tik Toker")
        customer = Customer.objects.get()
        self.assertIsNone(customer.phone)
        # Same handle + a phone: phone is learned by the profile.
        self.create_order(contact_platform="TikTok",
                          contact_handle="tiktok.com/@TikTok.User",
                          customer_phone="+84 901 234 567")
        customer.refresh_from_db()
        self.assertEqual(customer.phone, "0901234567")
        # Phone-only order (different formatting) reuses the profile
        # and can attach a Zalo handle.
        order = self.create_order(customer_phone="0901.234.567",
                                  contact_platform="ZALO",
                                  contact_handle="0901234567")
        self.assertEqual(order["customer_id"], customer.id)
        self.assertEqual(Customer.objects.count(), 1)
        self.assertEqual(
            set(customer.contacts.values_list(
                "contact_platform__code", flat=True)),
            {"TIKTOK", "ZALO"})

    def test_conflicting_phone_and_contact_rejected(self):
        self.create_order(customer_name="A", customer_phone="0901111111")
        self.create_order(customer_name="B", contact_platform="FACEBOOK",
                          contact_handle="b.user")
        response = self.client.post("/api/admin/orders/", {
            "customer_phone": "0901111111",
            "contact_platform": "FACEBOOK",
            "contact_handle": "b.user",
            "items": [{"product_variant_id": self.variant.id,
                       "quantity": 1}],
        }, format="json")
        self.assertEqual(response.status_code, 400, response.data)
        self.assertEqual(len(
            response.data["errors"]["conflicting_customer_ids"]), 2)
        self.assertEqual(Order.objects.count(), 2)

    def test_customer_id_order_snapshots_profile(self):
        created = self.create_order(
            customer_name="Anh Ba", customer_phone="0902222222",
            shipping_address="Dia chi cu 123")
        customer_id = created["customer_id"]
        order = self.create_order(customer_id=customer_id)
        self.assertEqual(order["customer_name"], "Anh Ba")
        self.assertEqual(order["customer_phone"], "0902222222")
        # Latest address is snapshotted when none is given.
        self.assertEqual(order["shipping_address"], "Dia chi cu 123")

    def test_phone_nullable_but_unique_when_present(self):
        Customer.objects.create(customer_code="CUS9000001",
                                full_name="No Phone 1")
        Customer.objects.create(customer_code="CUS9000002",
                                full_name="No Phone 2", phone="")
        self.assertEqual(
            Customer.objects.filter(phone__isnull=True).count(), 2)
        Customer.objects.create(customer_code="CUS9000003",
                                full_name="Has Phone", phone="0903333333")
        with self.assertRaises(IntegrityError):
            with transaction.atomic():
                Customer.objects.create(
                    customer_code="CUS9000004", full_name="Dupe",
                    phone="+84903333333")

    def test_public_guest_and_contact_orders(self):
        guest = self.anon.post("/api/orders/", {
            "customer_name": "Khach Web",
            "shipping_address": "9 Duong Web",
            "items": [{"product_variant_id": self.variant.id,
                       "quantity": 1}],
        }, format="json")
        self.assertEqual(guest.status_code, 201, guest.data)
        self.assertTrue(guest.data["data"]["is_guest"])
        self.assertIsNone(guest.data["data"]["customer_id"])
        self.assertEqual(Customer.objects.count(), 0)

        contact = self.anon.post("/api/orders/", {
            "customer_name": "Khach FB",
            "contact_platform": "FACEBOOK",
            "contact_handle": "fb.khach",
            "shipping_address": "10 Duong Web",
            "items": [{"product_variant_id": self.variant.id,
                       "quantity": 1}],
        }, format="json")
        self.assertEqual(contact.status_code, 201, contact.data)
        self.assertFalse(contact.data["data"]["is_guest"])
        self.assertEqual(Customer.objects.get().phone, None)


class PointsTests(CustomerBase):
    def test_points_only_on_completed_excl_shipping(self):
        order = self.create_order(
            customer_name="Diem", customer_phone="0904444444",
            quantity=2, discount_amount="100000",
            shipping_fee="50000")
        # product_total = 1,000,000 - 100,000 = 900,000 -> 90 points;
        # shipping must not count.
        self.assertEqual(Decimal(order["product_total"]),
                         Decimal("900000"))
        customer = Customer.objects.get()
        self.assertEqual(customer.loyalty_points, 0)
        self.assertEqual(order["points_earned"], 0)

        completed = self.complete(order["id"])
        customer.refresh_from_db()
        self.assertEqual(customer.loyalty_points, 90)
        self.assertEqual(completed.loyalty_points_awarded, 90)
        txn = LoyaltyPointTransaction.objects.get()
        self.assertEqual((txn.transaction_type, txn.points,
                          txn.balance_after), ("EARN", 90, 90))
        self.assertEqual(txn.order_id, order["id"])

        # Leaving COMPLETED reverses exactly; re-completing re-earns.
        self.patch_order(order["id"], {"status_code": "SHIPPING"})
        customer.refresh_from_db()
        self.assertEqual(customer.loyalty_points, 0)
        self.patch_order(order["id"], {"status_code": "COMPLETED"})
        customer.refresh_from_db()
        self.assertEqual(customer.loyalty_points, 90)
        # Cancelling a completed order also reverses.
        self.patch_order(order["id"], {"status_code": "CANCELLED"})
        customer.refresh_from_db()
        self.assertEqual(customer.loyalty_points, 0)
        types = list(LoyaltyPointTransaction.objects.order_by("id")
                     .values_list("transaction_type", "points"))
        self.assertEqual(types, [("EARN", 90), ("REVERSE", -90),
                                 ("EARN", 90), ("REVERSE", -90)])

    def test_guest_order_earns_nothing_until_assigned(self):
        order = self.create_order(customer_name="Khach Le",
                                  shipping_address="Cho")
        self.assertTrue(order["is_guest"])
        self.complete(order["id"])
        self.assertEqual(Customer.objects.count(), 0)
        self.assertEqual(
            Order.objects.get(pk=order["id"]).loyalty_points_awarded, 0)

        customer = Customer.objects.create(
            customer_code="CUS9000010", full_name="Chu Nhan",
            phone="0905555555")
        response = self.client.post(
            f"/api/admin/customers/{customer.id}/assign-guest-orders/",
            {"order_ids": [order["id"]]}, format="json")
        self.assertEqual(response.status_code, 200, response.data)
        self.assertEqual(response.data["data"]["points_awarded"], 50)
        customer.refresh_from_db()
        self.assertEqual(customer.loyalty_points, 50)
        self.assertEqual(
            Order.objects.get(pk=order["id"]).customer_id, customer.id)
        txn = LoyaltyPointTransaction.objects.get()
        self.assertEqual((txn.transaction_type, txn.points), ("EARN", 50))

    def test_redeem_records_history(self):
        self.completed_order(customer_name="Doi Diem",
                             customer_phone="0906666666", quantity=2)
        customer = Customer.objects.get()
        self.assertEqual(customer.loyalty_points, 100)
        response = self.client.post(
            f"/api/admin/customers/{customer.id}/redeem-points/",
            {"points": 30, "note": "Giam gia"}, format="json")
        self.assertEqual(response.status_code, 201, response.data)
        self.assertEqual(response.data["data"]["loyalty_points"], 70)
        history = response.data["data"]["points_history"]
        self.assertEqual(history[0]["transaction_type"], "REDEEM")
        self.assertEqual(history[0]["points"], -30)
        self.assertEqual(history[0]["balance_after"], 70)


class TierAndListTests(CustomerBase):
    def _customer_with_completed(self, name, phone, count, quantity=1):
        for _ in range(count):
            self.completed_order(customer_name=name,
                                 customer_phone=phone, quantity=quantity)
        return Customer.objects.get(phone=phone)

    def test_tier_defaults_and_filter(self):
        moi = self._customer_with_completed("Moi", "0907000001", 1)
        quen = self._customer_with_completed("Quen", "0907000002", 2)
        vip_orders = self._customer_with_completed(
            "Vip Don", "0907000003", 5)
        # 1 completed order of 10 x 500k = 5,000,000 -> VIP by amount.
        vip_amount = self._customer_with_completed(
            "Vip Tien", "0907000004", 1, quantity=10)

        listing = self.client.get("/api/admin/customers/?page_size=50")
        self.assertEqual(listing.status_code, 200, listing.data)
        by_id = {row["id"]: row for row in listing.data["data"]}
        self.assertEqual(by_id[moi.id]["tier"], "MOI")
        self.assertEqual(by_id[moi.id]["tier_label"], "Mới")
        self.assertEqual(by_id[quen.id]["tier"], "QUEN")
        self.assertEqual(by_id[quen.id]["completed_orders"], 2)
        self.assertEqual(by_id[vip_orders.id]["tier"], "VIP")
        self.assertEqual(by_id[vip_amount.id]["tier"], "VIP")
        self.assertEqual(
            Decimal(by_id[vip_amount.id]["total_product_amount"]),
            Decimal("5000000"))
        self.assertEqual(by_id[vip_amount.id]["total_items"], 10)
        self.assertFalse(by_id[moi.id]["is_guest"])

        vip_only = self.client.get("/api/admin/customers/?tier=VIP")
        self.assertEqual(
            {row["id"] for row in vip_only.data["data"]},
            {vip_orders.id, vip_amount.id})
        quen_only = self.client.get("/api/admin/customers/?tier=quen")
        self.assertEqual(
            [row["id"] for row in quen_only.data["data"]], [quen.id])

    def test_tier_thresholds_configurable(self):
        customer = self._customer_with_completed(
            "Hai Don", "0907000010", 2)
        detail = self.client.get(f"/api/admin/customers/{customer.id}/")
        self.assertEqual(detail.data["data"]["tier"], "QUEN")

        settings = self.client.get("/api/admin/customers/tier-settings/")
        self.assertEqual(
            settings.data["data"]["quen_min_completed_orders"], 2)
        updated = self.client.patch(
            "/api/admin/customers/tier-settings/",
            {"quen_min_completed_orders": 3,
             "vip_min_product_total": "2000000"}, format="json")
        self.assertEqual(updated.status_code, 200, updated.data)
        detail = self.client.get(f"/api/admin/customers/{customer.id}/")
        # 2 orders < 3 for Quen, but 1,000,000 < 2,000,000 for VIP.
        self.assertEqual(detail.data["data"]["tier"], "MOI")

    def test_search_by_contact_and_guest_summary(self):
        self.create_order(customer_name="Chi FB",
                          contact_platform="FACEBOOK",
                          contact_handle="chi.fb.shop")
        guest = self.create_order(customer_name="Le", quantity=2)
        self.complete(guest["id"])

        found = self.client.get("/api/admin/customers/?search=chi.fb")
        self.assertEqual(len(found.data["data"]), 1)
        self.assertEqual(found.data["data"][0]["contacts"][0]["platform"],
                         "FACEBOOK")

        listing = self.client.get(
            "/api/admin/customers/?include_guest_summary=true")
        summary = listing.data["guest_summary"]
        self.assertTrue(summary["is_guest"])
        self.assertEqual(summary["tier"], "GUEST")
        self.assertEqual(summary["completed_orders"], 1)
        self.assertEqual(Decimal(summary["total_product_amount"]),
                         Decimal("1000000"))
        self.assertTrue(any(row["is_guest"]
                            for row in listing.data["data"]))

        guest_orders = self.client.get(
            "/api/admin/customers/guest-orders/?status=COMPLETED")
        self.assertEqual(len(guest_orders.data["data"]), 1)
        self.assertTrue(guest_orders.data["data"][0]["is_guest"])
        admin_orders = self.client.get("/api/admin/orders/?guest=true")
        self.assertEqual(len(admin_orders.data["data"]), 1)


class DetailPatchMergeTests(CustomerBase):
    def test_detail_stats_top_products_history(self):
        self.completed_order(
            customer_name="Chi Tiet", customer_phone="0908000001",
            quantity=3, shipping_address="Dia chi 1")
        self.completed_order(
            customer_name="Chi Tiet", customer_phone="0908000001",
            quantity=1, shipping_address="Dia chi 2")
        customer = Customer.objects.get()
        response = self.client.get(f"/api/admin/customers/{customer.id}/")
        self.assertEqual(response.status_code, 200, response.data)
        data = response.data["data"]
        self.assertEqual(data["completed_orders"], 2)
        self.assertEqual(Decimal(data["total_product_amount"]),
                         Decimal("2000000"))
        self.assertEqual(data["total_items"], 4)
        self.assertEqual(data["latest_address"], "Dia chi 2")
        self.assertIsNotNone(data["first_order_at"])
        self.assertIsNotNone(data["last_order_at"])
        self.assertEqual(data["top_products"][0]["quantity"], 4)
        self.assertEqual(len(data["orders"]), 2)
        self.assertEqual(
            [h["transaction_type"] for h in data["points_history"]],
            ["EARN", "EARN"])
        self.assertEqual(data["loyalty_points"], 200)

    def test_patch_note_offer_phone_contacts(self):
        self.create_order(customer_name="Sua", customer_phone="0908000002")
        customer = Customer.objects.get()
        response = self.client.patch(
            f"/api/admin/customers/{customer.id}/", {
                "note": "Khach hay mua cuoi tuan",
                "offer_note": "Free ship duoi 5km",
                "phone": "+84 908 000 099",
                "contacts": [
                    {"platform": "FACEBOOK", "handle": "@Sua.Shop"},
                    {"platform": "ZALO", "handle": "0908000099"},
                ],
            }, format="json")
        self.assertEqual(response.status_code, 200, response.data)
        data = response.data["data"]
        self.assertEqual(data["note"], "Khach hay mua cuoi tuan")
        self.assertEqual(data["offer_note"], "Free ship duoi 5km")
        self.assertEqual(data["phone"], "0908000099")
        self.assertEqual(
            {(c["platform"], c["handle"]) for c in data["contacts"]},
            {("FACEBOOK", "sua.shop"), ("ZALO", "0908000099")})

        # Clearing phone/contacts is allowed (contact-only -> neither).
        response = self.client.patch(
            f"/api/admin/customers/{customer.id}/",
            {"phone": None, "contacts": []}, format="json")
        self.assertEqual(response.status_code, 200, response.data)
        self.assertIsNone(response.data["data"]["phone"])
        self.assertEqual(response.data["data"]["contacts"], [])

    def test_patch_duplicate_phone_or_contact_rejected(self):
        self.create_order(customer_name="Mot", customer_phone="0908000003",
                          contact_platform="FACEBOOK",
                          contact_handle="mot.shop")
        self.create_order(customer_name="Hai", customer_phone="0908000004")
        hai = Customer.objects.get(phone="0908000004")
        response = self.client.patch(
            f"/api/admin/customers/{hai.id}/",
            {"phone": "0908000003"}, format="json")
        self.assertEqual(response.status_code, 400, response.data)
        response = self.client.patch(
            f"/api/admin/customers/{hai.id}/",
            {"contacts": [{"platform": "FACEBOOK",
                           "handle": "mot.shop"}]}, format="json")
        self.assertEqual(response.status_code, 400, response.data)
        self.assertIn("possible_duplicates", response.data["errors"])

    def test_possible_duplicates_warning(self):
        self.create_order(customer_name="Nguyen Van Trung",
                          customer_phone="0908000005")
        self.create_order(customer_name="Nguyễn Văn Trung",
                          contact_platform="FACEBOOK",
                          contact_handle="trung.fb")
        listing = self.client.get("/api/admin/customers/?page_size=50")
        for row in listing.data["data"]:
            self.assertEqual(len(row["possible_duplicates"]), 1, row)
            self.assertIn("same_name",
                          row["possible_duplicates"][0]["reasons"])

    def test_merge_moves_orders_points_contacts(self):
        self.completed_order(customer_name="Target",
                             customer_phone="0908000006", quantity=2)
        self.completed_order(customer_name="Source",
                             contact_platform="TIKTOK",
                             contact_handle="source.tt", quantity=1)
        target = Customer.objects.get(phone="0908000006")
        source = Customer.objects.exclude(pk=target.pk).get()
        self.assertEqual(target.loyalty_points, 100)
        self.assertEqual(source.loyalty_points, 50)

        response = self.client.post(
            f"/api/admin/customers/{target.id}/merge/",
            {"source_id": source.id}, format="json")
        self.assertEqual(response.status_code, 200, response.data)
        data = response.data["data"]
        self.assertEqual(data["merged_source_id"], source.id)
        self.assertEqual(data["completed_orders"], 2)
        self.assertEqual(data["loyalty_points"], 150)
        self.assertEqual(
            {(c["platform"], c["handle"]) for c in data["contacts"]},
            {("TIKTOK", "source.tt")})
        source.refresh_from_db()
        self.assertIsNotNone(source.deleted_at)
        self.assertEqual(
            Order.objects.filter(customer=target).count(), 2)
        # History moved too: both EARN rows now belong to target.
        self.assertEqual(
            LoyaltyPointTransaction.objects.filter(
                customer=target, transaction_type="EARN").count(), 2)
        listing = self.client.get("/api/admin/customers/")
        self.assertEqual(len(listing.data["data"]), 1)

    def test_assign_guest_orders_validation(self):
        owned = self.create_order(customer_name="Co Chu",
                                  customer_phone="0908000007")
        customer = Customer.objects.get()
        response = self.client.post(
            f"/api/admin/customers/{customer.id}/assign-guest-orders/",
            {"order_ids": [owned["id"]]}, format="json")
        self.assertEqual(response.status_code, 400, response.data)
        response = self.client.post(
            f"/api/admin/customers/{customer.id}/assign-guest-orders/",
            {"order_ids": [999999]}, format="json")
        self.assertEqual(response.status_code, 400, response.data)


class ExtraCustomerTests(CustomerBase):
    def test_handle_normalization_variants(self):
        self.assertEqual(
            normalize_contact_handle(
                "FACEBOOK", "https://www.facebook.com/profile.php?id=1000123"),
            "1000123")
        self.assertEqual(
            normalize_contact_handle(
                "TIKTOK", "https://tiktok.com/@Shop.User/video/999"),
            "shop.user")
        self.assertEqual(
            normalize_contact_handle("ZALO", "zalo.me/0901234567"),
            "0901234567")

    def test_merge_source_phone_into_contact_only_target(self):
        self.completed_order(customer_name="Target FB",
                             contact_platform="FACEBOOK",
                             contact_handle="target.fb")
        self.completed_order(customer_name="Source Phone",
                             customer_phone="0909000001")
        target = Customer.objects.get(contacts__isnull=False)
        source = Customer.objects.get(phone="0909000001")
        response = self.client.post(
            f"/api/admin/customers/{target.id}/merge/",
            {"source_id": source.id}, format="json")
        self.assertEqual(response.status_code, 200, response.data)
        self.assertEqual(response.data["data"]["phone"], "0909000001")
        self.assertEqual(response.data["data"]["loyalty_points"], 100)

    def test_create_customer_endpoint_and_duplicate(self):
        response = self.client.post("/api/admin/customers/", {
            "full_name": "Tao Moi", "contact_platform": "ZALO",
            "contact_handle": "0909000002", "offer_note": "Tang ly",
        }, format="json")
        self.assertEqual(response.status_code, 201, response.data)
        self.assertIsNone(response.data["data"]["phone"])
        self.assertEqual(response.data["data"]["offer_note"], "Tang ly")
        dupe = self.client.post("/api/admin/customers/", {
            "full_name": "Trung", "contact_platform": "ZALO",
            "contact_handle": "zalo.me/0909000002",
        }, format="json")
        self.assertEqual(dupe.status_code, 400, dupe.data)

    def test_order_patch_reassign_customer_transfers_points(self):
        order = self.completed_order(customer_name="Cu",
                                     customer_phone="0909000003")
        old = Customer.objects.get(phone="0909000003")
        self.assertEqual(old.loyalty_points, 50)
        new = Customer.objects.create(
            customer_code="CUS9000020", full_name="Moi",
            phone="0909000004")
        self.patch_order(order.id, {"customer_id": new.id})
        old.refresh_from_db(); new.refresh_from_db()
        self.assertEqual(old.loyalty_points, 0)
        self.assertEqual(new.loyalty_points, 50)
        # Back to guest reverses again.
        self.patch_order(order.id, {"customer_id": None})
        new.refresh_from_db()
        self.assertEqual(new.loyalty_points, 0)
        self.assertIsNone(Order.objects.get(pk=order.id).customer_id)
