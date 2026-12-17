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


# ---------------------------------------------------------------------------
# Bundle expansion + stock deduction for orders
# ---------------------------------------------------------------------------
class InsufficientStockError(Exception):
    """Raised when total stock cannot cover an order.

    ``details``: [{product_variant_id, sku, product_name, required,
    available}] — surfaced to the client as a clear 400.
    """

    def __init__(self, details):
        self.details = details
        names = ", ".join(
            f"{d['product_name']} ({d['sku']}): cần {d['required']}, "
            f"còn {d['available']}" for d in details)
        super().__init__(f"Không đủ tồn kho: {names}")


class BundleConfigurationError(Exception):
    """A bundle product without components cannot be sold/fulfilled."""


def live_combo_items(variant):
    items = [i for i in variant.combo_items.all() if i.deleted_at is None]
    items.sort(key=lambda i: (i.display_order or 0, i.id))
    return items


def is_bundle_variant(variant):
    return bool(getattr(variant.product, "is_bundle", False)) \
        or bool(live_combo_items(variant))


def expand_requirements(lines, _depth=0):
    """Expand [(variant, quantity)] into stock requirements.

    Bundle lines expand to their ComboItem components (recursively);
    normal tracked variants require themselves; untracked non-bundle
    variants require nothing. Returns {variant_id: {"variant": v,
    "quantity": Decimal, "notes": [str]}}.
    """
    if _depth > 5:
        raise BundleConfigurationError(
            "Bundle lồng nhau quá sâu / vòng lặp thành phần.")
    requirements = {}

    def add(variant, quantity, note=None):
        entry = requirements.setdefault(
            variant.id, {"variant": variant, "quantity": Decimal("0"),
                         "notes": []})
        entry["quantity"] += Decimal(quantity)
        if note and note not in entry["notes"]:
            entry["notes"].append(note)

    for variant, quantity in lines:
        quantity = Decimal(quantity)
        items = live_combo_items(variant)
        if getattr(variant.product, "is_bundle", False) or items:
            if not items:
                raise BundleConfigurationError(
                    f"Bundle '{variant.product.name}' ({variant.sku}) "
                    "chưa cấu hình thành phần nên chưa bán được.")
            for item in items:
                component = item.component_variant
                component_qty = quantity * Decimal(item.quantity)
                note = (f"Thành phần bundle {variant.product.name} "
                        f"({variant.sku})")
                if is_bundle_variant(component):
                    nested = expand_requirements(
                        [(component, component_qty)], _depth + 1)
                    for entry in nested.values():
                        add(entry["variant"], entry["quantity"], note)
                elif component.is_track_inventory:
                    add(component, component_qty, note)
            continue
        if variant.is_track_inventory:
            add(variant, quantity)
    return requirements


def bundle_snapshot_note(variant, quantity):
    """Order-item note snapshot for a bundle line (None if not bundle)."""
    items = live_combo_items(variant)
    if not (getattr(variant.product, "is_bundle", False) or items):
        return None
    parts = []
    for item in items:
        component = item.component_variant
        label = component.product.name if component else "?"
        if component and component.volume_ml:
            label += f" {component.volume_ml}ml"
        parts.append(
            f"{label} ({component.sku if component else '?'}) "
            f"x{item.quantity:g}" if hasattr(item.quantity, "__float__")
            else f"{label} x{item.quantity}")
    return (f"Bundle: {variant.product.name} ({variant.sku}) "
            f"x{quantity:g} gồm: " + "; ".join(parts))


def default_warehouse_code():
    code = getattr(settings, "DEFAULT_WAREHOUSE_CODE", "") or ""
    if code:
        return code
    try:
        from apps.system.models import SystemSetting
        setting = SystemSetting.objects.filter(
            setting_key="DEFAULT_WAREHOUSE_CODE", deleted_at__isnull=True,
            is_active=True).first()
        if setting and setting.setting_value:
            return setting.setting_value.strip()
    except Exception:
        pass
    return "WH-HUNG-LE"


def ordered_warehouses():
    """Active warehouses, default warehouse first, then by id."""
    from apps.warehouse.models import Warehouse

    warehouses = list(Warehouse.objects.filter(
        is_active=True, deleted_at__isnull=True).order_by("id"))
    code = default_warehouse_code()
    warehouses.sort(key=lambda w: (w.warehouse_code != code, w.id))
    return warehouses


