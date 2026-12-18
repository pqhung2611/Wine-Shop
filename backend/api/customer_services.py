"""Customer identity, loyalty points and tier logic.

Identity resolution (order creation / assignment):
  customer_id  -> that profile (phone/contact, if also given, must
                  belong to it or be free to attach)
  phone        -> profile with that (normalised) phone
  platform+handle (Facebook/TikTok/Zalo, normalised) -> profile with
                  that CustomerContact
  phone + contact matching *different* profiles -> conflict error
                  (staff should merge the duplicates first)
  none of the above -> guest order, customer=None, no points

Points: earned only on COMPLETED, floor(product_total / rate) with
shipping excluded; reversed by the exact credited amount
(Order.loyalty_points_awarded) when leaving COMPLETED / cancelling.
Every balance change writes a LoyaltyPointTransaction.

Tier (computed, never stored): MOI / QUEN / VIP from completed-order
count and completed product_total, thresholds configurable through
SystemSetting (see TIER_SETTING_KEYS) with the defaults below.
"""

from decimal import Decimal

from django.conf import settings
from django.db import IntegrityError, transaction
from django.db.models import Count, Max, Min, Q, Sum
from django.utils import timezone

from api import services
from apps.customer.models import (
    CONTACT_PLATFORM_NAMES, ContactPlatform, Customer, CustomerContact,
    LoyaltyPointTransaction, canonical_contact_platform,
    normalize_contact_handle, normalize_person_name, normalize_phone_value,
)
from apps.orders.models import Order, OrderItem

COMPLETED_CODES = ("COMPLETED", "DELIVERED")  # DELIVERED = legacy alias

TIER_LABELS = {"MOI": "Mới", "QUEN": "Quen", "VIP": "VIP",
               "GUEST": "Khách lẻ"}
TIER_ALIASES = {
    "MOI": "MOI", "NEW": "MOI",
    "QUEN": "QUEN", "REGULAR": "QUEN", "FAMILIAR": "QUEN",
    "VIP": "VIP",
    "GUEST": "GUEST", "KHACH_LE": "GUEST", "KHACHLE": "GUEST",
}
# SystemSetting key -> (default, kind)
TIER_SETTING_KEYS = {
    "CUSTOMER_TIER_QUEN_MIN_COMPLETED_ORDERS": (2, "int"),
    "CUSTOMER_TIER_VIP_MIN_COMPLETED_ORDERS": (5, "int"),
    "CUSTOMER_TIER_VIP_MIN_PRODUCT_TOTAL": (Decimal("5000000"), "decimal"),
}
TIER_THRESHOLD_FIELDS = {
    "quen_min_completed_orders":
        "CUSTOMER_TIER_QUEN_MIN_COMPLETED_ORDERS",
    "vip_min_completed_orders":
        "CUSTOMER_TIER_VIP_MIN_COMPLETED_ORDERS",
    "vip_min_product_total":
        "CUSTOMER_TIER_VIP_MIN_PRODUCT_TOTAL",
}


class CustomerIdentityError(Exception):
    """400-worthy identity problem; ``errors`` is the field-error dict."""

    def __init__(self, message, errors):
        super().__init__(message)
        self.message = message
        self.errors = errors


# ---------------------------------------------------------------------------
# Tier configuration
# ---------------------------------------------------------------------------
def tier_thresholds():
    """Current thresholds: SystemSetting wins, then Django settings,
    then the built-in defaults (Quen >=2 completed; VIP >=5 completed
    or >=5,000,000 product_total)."""
    values = {}
    stored = {}
    try:
        from apps.system.models import SystemSetting
        stored = dict(SystemSetting.objects.filter(
            setting_key__in=list(TIER_SETTING_KEYS),
            deleted_at__isnull=True, is_active=True,
        ).values_list("setting_key", "setting_value"))
    except Exception:
        stored = {}
    for field, key in TIER_THRESHOLD_FIELDS.items():
        default, kind = TIER_SETTING_KEYS[key]
        raw = stored.get(key)
        if raw in (None, ""):
            raw = getattr(settings, key, None)
        try:
            if raw in (None, ""):
                values[field] = default
            elif kind == "int":
                values[field] = int(Decimal(str(raw)))
            else:
                values[field] = Decimal(str(raw))
        except Exception:
            values[field] = default
    return values


