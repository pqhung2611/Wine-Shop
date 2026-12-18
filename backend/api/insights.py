"""Admin notifications, audit-trail list, overview chart data.

Notifications are *derived* from live business state (no notification
table to keep in sync):

- ``NEW_ONLINE_ORDER``  — website orders still in status NEW. Acting on
  the order (confirm/cancel/…) clears the notification by itself.
- ``LOW_STOCK``         — tracked non-bundle variants whose total stock
  across warehouses is <= ``stock_alert`` (same rule as the overview
  low-stock list). Restocking above the alert clears it.
- ``RESTOCK_SHORTFALL`` — restock lots still COLLECTING where the money
  paid in is below the planned amount (thiếu quỹ nhập hàng).

Read state is per staff user and stored as AuditLog rows
(module ``NOTIFICATION``, action ``READ``) carrying the notification id
+ a fingerprint of the condition that was read. If the condition
worsens/changes (stock drops further, shortfall amount changes) the
fingerprint no longer matches and the notification is unread again.
The audit-log list API hides these read receipts by default.

Chart revenue always means completed orders' goods total
(``product_total``, shipping excluded), dated by completion time
(``completed_at``, falling back to ``order_date`` for legacy rows).
"""

import math
from datetime import datetime, time, timedelta
from decimal import Decimal

from django.db.models import Count, Max, Q, Sum
from django.db.models.functions import Coalesce, TruncDate
from django.utils import timezone
from rest_framework import serializers
from rest_framework.views import APIView

from api import customer_services, querying, services
from api.audit import NOTIFICATION_MODULE, write_audit
from apps.audit.models import AuditLog
from apps.catalog.models import ProductVariant
from apps.customer.models import Customer
from apps.orders.models import Order, OrderItem
from apps.system.models import RestockLot
from apps.warehouse.models import WarehouseInventory
from shared.pagination.pagination import StandardPagination
from shared.permissions.permissions import IsStaff
from shared.responses.responses import ApiResponse

COMPLETED_CODES = customer_services.COMPLETED_CODES

TYPE_NEW_ORDER = "NEW_ONLINE_ORDER"
TYPE_LOW_STOCK = "LOW_STOCK"
TYPE_RESTOCK = "RESTOCK_SHORTFALL"
NOTIFICATION_TYPES = (TYPE_NEW_ORDER, TYPE_LOW_STOCK, TYPE_RESTOCK)
TYPE_ALIASES = {
    "ORDER": TYPE_NEW_ORDER, "NEW_ORDER": TYPE_NEW_ORDER,
    "ONLINE_ORDER": TYPE_NEW_ORDER, "NEW_ONLINE_ORDER": TYPE_NEW_ORDER,
    "LOW_STOCK": TYPE_LOW_STOCK, "STOCK": TYPE_LOW_STOCK,
    "RESTOCK": TYPE_RESTOCK, "RESTOCK_SHORTFALL": TYPE_RESTOCK,
    "SHORTFALL": TYPE_RESTOCK, "FUND": TYPE_RESTOCK,
}


def _money(value):
    return str(services.money(value))


def _qty(value):
    return str(Decimal(value or 0))


# ---------------------------------------------------------------------------
# Notifications
# ---------------------------------------------------------------------------
def _read_fingerprints(user):
    """{(notification_id, fingerprint)} the user has already read."""
    rows = AuditLog.objects.filter(
        module_code=NOTIFICATION_MODULE, action="READ",
        changed_by=user).values_list("new_data", flat=True)
    read = set()
    for data in rows:
        if isinstance(data, dict) and data.get("notification_id"):
            read.add((data["notification_id"],
                      data.get("fingerprint") or ""))
    return read


