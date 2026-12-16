from django.contrib.auth import get_user_model
from django.test import TestCase, override_settings
from rest_framework.test import APIClient

from apps.users.models import LoginHistory
from tests.helpers import STAFF_PASSWORD, make_staff_user, seed_and_price


class AuthTests(TestCase):
    @classmethod
    def setUpTestData(cls):
        seed_and_price()
        cls.user = make_staff_user()

    def setUp(self):
        self.client = APIClient()

    def test_login_me_logout(self):
        response = self.client.post("/api/auth/login/", {
            "username": "sales1", "password": STAFF_PASSWORD,
        }, format="json")
        self.assertEqual(response.status_code, 200, response.data)
        self.assertEqual(response.data["data"]["username"], "sales1")
        self.assertTrue(response.data["data"]["csrf_token"])
        me = self.client.get("/api/auth/me/")
        self.assertEqual(me.status_code, 200)
        self.assertEqual(me.data["data"]["position_code"], "SALES")
        out = self.client.post("/api/auth/logout/", {}, format="json")
        self.assertEqual(out.status_code, 200)
        self.assertIn(self.client.get("/api/auth/me/").status_code, (401, 403))
        self.assertTrue(LoginHistory.objects.filter(
            user=self.user, is_success=True).exists())

    def test_wrong_password_rejected_and_recorded(self):
        response = self.client.post("/api/auth/login/", {
            "username": "sales1", "password": "wrong-password-123",
        }, format="json")
        self.assertEqual(response.status_code, 401)
        user = get_user_model().objects.get(username="sales1")
        self.assertEqual(user.failed_login_attempt, 1)
        self.assertTrue(LoginHistory.objects.filter(
            user=user, is_success=False,
            failure_reason="INVALID_CREDENTIALS").exists())

    @override_settings(LOGIN_MAX_FAILED_ATTEMPTS=3, LOGIN_LOCKOUT_MINUTES=15)
    def test_lockout_after_failed_attempts(self):
        for _ in range(3):
            self.client.post("/api/auth/login/", {
                "username": "sales1", "password": "wrong-password-123",
            }, format="json")
        user = get_user_model().objects.get(username="sales1")
        self.assertIsNotNone(user.locked_until)
        # Even the correct password is refused while locked.
        response = self.client.post("/api/auth/login/", {
            "username": "sales1", "password": STAFF_PASSWORD,
        }, format="json")
        self.assertEqual(response.status_code, 423)

    def test_me_requires_auth(self):
        self.assertIn(self.client.get("/api/auth/me/").status_code, (401, 403))

    def test_create_superuser_provisions_owner_staff(self):
        admin = get_user_model().objects.create_superuser(
            username="owner1", password="owner-password-12345")
        self.assertTrue(admin.is_staff)
        self.assertTrue(admin.is_superuser)
        self.assertEqual(admin.staff.staff_position.code, "OWNER")