def save_tier_thresholds(updates, user=None):
    """Persist threshold updates to SystemSetting; return thresholds."""
    from apps.system.models import SettingGroup, SystemSetting
    group = services.get_or_create_lookup(
        SettingGroup, "BUSINESS", "Kinh doanh")
    names = {
        "CUSTOMER_TIER_QUEN_MIN_COMPLETED_ORDERS":
            "Khách Quen: số đơn hoàn thành tối thiểu",
        "CUSTOMER_TIER_VIP_MIN_COMPLETED_ORDERS":
            "Khách VIP: số đơn hoàn thành tối thiểu",
        "CUSTOMER_TIER_VIP_MIN_PRODUCT_TOTAL":
            "Khách VIP: tổng tiền sản phẩm tối thiểu",
    }
    for field, value in updates.items():
        key = TIER_THRESHOLD_FIELDS[field]
        _, kind = TIER_SETTING_KEYS[key]
        SystemSetting.objects.update_or_create(
            setting_key=key,
            defaults={
                "setting_group": group,
                "setting_name": names[key],
                "setting_value": str(value),
                "data_type": "INTEGER" if kind == "int" else "DECIMAL",
                "is_editable": True, "is_active": True,
                "deleted_at": None, "deleted_by": None,
                "updated_by": user if getattr(user, "pk", None) else None,
            })
    return tier_thresholds()


def tier_for(completed_orders, total_product_amount, thresholds=None):
    thresholds = thresholds or tier_thresholds()
    completed = int(completed_orders or 0)
    total = Decimal(total_product_amount or 0)
    if (completed >= thresholds["vip_min_completed_orders"]
            or total >= thresholds["vip_min_product_total"]):
        return "VIP"
    if completed >= thresholds["quen_min_completed_orders"]:
        return "QUEN"
    return "MOI"


def canonical_tier(value):
    if not value:
        return None
    key = normalize_person_name(value).upper().replace(" ", "_")
    return TIER_ALIASES.get(key)


# ---------------------------------------------------------------------------
# Stats (completed orders only for counts/amounts/items/tier)
# ---------------------------------------------------------------------------
def _empty_stats():
    return {
        "completed_orders": 0,
        "total_product_amount": Decimal("0"),
        "total_items": Decimal("0"),
        "first_order_at": None,
        "last_order_at": None,
        "latest_address": None,
    }


def customer_stats_map(customer_ids):
    """{customer_id: stats} in a constant number of queries."""
    ids = [int(i) for i in customer_ids if i]
    result = {i: _empty_stats() for i in ids}
    if not ids:
        return result
    completed = Order.objects.filter(
        customer_id__in=ids, deleted_at__isnull=True,
        order_status__code__in=COMPLETED_CODES,
    ).exclude(loyalty_transactions__transaction_type="REDEEM",
              loyalty_transactions__deleted_at__isnull=True)
    for row in completed.values("customer_id").annotate(
            count=Count("id"), total=Sum("product_total"),
            first=Min("order_date"), last=Max("order_date")):
        stats = result[row["customer_id"]]
        stats["completed_orders"] = row["count"] or 0
        stats["total_product_amount"] = services.money(row["total"] or 0)
        stats["first_order_at"] = row["first"]
        stats["last_order_at"] = row["last"]
    for row in OrderItem.objects.filter(
            order__customer_id__in=ids, deleted_at__isnull=True,
            order__deleted_at__isnull=True,
            order__order_status__code__in=COMPLETED_CODES,
    ).exclude(order__loyalty_transactions__transaction_type="REDEEM",
              order__loyalty_transactions__deleted_at__isnull=True,
              ).values("order__customer_id").annotate(qty=Sum("quantity")):
        result[row["order__customer_id"]]["total_items"] = \
            row["qty"] or Decimal("0")
    # Latest delivery address from the newest non-cancelled order.
    seen = set()
    for customer_id, address in Order.objects.filter(
            customer_id__in=ids, deleted_at__isnull=True,
    ).exclude(order_status__code__in=("CANCELLED", "RETURNED"),
              ).exclude(shipping_address="").order_by(
            "-order_date", "-id").values_list(
            "customer_id", "shipping_address"):
        if customer_id not in seen:
            seen.add(customer_id)
            result[customer_id]["latest_address"] = address
            if len(seen) == len(ids):
                break
    return result


