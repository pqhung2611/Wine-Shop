from decimal import Decimal

from django.contrib.auth import get_user_model
from django.core.management import call_command

from apps.catalog.models import ProductVariant

STAFF_PASSWORD = "correct-horse-battery-42"


def seed_and_price(price="500000"):
    call_command("seed_initial_data", verbosity=0)
    variant = ProductVariant.objects.get(sku="JAGER-700")
    variant.sale_price = Decimal(price)
    variant.save(update_fields=["sale_price", "updated_at"])
    return variant


def make_staff_user(username="sales1", password=STAFF_PASSWORD,
                    position_code="SALES"):
    return get_user_model().objects.create_user(
        username=username, password=password, position_code=position_code)


def order_payload(variant_id, **overrides):
    payload = {
        "customer_name": "Nguyen Van A",
        "customer_phone": "0901234567",
        "shipping_address": "1 Duong Mau, Quan 1, TP.HCM",
        "items": [{"product_variant_id": variant_id, "quantity": 2}],
    }
    payload.update(overrides)
    return payload