def _order_notifications():
    orders = (Order.objects.filter(
        deleted_at__isnull=True, is_active=True,
        order_status__code="NEW", order_source__code="WEBSITE")
        .select_related("order_status", "order_source")
        .order_by("-order_date", "-id"))
    out = []
    for order in orders:
        out.append({
            "id": f"order:{order.id}",
            "type": TYPE_NEW_ORDER,
            "severity": "high",
            "title": f"Đơn online mới {order.order_no}",
            "message": (
                f"{order.customer_name} đặt đơn {order.order_no} "
                f"({_money(order.order_total)}đ) đang chờ xác nhận."),
            "entity_type": "order",
            "entity_id": order.id,
            "target": {"menu": "orders", "id": order.id},
            "link": "?tab=orders",
            "created_at": order.order_date,
            "updated_at": order.updated_at,
            "_fingerprint": "NEW",
            "data": {
                "order_id": order.id,
                "order_no": order.order_no,
                "customer_id": order.customer_id,
                "customer_name": order.customer_name,
                "customer_phone": order.customer_phone,
                "status_code": "NEW",
                "source_code": "WEBSITE",
                "batch_code": order.batch_code,
                "product_total": _money(order.product_total),
                "shipping_fee": _money(order.shipping_fee),
                "order_total": _money(order.order_total),
                "order_date": order.order_date,
            },
        })
    return out


def _low_stock_notifications():
    variants = (ProductVariant.objects.filter(
        deleted_at__isnull=True, is_track_inventory=True,
        product__deleted_at__isnull=True)
        .exclude(product__is_bundle=True)
        .select_related("product"))
    stock = {}
    rows = (WarehouseInventory.objects.filter(
        warehouse__is_active=True, warehouse__deleted_at__isnull=True,
        product_variant__in=variants)
        .select_related("warehouse", "warehouse__manager_staff"))
    for row in rows:
        entry = stock.setdefault(row.product_variant_id, {
            "total": Decimal("0"), "warehouses": [], "updated_at": None})
        qty = row.quantity or Decimal("0")
        entry["total"] += qty
        entry["warehouses"].append({
            "warehouse_id": row.warehouse_id,
            "warehouse_code": row.warehouse.warehouse_code,
            "warehouse_name": row.warehouse.warehouse_name,
            "staff_id": row.warehouse.manager_staff_id,
            "staff_name": (row.warehouse.manager_staff.full_name
                           if row.warehouse.manager_staff_id else None),
            "quantity": _qty(qty),
        })
        if row.updated_at and (entry["updated_at"] is None
                               or row.updated_at > entry["updated_at"]):
            entry["updated_at"] = row.updated_at
    out = []
    for variant in variants:
        entry = stock.get(variant.id, {
            "total": Decimal("0"), "warehouses": [], "updated_at": None})
        alert = Decimal(variant.stock_alert or 0)
        if entry["total"] > alert:
            continue
        out_of_stock = entry["total"] <= 0
        out.append({
            "id": f"low_stock:{variant.id}",
            "type": TYPE_LOW_STOCK,
            "severity": "high" if out_of_stock else "medium",
            "title": (f"Hết hàng: {variant.product.name} ({variant.sku})"
                      if out_of_stock else
                      f"Sắp hết hàng: {variant.product.name} "
                      f"({variant.sku})"),
            "message": (
                f"Tồn tổng {_qty(entry['total'])} <= mức cảnh báo "
                f"{variant.stock_alert or 0}."),
            "entity_type": "product_variant",
            "entity_id": variant.id,
            "target": {"menu": "inventory", "id": variant.id},
            "link": "?tab=inventory",
            "created_at": entry["updated_at"] or variant.updated_at,
            "updated_at": entry["updated_at"] or variant.updated_at,
            "_fingerprint": f"{entry['total']}:{variant.stock_alert or 0}",
            "data": {
                "product_variant_id": variant.id,
                "product_id": variant.product_id,
                "product_name": variant.product.name,
                "sku": variant.sku,
                "quantity": _qty(entry["total"]),
                "total_quantity": _qty(entry["total"]),
                "stock_alert": variant.stock_alert or 0,
                "is_out_of_stock": out_of_stock,
                "warehouses": entry["warehouses"],
            },
        })
    return out