def guest_stats():
    stats = _empty_stats()
    completed = Order.objects.filter(
        customer__isnull=True, deleted_at__isnull=True,
        order_status__code__in=COMPLETED_CODES)
    agg = completed.aggregate(
        count=Count("id"), total=Sum("product_total"),
        first=Min("order_date"), last=Max("order_date"))
    stats["completed_orders"] = agg["count"] or 0
    stats["total_product_amount"] = services.money(agg["total"] or 0)
    stats["first_order_at"] = agg["first"]
    stats["last_order_at"] = agg["last"]
    stats["total_items"] = OrderItem.objects.filter(
        order__customer__isnull=True, deleted_at__isnull=True,
        order__deleted_at__isnull=True,
        order__order_status__code__in=COMPLETED_CODES,
    ).aggregate(qty=Sum("quantity"))["qty"] or Decimal("0")
    latest = Order.objects.filter(
        customer__isnull=True, deleted_at__isnull=True,
    ).exclude(order_status__code__in=("CANCELLED", "RETURNED"),
              ).exclude(shipping_address="").order_by(
        "-order_date", "-id").values_list(
        "shipping_address", flat=True).first()
    stats["latest_address"] = latest
    stats["guest_orders"] = Order.objects.filter(
        customer__isnull=True, deleted_at__isnull=True).count()
    stats["pending_orders"] = Order.objects.filter(
        customer__isnull=True, deleted_at__isnull=True,
    ).exclude(order_status__code__in=COMPLETED_CODES + (
        "CANCELLED", "RETURNED")).count()
    return stats


def attach_stats(customers, thresholds=None):
    """Attach _stats/_tier/_contacts_list to customer instances."""
    customers = list(customers)
    thresholds = thresholds or tier_thresholds()
    stats_map = customer_stats_map([c.id for c in customers])
    contacts = {}
    if customers:
        for contact in CustomerContact.objects.filter(
                customer_id__in=[c.id for c in customers],
                deleted_at__isnull=True,
        ).select_related("contact_platform").order_by(
                "-is_primary", "id"):
            contacts.setdefault(contact.customer_id, []).append(contact)
    for customer in customers:
        customer._stats = stats_map.get(customer.id, _empty_stats())
        customer._tier = tier_for(
            customer._stats["completed_orders"],
            customer._stats["total_product_amount"], thresholds)
        customer._contacts_list = contacts.get(customer.id, [])
    return customers


def contacts_payload(customer):
    contacts = getattr(customer, "_contacts_list", None)
    if contacts is None:
        contacts = list(customer.contacts.filter(
            deleted_at__isnull=True).select_related(
            "contact_platform").order_by("-is_primary", "id"))
    return [{
        "id": c.id,
        "platform": c.contact_platform.code,
        "platform_label": c.contact_platform.name,
        "handle": c.contact_value,
        "is_primary": c.is_primary,
    } for c in contacts]


def possible_duplicates_map(customers):
    """{customer_id: [duplicate warning, ...]} for the given customers.

    Two live profiles look like the same person when they share a
    normalised name, an email, a phone, or a contact handle (same
    platform+handle, or the same handle on different platforms).
    Phone/contact identity resolution prevents most of these; the
    classic remainder is phone-only vs Facebook-only profiles."""
    customers = list(customers)
    if not customers:
        return {}
    all_customers = list(Customer.objects.filter(
        deleted_at__isnull=True).only(
        "id", "full_name", "phone", "email"))
    by_id = {c.id: c for c in all_customers}
    groups = {}

    def add(key, customer_id, reason):
        if key:
            groups.setdefault((reason, key), set()).add(customer_id)

    for c in all_customers:
        add(normalize_person_name(c.full_name), c.id, "same_name")
        add((c.email or "").strip().lower(), c.id, "same_email")
        add(normalize_phone_value(c.phone), c.id, "same_phone")
    contact_rows = list(CustomerContact.objects.filter(
        deleted_at__isnull=True).select_related(
        "contact_platform").values_list(
        "customer_id", "contact_platform__code", "normalized_value"))
    contacts_by_customer = {}
    for customer_id, platform, handle in contact_rows:
        if not handle:
            continue
        contacts_by_customer.setdefault(customer_id, []).append(
            (platform, handle))
        add(f"{platform}:{handle}", customer_id, "same_contact")
        add(handle, customer_id, "same_handle")

    reasons = {c.id: {} for c in customers}  # id -> {other_id: {reasons}}
    wanted = set(reasons)
    for (reason, _key), member_ids in groups.items():
        if len(member_ids) < 2 or not (member_ids & wanted):
            continue
        for customer_id in member_ids & wanted:
            for other_id in member_ids - {customer_id}:
                reasons[customer_id].setdefault(other_id, set()).add(reason)
    # same_contact implies same_handle; keep only the stronger reason.
    result = {}
    for customer_id, others in reasons.items():
        warnings = []
        for other_id, reason_set in sorted(others.items()):
            if "same_contact" in reason_set:
                reason_set.discard("same_handle")
            other = by_id.get(other_id)
            if other is None:
                continue
            warnings.append({
                "id": other.id,
                "full_name": other.full_name,
                "phone": other.phone,
                "email": other.email,
                "contacts": [
                    {"platform": platform, "handle": handle}
                    for platform, handle in
                    contacts_by_customer.get(other.id, [])],
                "reasons": sorted(reason_set),
            })
        result[customer_id] = warnings
    return result