def allocate_stock(requirements):
    """Lock inventory rows and plan allocations for requirements.

    Prefers a single warehouse that can cover everything (default
    warehouse first — stock is held per person); otherwise splits a
    variant across warehouses default-first. Raises
    InsufficientStockError when the total across warehouses is short.
    Must run inside transaction.atomic().
    """
    from apps.warehouse.models import WarehouseInventory

    if not requirements:
        return []
    warehouses = ordered_warehouses()
    warehouse_by_id = {w.id: w for w in warehouses}
    rows = list(
        WarehouseInventory.objects.select_for_update()
        .filter(product_variant_id__in=list(requirements),
                warehouse_id__in=list(warehouse_by_id))
        .order_by("warehouse_id", "product_variant_id"))
    stock = {}  # (warehouse_id, variant_id) -> Decimal
    for row in rows:
        stock[(row.warehouse_id, row.product_variant_id)] = \
            row.quantity or Decimal("0")

    insufficient = []
    for variant_id, entry in requirements.items():
        available = sum(
            (qty for (wh_id, vid), qty in stock.items() if vid == variant_id),
            Decimal("0"))
        if available < entry["quantity"]:
            variant = entry["variant"]
            insufficient.append({
                "product_variant_id": variant_id,
                "sku": variant.sku,
                "product_name": variant.product.name,
                "required": str(entry["quantity"]),
                "available": str(available),
            })
    if insufficient:
        raise InsufficientStockError(insufficient)

    def allocation(warehouse, entry, quantity):
        variant = entry["variant"]
        return {
            "warehouse": warehouse,
            "warehouse_id": warehouse.id,
            "warehouse_code": warehouse.warehouse_code,
            "warehouse_name": warehouse.warehouse_name,
            "product_variant_id": variant.id,
            "variant": variant,
            "sku": variant.sku,
            "product_name": variant.product.name,
            "quantity": Decimal(quantity),
            "notes": list(entry["notes"]),
        }

    # Single warehouse covering everything?
    for warehouse in warehouses:
        if all(stock.get((warehouse.id, vid), Decimal("0"))
               >= entry["quantity"]
               for vid, entry in requirements.items()):
            return [allocation(warehouse, entry, entry["quantity"])
                    for entry in requirements.values()]

    allocations = []
    for variant_id, entry in requirements.items():
        remaining = entry["quantity"]
        for warehouse in warehouses:
            if remaining <= 0:
                break
            available = stock.get((warehouse.id, variant_id), Decimal("0"))
            if available <= 0:
                continue
            take = min(available, remaining)
            allocations.append(allocation(warehouse, entry, take))
            remaining -= take
    return allocations


def deduct_stock(*, requirements, reference_type, reference_id,
                 type_code="SALE", type_name="Bán hàng", user=None,
                 note=None):
    """Allocate + deduct stock, writing one inventory transaction.

    Returns allocation dicts (JSON-safe copies are made by callers via
    public_allocations()). No-op (returns []) when nothing is tracked.
    """
    allocations = allocate_stock(requirements)
    if not allocations:
        return []
    txn = create_inventory_transaction(
        type_code=type_code, type_name=type_name,
        reference_type=reference_type, reference_id=reference_id,
        user=user, note=note)
    for alloc in allocations:
        apply_inventory_change(
            warehouse=alloc["warehouse"], variant=alloc["variant"],
            delta=-alloc["quantity"], movement_code="OUT",
            transaction_obj=txn, user=user,
            note="; ".join(alloc["notes"]) or note)
    return allocations


def public_allocations(allocations):
    return [{
        "warehouse_id": a["warehouse_id"],
        "warehouse_code": a["warehouse_code"],
        "warehouse_name": a["warehouse_name"],
        "product_variant_id": a["product_variant_id"],
        "sku": a["sku"],
        "product_name": a["product_name"],
        "quantity": str(a["quantity"]),
    } for a in allocations]


def order_stock_net(order_id):
    """Net deducted quantity per (warehouse, variant) for an order.

    Positive = stock currently out because of this order. Orders made
    before stock deduction existed have no SALE ledger -> net empty.
    """
    from apps.inventory.models import InventoryTransactionItem

    net = {}
    items = (InventoryTransactionItem.objects
             .filter(inventory_transaction__reference_type="ORDER",
                     inventory_transaction__reference_id=order_id)
             .select_related("warehouse", "product_variant",
                             "product_variant__product",
                             "inventory_movement"))
    for item in items:
        key = (item.warehouse_id, item.product_variant_id)
        entry = net.setdefault(key, {
            "warehouse": item.warehouse,
            "variant": item.product_variant,
            "quantity": Decimal("0")})
        if item.inventory_movement.code == "OUT":
            entry["quantity"] += item.quantity
        elif item.inventory_movement.code == "IN":
            entry["quantity"] -= item.quantity
    return {k: v for k, v in net.items() if v["quantity"] > 0}


def restock_order(order, user=None):
    """Return an order's deducted stock (cancel/return). Idempotent:
    only the current net-out quantity is put back, to the same
    warehouses it came from."""
    net = order_stock_net(order.id)
    if not net:
        return []
    txn = create_inventory_transaction(
        type_code="RETURN", type_name="Trả hàng / hủy đơn",
        reference_type="ORDER", reference_id=order.id, user=user,
        note=f"Hoàn tồn đơn {order.order_no}")
    allocations = []
    for entry in net.values():
        warehouse, variant = entry["warehouse"], entry["variant"]
        apply_inventory_change(
            warehouse=warehouse, variant=variant,
            delta=entry["quantity"], movement_code="IN",
            transaction_obj=txn, user=user,
            note=f"Hoàn tồn đơn {order.order_no}")
        allocations.append({
            "warehouse": warehouse, "warehouse_id": warehouse.id,
            "warehouse_code": warehouse.warehouse_code,
            "warehouse_name": warehouse.warehouse_name,
            "product_variant_id": variant.id, "variant": variant,
            "sku": variant.sku, "product_name": variant.product.name,
            "quantity": entry["quantity"], "notes": []})
    return allocations