def _restock_notifications():
    lots = (RestockLot.objects.filter(
        deleted_at__isnull=True, is_active=True)
        .exclude(status="FUNDED")
        .select_related("source_batch")
        .prefetch_related("contributions__staff")
        .order_by("-id"))
    out = []
    for lot in lots:
        contributions = [c for c in lot.contributions.all()
                         if c.deleted_at is None]
        paid = sum((c.amount_paid or Decimal("0")
                    for c in contributions), Decimal("0"))
        shortfall = (lot.planned_amount or Decimal("0")) - paid
        if shortfall <= 0:
            continue
        remaining = [{
            "contribution_id": c.id,
            "staff_id": c.staff_id,
            "staff_name": c.staff.full_name if c.staff_id else None,
            "amount_due": _money(c.amount_due),
            "amount_paid": _money(c.amount_paid),
            "remaining": _money(
                (c.amount_due or Decimal("0"))
                - (c.amount_paid or Decimal("0"))),
        } for c in contributions
            if (c.amount_due or Decimal("0"))
            > (c.amount_paid or Decimal("0"))]
        out.append({
            "id": f"restock_shortfall:{lot.id}",
            "type": TYPE_RESTOCK,
            "severity": "medium",
            "title": f"Thiếu quỹ nhập hàng lô {lot.code}",
            "message": (
                f"Lô {lot.code} (đợt {lot.source_batch.code}) còn thiếu "
                f"{_money(shortfall)}đ / kế hoạch "
                f"{_money(lot.planned_amount)}đ."),
            "entity_type": "restock_lot",
            "entity_id": lot.id,
            "target": {"menu": "restock_lots", "id": lot.id},
            "link": "?tab=lots",
            "created_at": lot.created_at,
            "updated_at": lot.updated_at,
            "_fingerprint": f"{services.money(shortfall)}:"
                            f"{services.money(paid)}",
            "data": {
                "restock_lot_id": lot.id,
                "code": lot.code,
                "source_batch_code": lot.source_batch.code,
                "status": lot.status,
                "planned_amount": _money(lot.planned_amount),
                "paid_total": _money(paid),
                "shortfall": _money(shortfall),
                "advance_per_person": _money(
                    shortfall / len(contributions))
                if contributions else "0.00",
                "contributions_remaining": remaining,
            },
        })
    return out


def collect_notifications(user):
    """All current notifications for a user, newest first, with
    ``is_read`` resolved against that user's read receipts."""
    read = _read_fingerprints(user)
    items = (_order_notifications() + _low_stock_notifications()
             + _restock_notifications())
    for item in items:
        item["is_read"] = (item["id"], item["_fingerprint"]) in read
        item["unread"] = not item["is_read"]
    items.sort(key=lambda i: (i["created_at"] is not None,
                              i["created_at"]), reverse=True)
    return items


def _public_notification(item):
    return {k: v for k, v in item.items() if not k.startswith("_")}


def _counts(items):
    by_type = {t: {"total": 0, "unread": 0} for t in NOTIFICATION_TYPES}
    for item in items:
        by_type[item["type"]]["total"] += 1
        if not item["is_read"]:
            by_type[item["type"]]["unread"] += 1
    return by_type


def _requested_types(request):
    raw = querying.param(request, "type", "types", "notification_type")
    if not raw:
        return None
    types = []
    for token in raw.split(","):
        code = TYPE_ALIASES.get(token.strip().upper())
        if code is None:
            raise serializers.ValidationError(
                {"type": f"Unknown notification type: {token.strip()}. "
                         f"Allowed: {', '.join(NOTIFICATION_TYPES)}."})
        if code not in types:
            types.append(code)
    return types


class AdminNotificationListView(APIView):
    """GET /api/admin/notifications/

    ?type=NEW_ONLINE_ORDER,LOW_STOCK,RESTOCK_SHORTFALL
    ?unread_only=true  ?page=1&page_size=20 (max 100)
    Envelope data=[...] plus unread_count / counts_by_type (computed
    over ALL current notifications, before type/unread filters).
    """

    permission_classes = [IsStaff]

    def get(self, request):
        items = collect_notifications(request.user)
        counts = _counts(items)
        unread_count = sum(c["unread"] for c in counts.values())
        types = _requested_types(request)
        if types:
            items = [i for i in items if i["type"] in types]
        if querying.bool_param(request, "unread_only", "unread"):
            items = [i for i in items if not i["is_read"]]
        # Manual pagination: the list is derived in memory, not a QS.
        try:
            page = max(1, int(querying.param(request, "page") or 1))
        except (TypeError, ValueError):
            raise serializers.ValidationError(
                {"page": "Must be an integer."})
        page_size = StandardPagination().get_page_size(request)
        total = len(items)
        start = (page - 1) * page_size
        results = [_public_notification(i)
                   for i in items[start:start + page_size]]
        pagination = {
            "count": total, "page": page, "page_size": page_size,
            "total_records": total,
            "total_pages": math.ceil(total / page_size) if total else 0,
            "has_next": start + page_size < total,
            "has_previous": page > 1,
        }
        return ApiResponse.success(
            data=results, pagination=pagination, count=total,
            page=page, page_size=page_size, results=results,
            unread_count=unread_count, counts_by_type=counts)