def attach_duplicates(customers):
    customers = list(customers)
    dup_map = possible_duplicates_map(customers)
    for customer in customers:
        customer._possible_duplicates = dup_map.get(customer.id, [])
    return customers


# ---------------------------------------------------------------------------
# Identity resolution
# ---------------------------------------------------------------------------
def get_or_create_platform(code):
    return services.get_or_create_lookup(
        ContactPlatform, code, CONTACT_PLATFORM_NAMES[code])


def find_by_phone(phone):
    phone = normalize_phone_value(phone)
    if not phone:
        return None
    return Customer.objects.filter(
        phone=phone, deleted_at__isnull=True).order_by("id").first()


def find_by_contact(platform, handle):
    code = canonical_contact_platform(platform)
    normalized = normalize_contact_handle(code, handle)
    if not code or not normalized:
        return None
    contact = CustomerContact.objects.filter(
        contact_platform__code=code, normalized_value=normalized,
        deleted_at__isnull=True, customer__deleted_at__isnull=True,
    ).select_related("customer").order_by("id").first()
    return contact.customer if contact else None


def ensure_contact(customer, platform, handle, user=None):
    """Attach platform+handle to customer if not already present."""
    code = canonical_contact_platform(platform)
    normalized = normalize_contact_handle(code, handle)
    if not code or not normalized:
        return None
    existing = CustomerContact.objects.filter(
        customer=customer, contact_platform__code=code,
        normalized_value=normalized, deleted_at__isnull=True).first()
    if existing:
        return existing
    return CustomerContact.objects.create(
        customer=customer, contact_platform=get_or_create_platform(code),
        contact_value=normalized,
        is_primary=not customer.contacts.filter(
            deleted_at__isnull=True).exists(),
        created_by=user if getattr(user, "pk", None) else None,
        updated_by=user if getattr(user, "pk", None) else None)


