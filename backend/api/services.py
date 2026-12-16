"""Business services shared by API views: document numbers, inventory
ledger, lookup provisioning, captcha verification, order email."""

import json
import logging
import re
import urllib.parse
import urllib.request
from decimal import Decimal

from django.conf import settings
from django.core.mail import send_mail
from django.db import transaction
from django.db.models import F
from django.utils import timezone

logger = logging.getLogger(__name__)

CENT = Decimal("0.01")


def money(value):
    return Decimal(value or 0).quantize(CENT)


def next_code(model, field, prefix, width=6):
    """Next sequential document number, e.g. SO000001.

    Derived from the highest existing numeric suffix; callers run inside a
    transaction and the unique constraint is the final guard.
    """
    pattern = re.compile(rf"^{re.escape(prefix)}(\d+)$")
    highest = 0
    for value in model.objects.filter(**{f"{field}__startswith": prefix}).values_list(field, flat=True):
        match = pattern.match(value or "")
        if match:
            highest = max(highest, int(match.group(1)))
    return f"{prefix}{highest + 1:0{width}d}"


def get_or_create_lookup(model, code, name=None):
    obj, _ = model.objects.get_or_create(
        code=code, defaults={"name": name or code.replace("_", " ").title()}
    )
    return obj


def client_ip(request):
    forwarded = request.META.get("HTTP_X_FORWARDED_FOR", "")
    if forwarded and getattr(settings, "SECURE_PROXY_SSL_HEADER", None):
        return forwarded.split(",")[0].strip()[:50]
    return (request.META.get("REMOTE_ADDR") or "")[:50] or None


def verify_turnstile(token, request):
    """Return True when captcha is disabled or the token verifies."""
    secret = getattr(settings, "TURNSTILE_SECRET", "")
    if not secret:
        return True
    if not token:
        return False
    data = urllib.parse.urlencode({
        "secret": secret,
        "response": token,
        "remoteip": client_ip(request) or "",
    }).encode()
    req = urllib.request.Request(settings.TURNSTILE_VERIFY_URL, data=data)
    try:
        with urllib.request.urlopen(req, timeout=5) as response:
            payload = json.loads(response.read().decode("utf-8"))
    except Exception:
        logger.exception("Turnstile verification request failed")
        return False
    return bool(payload.get("success"))


def send_order_notification(order):
    """Email configured recipients about a new order; never fail the order."""
    recipients = [e for e in getattr(settings, "ORDER_NOTIFICATION_EMAILS", []) if e]
    if not recipients:
        return False
    lines = [
        f"Đơn hàng mới: {order.order_no}",
        f"Khách hàng: {order.customer_name} - {order.customer_phone}",
        f"Địa chỉ giao: {order.shipping_address}",
        "",
        "Sản phẩm:",
    ]
    for item in order.items.all():
        lines.append(
            f"- {item.product_name_snapshot} ({item.sku_snapshot}) "
            f"x{item.quantity} = {item.subtotal:,.0f} VND"
        )
    lines += ["", f"Tổng thanh toán: {order.order_total:,.0f} VND"]
    if order.customer_note:
        lines.append(f"Ghi chú khách: {order.customer_note}")
    try:
        send_mail(
            subject=f"[HoLe The Spirits] Đơn hàng mới {order.order_no}",
            message="\n".join(lines),
            from_email=settings.DEFAULT_FROM_EMAIL,
            recipient_list=recipients,
            fail_silently=False,
        )
        return True
    except Exception:
        logger.exception("Failed to send order notification for %s", order.order_no)
        return False


@transaction.atomic
def apply_inventory_change(*, warehouse, variant, delta, movement_code,
                           transaction_obj, user=None, note=None):
    """Adjust warehouse_inventory by signed delta and append a ledger item."""
    from apps.inventory.models import InventoryMovement, InventoryTransactionItem
    from apps.warehouse.models import WarehouseInventory

    delta = Decimal(delta)
    row, _ = WarehouseInventory.objects.select_for_update().get_or_create(
        warehouse=warehouse, product_variant=variant,
        defaults={"quantity": Decimal("0")},
    )
    if delta:
        WarehouseInventory.objects.filter(pk=row.pk).update(
            quantity=F("quantity") + delta, updated_at=timezone.now())
        row.refresh_from_db()
        movement = get_or_create_lookup(
            InventoryMovement, movement_code,
            "Nhập kho" if movement_code == "IN" else "Xuất kho")
        InventoryTransactionItem.objects.create(
            inventory_transaction=transaction_obj,
            warehouse=warehouse,
            product_variant=variant,
            quantity=abs(delta),
            inventory_movement=movement,
            note=note,
            created_by=user if getattr(user, "pk", None) else None,
        )
    return row


def create_inventory_transaction(*, type_code, type_name, reference_type,
                                 reference_id, user=None, note=None):
    from apps.inventory.models import InventoryTransaction, InventoryTransactionType

    txn_type = get_or_create_lookup(InventoryTransactionType, type_code, type_name)
    return InventoryTransaction.objects.create(
        transaction_no=next_code(InventoryTransaction, "transaction_no", "IT"),
        inventory_transaction_type=txn_type,
        reference_type=reference_type,
        reference_id=reference_id,
        transaction_date=timezone.now(),
        note=note,
        created_by=user if getattr(user, "pk", None) else None,
    )