class AdminNotificationUnreadCountView(APIView):
    """GET /api/admin/notifications/unread-count/ — bell badge."""

    permission_classes = [IsStaff]

    def get(self, request):
        items = collect_notifications(request.user)
        counts = _counts(items)
        return ApiResponse.success(data={
            "unread_count": sum(c["unread"] for c in counts.values()),
            "total_count": len(items),
            "counts_by_type": counts,
        })


class AdminNotificationMarkReadView(APIView):
    """POST /api/admin/notifications/mark-read/

    Body: {"ids": ["order:12", "low_stock:3"]} or {"id": "order:12"}
    or {"all": true} (optionally with {"type": "LOW_STOCK"} to clear
    one kind). Unknown/stale ids are reported, not an error — the
    condition may have cleared itself between list and click.
    """

    permission_classes = [IsStaff]

    def post(self, request):
        return self._mark(request, mark_all=False)

    def _mark(self, request, mark_all, single_id=None):
        items = collect_notifications(request.user)
        by_id = {i["id"]: i for i in items}
        data = request.data if isinstance(request.data, dict) else {}
        want_all = mark_all or data.get("all") in (True, "true", "1", 1)
        not_found = []
        if want_all:
            targets = items
            raw_type = data.get("type") or data.get("types")
            if raw_type:
                codes = [TYPE_ALIASES.get(t.strip().upper())
                         for t in str(raw_type).split(",")]
                if None in codes:
                    raise serializers.ValidationError(
                        {"type": "Unknown notification type."})
                targets = [i for i in items if i["type"] in codes]
        else:
            ids = data.get("ids") or data.get("notification_ids") or []
            if single_id:
                ids = [single_id]
            elif data.get("id"):
                ids = [data["id"]]
            if isinstance(ids, str):
                ids = [ids]
            if not ids:
                raise serializers.ValidationError(
                    {"ids": "Provide ids, id, or all=true."})
            targets = []
            for nid in ids:
                item = by_id.get(str(nid))
                if item is None:
                    not_found.append(str(nid))
                elif item not in targets:
                    targets.append(item)
        marked = []
        for item in targets:
            if item["is_read"]:
                continue
            write_audit(
                request, NOTIFICATION_MODULE, item["entity_type"],
                item["entity_id"], "READ",
                {"notification_id": item["id"], "type": item["type"],
                 "fingerprint": item["_fingerprint"]})
            item["is_read"] = True
            item["unread"] = False
            marked.append(item["id"])
        counts = _counts(items)
        return ApiResponse.success(data={
            "marked_read": marked,
            "marked_count": len(marked),
            "not_found": not_found,
            "unread_count": sum(c["unread"] for c in counts.values()),
            "counts_by_type": counts,
        }, message="Đã đánh dấu đã đọc.")


class AdminNotificationMarkAllReadView(AdminNotificationMarkReadView):
    """POST /api/admin/notifications/mark-all-read/"""

    def post(self, request):
        return self._mark(request, mark_all=True)


class AdminNotificationReadOneView(AdminNotificationMarkReadView):
    """POST /api/admin/notifications/<id>/read/ (id like ``order:12``)."""

    def post(self, request, notification_id):
        return self._mark(request, mark_all=False,
                          single_id=notification_id)


# ---------------------------------------------------------------------------
# Audit log list
# ---------------------------------------------------------------------------
def audit_row(log):
    user = log.changed_by
    full_name = None
    if user is not None:
        staff = getattr(user, "staff", None)
        full_name = (staff.full_name if staff is not None
                     and staff.full_name else user.username)
    return {
        "id": log.id,
        "module_code": log.module_code,
        "entity_name": log.entity_name,
        "entity": log.entity_name,
        "entity_id": log.entity_id,
        "action": log.action,
        "changed_by": {
            "id": user.id if user else None,
            "username": user.username if user else None,
            "full_name": full_name,
        },
        "user_id": user.id if user else None,
        "username": user.username if user else None,
        "user_full_name": full_name,
        "ip_address": log.ip_address,
        "user_agent": log.user_agent,
        "old_data": log.old_data,
        "new_data": log.new_data,
        "changed_at": log.changed_at,
        "created_at": log.changed_at,
    }