def resolve_customer(*, customer_id=None, phone=None, platform=None,
                     handle=None, full_name=None, email=None,
                     user=None, create=True):
    """Resolve (and by default create) the profile for an order.

    Returns None for a guest (no identity given).  Raises
    CustomerIdentityError on conflicting identities."""
    phone = normalize_phone_value(phone)
    code = canonical_contact_platform(platform) if platform else None
    if platform and not code:
        raise CustomerIdentityError(
            "Nền tảng liên hệ không hợp lệ.",
            {"contact_platform":
             "Use FACEBOOK, TIKTOK or ZALO."})
    normalized_handle = normalize_contact_handle(code, handle) \
        if code else ""
    if bool(code) != bool(normalized_handle):
        raise CustomerIdentityError(
            "Thiếu nền tảng hoặc tài khoản liên hệ.",
            {"contact_platform" if not code else "contact_handle":
             "contact_platform and contact_handle must be given together."})
    if not customer_id and not phone and not code:
        return None  # guest

    by_id = by_phone = by_contact = None
    if customer_id:
        by_id = Customer.objects.filter(
            pk=customer_id, deleted_at__isnull=True).first()
        if by_id is None:
            raise CustomerIdentityError(
                "Khách hàng không tồn tại.",
                {"customer_id": "Customer not found."})
    if phone:
        by_phone = find_by_phone(phone)
    if code:
        by_contact = find_by_contact(code, normalized_handle)

    found = {c.id: c for c in (by_id, by_phone, by_contact) if c}
    if len(found) > 1:
        raise CustomerIdentityError(
            "Số điện thoại / tài khoản liên hệ thuộc về các hồ sơ "
            "khách hàng khác nhau; hãy gộp khách hàng trước.",
            {"customer_id": "Conflicting customer identities.",
             "conflicting_customer_ids": sorted(found),
             "possible_duplicates": sorted(found)})
    customer = next(iter(found.values()), None)

    if customer is None:
        if not create:
            return None
        name = (full_name or "").strip() or normalized_handle \
            or phone or "Khách hàng"
        try:
            with transaction.atomic():
                customer = Customer.objects.create(
                    customer_code=services.next_code(
                        Customer, "customer_code", "CUS", width=7),
                    full_name=name, phone=phone,
                    email=(email or None),
                    created_by=user if getattr(user, "pk", None) else None,
                    updated_by=user if getattr(user, "pk", None) else None)
        except IntegrityError:
            # Lost a race on the unique phone; reuse the winner.
            customer = find_by_phone(phone) or \
                find_by_contact(code, normalized_handle)
            if customer is None:
                raise
    else:
        # Attach newly learned identity pieces to the known profile.
        updates = {}
        if phone and not customer.phone:
            updates["phone"] = phone
        elif phone and by_id is not None and \
                normalize_phone_value(customer.phone) != phone:
            # Explicit customer_id is the strongest identity: a new
            # phone given with it is the customer's new number.
            updates["phone"] = phone
        elif phone and normalize_phone_value(customer.phone) != phone:
            raise CustomerIdentityError(
                "Số điện thoại thuộc về hồ sơ khách hàng khác; "
                "hãy gộp khách hàng trước.",
                {"customer_phone":
                 "Phone belongs to another customer profile.",
                 "possible_duplicates": [customer.id]})
        if email and not customer.email:
            updates["email"] = email
        if updates:
            for field, value in updates.items():
                setattr(customer, field, value)
            customer.save(update_fields=list(updates) + ["updated_at"])
    if code:
        ensure_contact(customer, code, normalized_handle, user=user)
        if not customer.preferred_contact_platform_id:
            Customer.objects.filter(pk=customer.pk).update(
                preferred_contact_platform=get_or_create_platform(code))
    return customer


def latest_address_for(customer):
    if customer is None:
        return None
    stats = customer_stats_map([customer.id])[customer.id]
    if stats["latest_address"]:
        return stats["latest_address"]
    address = customer.addresses.filter(
        deleted_at__isnull=True).order_by(
        "-is_default", "-id").values_list("address", flat=True).first()
    return address


# ---------------------------------------------------------------------------
# Loyalty points
# ---------------------------------------------------------------------------
def points_rate():
    """VND of product_total per point (SystemSetting, then settings)."""
    try:
        from apps.system.models import SystemSetting
        setting = SystemSetting.objects.filter(
            setting_key="LOYALTY_POINTS_VND_PER_POINT",
            deleted_at__isnull=True, is_active=True).first()
        if setting and setting.setting_value:
            rate = int(Decimal(setting.setting_value))
            if rate > 0:
                return rate
    except Exception:
        pass
    return getattr(settings, "LOYALTY_POINTS_VND_PER_POINT", 10000) or 10000