class AdminAuditLogListView(APIView):
    """GET /api/admin/audit-logs/ — paginated audit trace.

    Filters: ?user_id= / ?user=<id|username>  ?action=UPDATE,DELETE
    ?entity=orders (&entity_id=)  ?module=ORDER  ?q=<free text>
    ?date_from=&date_to= (on changed_at)  ?page=&page_size=
    Notification read receipts are hidden unless
    ?include_notifications=true.
    """

    permission_classes = [IsStaff]

    def get(self, request):
        qs = AuditLog.objects.select_related(
            "changed_by", "changed_by__staff")
        if not querying.bool_param(request, "include_notifications"):
            qs = qs.exclude(module_code=NOTIFICATION_MODULE)
        user_raw = querying.param(request, "user_id", "changed_by",
                                  "changed_by_id", "user", "username")
        if user_raw:
            if str(user_raw).isdigit():
                qs = qs.filter(changed_by_id=int(user_raw))
            else:
                qs = qs.filter(
                    Q(changed_by__username__icontains=user_raw)
                    | Q(changed_by__staff__full_name__icontains=user_raw))
        action_raw = querying.param(request, "action", "actions")
        if action_raw:
            codes = [a.strip().upper() for a in action_raw.split(",")
                     if a.strip()]
            qs = qs.filter(action__in=codes)
        entity = querying.param(request, "entity", "entity_name")
        if entity:
            qs = qs.filter(entity_name__iexact=entity)
        entity_id = querying.int_param(request, "entity_id")
        if entity_id is not None:
            qs = qs.filter(entity_id=entity_id)
        module = querying.param(request, "module", "module_code")
        if module:
            qs = qs.filter(module_code__iexact=module)
        search = querying.search_term(request)
        if search:
            qs = qs.filter(
                Q(entity_name__icontains=search)
                | Q(action__icontains=search)
                | Q(module_code__icontains=search)
                | Q(changed_by__username__icontains=search)
                | Q(changed_by__staff__full_name__icontains=search))
        qs = querying.apply_date_range(qs, request, "changed_at")
        qs = querying.apply_sort(
            qs, request,
            {"changed_at": "changed_at", "created_at": "changed_at",
             "id": "id", "action": "action", "entity_name": "entity_name"},
            default=["-changed_at", "-id"])
        paginator = StandardPagination()
        page = paginator.paginate_queryset(qs, request, view=self)
        rows = [audit_row(log) for log in page]
        return paginator.get_paginated_response(rows)


class AdminAuditLogFiltersView(APIView):
    """GET /api/admin/audit-logs/filters/ — dropdown values."""

    permission_classes = [IsStaff]

    def get(self, request):
        qs = AuditLog.objects.exclude(module_code=NOTIFICATION_MODULE)
        users = [{
            "id": row["changed_by_id"],
            "username": row["changed_by__username"],
            "full_name": row["changed_by__staff__full_name"]
            or row["changed_by__username"],
        } for row in qs.values(
            "changed_by_id", "changed_by__username",
            "changed_by__staff__full_name").distinct()
            .order_by("changed_by__username")]
        return ApiResponse.success(data={
            "actions": sorted(qs.values_list("action", flat=True)
                              .distinct()),
            "entities": sorted(qs.values_list("entity_name", flat=True)
                               .distinct()),
            "modules": sorted(qs.values_list("module_code", flat=True)
                              .distinct()),
            "users": users,
        })


# ---------------------------------------------------------------------------
# Overview charts
# ---------------------------------------------------------------------------
def _completed_orders():
    return (Order.objects.filter(
        deleted_at__isnull=True, is_active=True,
        order_status__code__in=COMPLETED_CODES)
        .annotate(effective_date=Coalesce("completed_at", "order_date")))