def points_for_product_total(product_total):
    return int(Decimal(product_total or 0) // Decimal(points_rate()))


def apply_points(customer, delta, transaction_type, order=None,
                 note=None, user=None):
    """Move a balance by ``delta`` and write the ledger row.

    Caller must hold a transaction; the customer row is locked here
    so balance_after is exact under concurrency."""
    if customer is None or not delta:
        return None
    locked = Customer.objects.select_for_update().get(pk=customer.pk)
    locked.loyalty_points = (locked.loyalty_points or 0) + delta
    locked.save(update_fields=["loyalty_points", "updated_at"])
    customer.loyalty_points = locked.loyalty_points
    return LoyaltyPointTransaction.objects.create(
        customer=locked, order=order,
        transaction_type=transaction_type, points=delta,
        balance_after=locked.loyalty_points,
        product_total=(order.product_total if order is not None
                       else None),
        note=note,
        created_by=user if getattr(user, "pk", None) else None,
        updated_by=user if getattr(user, "pk", None) else None)


def _sync_item_points(order, total_points):
    """Mirror the credited order points onto its lines (proportional
    to line subtotal, remainder on the largest line) so per-line
    points_earned sums to the credited amount."""
    items = list(order.items.filter(deleted_at__isnull=True).order_by("id"))
    if not items:
        return
    if not total_points:
        order.items.filter(deleted_at__isnull=True).exclude(
            points_earned=0).update(points_earned=0)
        return
    subtotal = sum((i.subtotal or Decimal("0")) for i in items)
    shares = []
    allocated = 0
    for item in items:
        share = int(Decimal(total_points) * (item.subtotal or 0)
                    // subtotal) if subtotal > 0 else 0
        shares.append(share)
        allocated += share
    remainder = total_points - allocated
    largest = max(range(len(items)),
                  key=lambda i: items[i].subtotal or Decimal("0"))
    shares[largest] += remainder
    for item, share in zip(items, shares):
        if item.points_earned != share:
            OrderItem.objects.filter(pk=item.pk).update(
                points_earned=share)


def sync_order_points(order, *, old_customer_id, old_awarded,
                      final_status_code, old_status_code=None,
                      product_total_changed=False, user=None):
    """Reconcile credited points after an order create/edit/assign.

    Desired credit: floor(product_total/rate) while COMPLETED with a
    customer; 0 for guests/cancelled/not-yet-completed; a legacy
    pre-completion credit (awarded>0 before the completion-only rule)
    is preserved/adjusted until completion or cancellation.
    Returns the new credited amount."""
    final = services.normalize_status_code(final_status_code)
    customer_id = order.customer_id
    if final == "COMPLETED" and customer_id:
        desired = points_for_product_total(order.product_total)
    elif final == "CANCELLED" or not customer_id:
        desired = 0
    elif customer_id == old_customer_id and old_awarded and \
            services.normalize_status_code(old_status_code or "") \
            not in COMPLETED_CODES:
        # Legacy credit from before the completion-only rule: keep it
        # (adjusted for edits) until completion/cancellation.  An
        # order *leaving* COMPLETED falls through to 0 = reversal.
        desired = points_for_product_total(order.product_total) \
            if product_total_changed else old_awarded
    else:
        desired = 0

    if old_customer_id and old_awarded and \
            old_customer_id != customer_id:
        old_customer = Customer.objects.filter(pk=old_customer_id).first()
        apply_points(
            old_customer, -old_awarded,
            LoyaltyPointTransaction.TransactionType.REVERSE,
            order=order, user=user,
            note=f"Thu hồi điểm đơn {order.order_no} "
                 f"(chuyển khách hàng)")
        recompute_customer_totals(old_customer_id)
        old_awarded = 0
    if customer_id:
        delta = desired - (old_awarded if
                           customer_id == old_customer_id else 0)
        if delta:
            customer = Customer.objects.filter(pk=customer_id).first()
            apply_points(
                customer, delta,
                LoyaltyPointTransaction.TransactionType.EARN
                if delta > 0 else
                LoyaltyPointTransaction.TransactionType.REVERSE,
                order=order, user=user,
                note=(f"Tích điểm đơn {order.order_no} hoàn thành"
                      if delta > 0 else
                      f"Thu hồi điểm đơn {order.order_no}"))
    if order.loyalty_points_awarded != desired:
        Order.objects.filter(pk=order.pk).update(
            loyalty_points_awarded=desired)
        order.loyalty_points_awarded = desired
    _sync_item_points(order, desired)
    if customer_id:
        recompute_customer_totals(customer_id)
    return desired


def recompute_customer_totals(customer_id):
    """Legacy cached totals follow completed orders only."""
    if not customer_id:
        return
    stats = customer_stats_map([customer_id])[customer_id]
    Customer.objects.filter(pk=customer_id).update(
        total_orders=stats["completed_orders"],
        total_spent=stats["total_product_amount"],
        last_order_at=stats["last_order_at"],
        updated_at=timezone.now())


def points_history_payload(customer, limit=100):
    rows = LoyaltyPointTransaction.objects.filter(
        customer=customer, deleted_at__isnull=True,
    ).select_related("order").order_by("-created_at", "-id")[:limit]
    return [{
        "id": row.id,
        "transaction_type": row.transaction_type,
        "type": row.transaction_type,
        "points": row.points,
        "balance_after": row.balance_after,
        "order_id": row.order_id,
        "order_no": row.order.order_no if row.order_id else None,
        "product_total": (str(services.money(row.product_total))
                          if row.product_total is not None else None),
        "note": row.note,
        "created_at": row.created_at.isoformat()
        if row.created_at else None,
    } for row in rows]