def _chart_range(request):
    """(start_date, end_date) inclusive, local dates.

    ?date_from=&date_to= wins; else ?days=N (default 30, max 366)
    ending today. Invalid input -> 400.
    """
    tz = timezone.get_current_timezone()
    raw_from = querying.param(request, "date_from", "from", "start_date")
    raw_to = querying.param(request, "date_to", "to", "end_date")
    today = timezone.localdate()
    if raw_from or raw_to:
        end = today
        if raw_to:
            value, is_date = querying.parse_date_value(raw_to, "date_to")
            end = value if is_date else value.astimezone(tz).date()
        start = end - timedelta(days=29)
        if raw_from:
            value, is_date = querying.parse_date_value(raw_from,
                                                       "date_from")
            start = value if is_date else value.astimezone(tz).date()
    else:
        raw_days = querying.param(request, "days")
        try:
            days = int(raw_days) if raw_days else 30
        except (TypeError, ValueError):
            raise serializers.ValidationError(
                {"days": "Must be an integer."})
        if days < 1 or days > 366:
            raise serializers.ValidationError(
                {"days": "Must be between 1 and 366."})
        end = today
        start = today - timedelta(days=days - 1)
    if start > end:
        raise serializers.ValidationError(
            {"date_from": "date_from must be on or before date_to."})
    if (end - start).days > 365:
        raise serializers.ValidationError(
            {"date_to": "Range must be at most 366 days."})
    return start, end


def _int_limit(request, name, default, maximum):
    raw = querying.param(request, name)
    if raw is None:
        return default
    try:
        value = int(raw)
    except (TypeError, ValueError):
        raise serializers.ValidationError({name: "Must be an integer."})
    return max(1, min(value, maximum))


def _new_vip_customers(start_dt, end_dt, limit):
    """Customers whose computed tier first reached VIP inside the range.

    Tier is computed (never stored), so replay each customer's
    completed orders chronologically and find the crossing order.
    """
    thresholds = customer_services.tier_thresholds()
    rows = (Order.objects.filter(
        deleted_at__isnull=True, is_active=True,
        customer__isnull=False,
        order_status__code__in=COMPLETED_CODES)
        .annotate(effective_date=Coalesce("completed_at", "order_date"))
        .order_by("customer_id", "effective_date", "id")
        .values("customer_id", "effective_date", "product_total"))
    per_customer = {}
    for row in rows:
        state = per_customer.setdefault(row["customer_id"], {
            "count": 0, "total": Decimal("0"), "vip_since": None})
        state["count"] += 1
        state["total"] += row["product_total"] or Decimal("0")
        if state["vip_since"] is None and customer_services.tier_for(
                state["count"], state["total"], thresholds) == "VIP":
            state["vip_since"] = row["effective_date"]
    fresh = {cid: s for cid, s in per_customer.items()
             if s["vip_since"] is not None
             and start_dt <= s["vip_since"] < end_dt}
    customers = {c.id: c for c in Customer.objects.filter(
        id__in=fresh.keys(), deleted_at__isnull=True)}
    out = []
    for cid, state in fresh.items():
        customer = customers.get(cid)
        if customer is None:
            continue
        out.append({
            "customer_id": cid,
            "customer_code": customer.customer_code,
            "full_name": customer.full_name,
            "phone": customer.phone,
            "tier": "VIP",
            "vip_since": state["vip_since"],
            "completed_orders": state["count"],
            "total_product_amount": _money(state["total"]),
            "loyalty_points": customer.loyalty_points,
        })
    out.sort(key=lambda r: r["vip_since"], reverse=True)
    return {"count": len(out), "customers": out[:limit],
            "thresholds": {
                "vip_min_completed_orders":
                    thresholds["vip_min_completed_orders"],
                "vip_min_product_total":
                    _money(thresholds["vip_min_product_total"]),
            }}


class AdminOverviewChartsView(APIView):
    """GET /api/admin/overview/charts/

    ?days=30 | ?date_from=&date_to=  ?top_limit=10  ?top_by=revenue|quantity
    ?batch_limit=24  ?vip_limit=20

    - revenue_by_day: zero-filled per day, completed orders' goods
      total (shipping excluded), dated by completion.
    - revenue_by_batch: all-time per sales batch (latest batch_limit
      batches, ascending), same revenue definition.
    - top_products: completed order items in range, by product.
    - new_vip_customers: tier first reached VIP inside the range.
    """

    permission_classes = [IsStaff]

    def get(self, request):
        tz = timezone.get_current_timezone()
        start, end = _chart_range(request)
        start_dt = datetime.combine(start, time.min, tzinfo=tz)
        end_dt = datetime.combine(end + timedelta(days=1), time.min,
                                   tzinfo=tz)
        top_limit = _int_limit(request, "top_limit", 10, 50)
        batch_limit = _int_limit(request, "batch_limit", 24, 100)
        vip_limit = _int_limit(request, "vip_limit", 20, 100)
        top_by = (querying.param(request, "top_by") or "revenue").lower()
        if top_by not in ("revenue", "quantity"):
            raise serializers.ValidationError(
                {"top_by": "Use revenue or quantity."})

        completed = _completed_orders()
        ranged = completed.filter(effective_date__gte=start_dt,
                                  effective_date__lt=end_dt)

        by_day = {row["day"]: row for row in ranged.annotate(
            day=TruncDate("effective_date", tzinfo=tz)).values("day")
            .annotate(orders_count=Count("id"),
                      revenue=Sum("product_total"),
                      shipping_fee=Sum("shipping_fee"))}
        revenue_by_day = []
        day = start
        while day <= end:
            row = by_day.get(day, {})
            revenue_by_day.append({
                "date": day.isoformat(),
                "orders_count": row.get("orders_count") or 0,
                "revenue": _money(row.get("revenue")),
                "product_total": _money(row.get("revenue")),
                "shipping_fee": _money(row.get("shipping_fee")),
            })
            day += timedelta(days=1)

        batch_rows = list(completed.values("batch_code").annotate(
            orders_count=Count("id"), revenue=Sum("product_total"),
            shipping_fee=Sum("shipping_fee"),
            last_completed_at=Max("effective_date")))

        def batch_sort_key(row):
            code = row["batch_code"]
            if code and str(code).isdigit():
                return (0, int(code), "")
            return (1, 0, str(code or ""))

        batch_rows.sort(key=batch_sort_key)
        if len(batch_rows) > batch_limit:
            batch_rows = batch_rows[-batch_limit:]
        revenue_by_batch = [{
            "batch_code": row["batch_code"] or None,
            "label": (f"Đợt {row['batch_code']}" if row["batch_code"]
                      else "Chưa gán đợt"),
            "orders_count": row["orders_count"] or 0,
            "revenue": _money(row["revenue"]),
            "product_total": _money(row["revenue"]),
            "shipping_fee": _money(row["shipping_fee"]),
            "last_completed_at": row["last_completed_at"],
        } for row in batch_rows]

        item_rows = (OrderItem.objects.filter(
            deleted_at__isnull=True,
            order__deleted_at__isnull=True, order__is_active=True,
            order__order_status__code__in=COMPLETED_CODES)
            .annotate(effective_date=Coalesce(
                "order__completed_at", "order__order_date"))
            .filter(effective_date__gte=start_dt,
                    effective_date__lt=end_dt)
            .values("product_variant__product_id",
                    "product_variant__product__name",
                    "product_variant__product__is_bundle")
            .annotate(quantity_sold=Sum("quantity"),
                      revenue=Sum("subtotal"),
                      orders_count=Count("order", distinct=True)))
        top_products = [{
            "product_id": row["product_variant__product_id"],
            "product_name": row["product_variant__product__name"],
            "is_bundle": bool(
                row["product_variant__product__is_bundle"]),
            "quantity_sold": _qty(row["quantity_sold"]),
            "revenue": _money(row["revenue"]),
            "orders_count": row["orders_count"] or 0,
        } for row in item_rows]
        sort_field = ("quantity_sold" if top_by == "quantity"
                      else "revenue")
        top_products.sort(key=lambda r: Decimal(r[sort_field]),
                          reverse=True)
        top_products = top_products[:top_limit]

        totals = ranged.aggregate(orders_count=Count("id"),
                                  revenue=Sum("product_total"),
                                  shipping_fee=Sum("shipping_fee"))
        new_vip = _new_vip_customers(start_dt, end_dt, vip_limit)
        return ApiResponse.success(data={
            "range": {"date_from": start.isoformat(),
                      "date_to": end.isoformat(),
                      "days": (end - start).days + 1},
            "revenue_definition": (
                "Completed orders' product_total (goods only, "
                "shipping excluded), dated by completed_at "
                "(fallback order_date)."),
            "totals": {
                "completed_orders": totals["orders_count"] or 0,
                "revenue": _money(totals["revenue"]),
                "product_total": _money(totals["revenue"]),
                "shipping_fee": _money(totals["shipping_fee"]),
            },
            "revenue_by_day": revenue_by_day,
            "revenue_by_batch": revenue_by_batch,
            "top_products": top_products,
            "new_vip_customers": new_vip["customers"],
            "new_vip_count": new_vip["count"],
            "new_vip_thresholds": new_vip["thresholds"],
        })
