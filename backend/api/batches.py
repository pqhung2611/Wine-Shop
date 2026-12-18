"""Quản lý đợt / Lô nhập hàng / Phiếu điều chỉnh.

Rules (user-approved 2026-12-18):
1. Close a batch only when no pending orders remain.
2. Closed batch is locked; corrections are AdjustmentSlips in the
   current batch (fund/stock/return), never edits to the old batch.
3. Purchases of a closed batch are locked too.
4. Restock fund shortfall advance is split equally among partners.
5. Planned restock > pool => extra capital split equally; planned
   < pool => profit withdrawal split equally. Shown separately.
7. Online/admin orders and purchases default to current open batch
   (= max closed + 1 after closing).
8. Manually choosing a closed batch is blocked with a clear error.
Fund purchases (restock_lot set) never count as purchase cost of a
sales batch — this replaces the Excel 'NR' batch-name hack.
"""
from decimal import Decimal

from django.db import transaction
from django.db.models import Count, Q, Sum
from django.utils import timezone
from rest_framework import serializers, status
from rest_framework.views import APIView

from api import services
from api.audit import write_audit as audit
from apps.catalog.models import ProductVariant
from apps.orders.models import Order
from apps.purchase.models import Purchase, PurchaseItem
from apps.staff.models import Staff
from apps.system.models import (AdjustmentSlip, MoneyBagTransaction,
                                RestockContribution, RestockLot, SalesBatch)
from apps.warehouse.models import Warehouse, WarehouseInventory
from shared.permissions.permissions import IsStaff
from shared.responses.responses import ApiResponse

PENDING_EXCLUDE = ["COMPLETED", "DELIVERED", "CANCELLED", "RETURNED"]


def _numeric_codes():
    codes = set()
    for model in (Order, Purchase, MoneyBagTransaction):
        codes.update(model.objects.filter(
            deleted_at__isnull=True, batch_code__isnull=False)
            .exclude(batch_code="")
            .values_list("batch_code", flat=True).distinct())
    codes.update(SalesBatch.objects.filter(deleted_at__isnull=True)
                 .values_list("code", flat=True))
    return codes


def ensure_batches():
    """Create SalesBatch rows for legacy batch codes; guarantee an
    open current batch. Legacy codes start OPEN (only an explicit
    close locks them); current = highest numeric open code."""
    for code in _numeric_codes():
        SalesBatch.objects.get_or_create(code=str(code))
    if not SalesBatch.objects.filter(status="OPEN",
                                     deleted_at__isnull=True).exists():
        numeric = [int(c) for c in _numeric_codes() if str(c).isdigit()]
        SalesBatch.objects.get_or_create(
            code=str(max(numeric) + 1) if numeric else "1",
            defaults={"status": "OPEN"})


def current_batch():
    ensure_batches()
    open_batches = list(SalesBatch.objects.filter(
        status="OPEN", deleted_at__isnull=True))
    numeric = [b for b in open_batches if b.code.isdigit()]
    if numeric:
        return max(numeric, key=lambda b: int(b.code))
    return open_batches[0]


def current_batch_code():
    return current_batch().code


def batch_is_closed(code):
    if not code:
        return False
    ensure_batches()
    return SalesBatch.objects.filter(
        code=str(code), status="CLOSED",
        deleted_at__isnull=True).exists()


def closed_batch_error(code):
    return ApiResponse.error(
        message=f"Đợt {code} đã chốt sổ, không sửa/tạo thêm được. "
                f"Hãy ghi phiếu điều chỉnh vào đợt hiện tại "
                f"({current_batch_code()}).",
        errors={"batch_code": "Batch is closed."},
        status_code=status.HTTP_400_BAD_REQUEST)


def resolve_batch_code(requested):
    """(code, error_response). Empty -> current open batch."""
    code = str(requested).strip() if requested else ""
    if not code:
        return current_batch_code(), None
    if batch_is_closed(code):
        return None, closed_batch_error(code)
    SalesBatch.objects.get_or_create(code=code)
    return code, None


def partners():
    staff = list(Staff.objects.filter(
        deleted_at__isnull=True, is_active=True)
        .filter(Q(default_warehouse__is_active=True,
                  default_warehouse__deleted_at__isnull=True)
                | Q(managed_warehouses__is_active=True,
                    managed_warehouses__deleted_at__isnull=True))
        .distinct().order_by("staff_code", "id"))
    if not staff:
        staff = list(Staff.objects.filter(
            deleted_at__isnull=True, is_active=True)
            .order_by("staff_code", "id"))
    return staff


def settlement_data(batch_code):
    """Same math as operations.AdminBatchSettlementView, plus fund
    purchases excluded and adjustment slips applied."""
    staff = partners()
    orders = Order.objects.filter(
        deleted_at__isnull=True, is_active=True, batch_code=batch_code,
        order_status__code__in=["COMPLETED", "DELIVERED"])
    purchases = Purchase.objects.filter(
        deleted_at__isnull=True, is_active=True, batch_code=batch_code,
        restock_lot__isnull=True).exclude(purchase_status__code="CANCELLED")
    transfers = MoneyBagTransaction.objects.filter(
        deleted_at__isnull=True, is_active=True,
        transaction_type="FUND_TRANSFER", batch_code=batch_code)
    adjustments = AdjustmentSlip.objects.filter(
        deleted_at__isnull=True, is_active=True, batch_code=batch_code)
    revenue = orders.aggregate(t=Sum("product_total"))["t"] or Decimal("0")
    purchase_cost = purchases.aggregate(t=Sum("total_amount"))["t"] \
        or Decimal("0")
    profit = revenue - purchase_cost
    n = len(staff)
    profit_share = max(profit, Decimal("0")) / n if n else Decimal("0")

    def per(qs, field, amount=None):
        out = {}
        for row in qs.values(field).annotate(
                count=Count("id"),
                amount=Sum(amount) if amount else Count("id")):
            out[row[field]] = (row["count"], row["amount"] or Decimal("0"))
        return out

    cash = per(orders, "cash_collector_staff_id", "product_total")
    delivered = per(orders, "delivery_staff_id")
    bought = per(purchases, "purchase_staff_id", "total_amount")
    transferred = per(transfers, "from_staff_id", "amount")
    adjusted = per(adjustments, "staff_id", "amount")
    rows = []
    for m in staff:
        cash_count, held = cash.get(m.id, (0, Decimal("0")))
        delivered_count, _ = delivered.get(m.id, (0, Decimal("0")))
        _, purchase_amount = bought.get(m.id, (0, Decimal("0")))
        _, fund = transferred.get(m.id, (0, Decimal("0")))
        _, adj = adjusted.get(m.id, (0, Decimal("0")))
        due = held - purchase_amount - profit_share - fund - adj
        rows.append({
            "staff_id": m.id, "staff_code": m.staff_code,
            "staff_name": m.full_name,
            "money_held": str(services.money(held)),
            "cash_orders_count": cash_count,
            "delivered_orders_count": delivered_count,
            "purchase_amount": str(services.money(purchase_amount)),
            "fund_transferred": str(services.money(fund)),
            "adjustment_amount": str(services.money(adj)),
            "profit_share": str(services.money(profit_share)),
            "settlement_due": str(services.money(due)),
            "_held": held, "_purchase": purchase_amount,
            "_fund": fund, "_adj": adj,
        })
    totals = {
        "revenue": str(services.money(revenue)),
        "product_total": str(services.money(revenue)),
        "shipping_total": str(services.money(
            orders.aggregate(t=Sum("shipping_fee"))["t"])),
        "order_total": str(services.money(
            orders.aggregate(t=Sum("order_total"))["t"])),
        "purchase_cost": str(services.money(purchase_cost)),
        "profit": str(services.money(profit)),
        "profit_share": str(services.money(profit_share)),
        "orders_count": orders.count(),
        "delivered_orders_count": orders.count(),
        "staff_count": n,
    }
    return {"totals": totals, "staff": rows, "_revenue": revenue,
            "_purchase_cost": purchase_cost, "_profit": profit}


def public_settlement(batch_code):
    data = settlement_data(batch_code)
    for row in data["staff"]:
        for k in list(row):
            if k.startswith("_"):
                row.pop(k)
    return {"totals": data["totals"], "staff": data["staff"]}


def parse_planned(raw):
    """Decimal planned amount or None; raises ValidationError."""
    if raw in (None, ""):
        return None
    try:
        planned = services.money(Decimal(str(raw)))
    except Exception:
        raise serializers.ValidationError(
            {"planned_restock_amount": "Must be a number."})
    if planned < 0:
        raise serializers.ValidationError(
            {"planned_restock_amount": "Must be >= 0."})
    return planned


def latest_cost(variant):
    """(unit_cost, source): newest purchase line cost for the variant
    (non-cancelled), else the variant's configured cost_price."""
    item = (PurchaseItem.objects.filter(
        product_variant=variant, deleted_at__isnull=True,
        purchase__deleted_at__isnull=True)
        .exclude(purchase__purchase_status__code="CANCELLED")
        .order_by("-purchase__purchase_date", "-id").first())
    if item is not None:
        return services.money(item.unit_cost), "latest_purchase"
    if variant.cost_price is not None:
        return services.money(variant.cost_price), "variant_cost_price"
    return Decimal("0"), "none"


def estimate_items(raw_items):
    """Validate planned-restock item lines and price each at latest
    cost. Returns (rows, total)."""
    rows, total = [], Decimal("0")
    for entry in raw_items or []:
        if not isinstance(entry, dict):
            raise serializers.ValidationError(
                {"items": "Each item must be an object."})
        variant_id = entry.get("product_variant_id") or entry.get("variant_id")
        try:
            quantity = Decimal(str(entry.get("quantity") or 0))
        except Exception:
            raise serializers.ValidationError(
                {"items": "quantity must be a number."})
        if not variant_id or quantity <= 0:
            raise serializers.ValidationError(
                {"items": "Each item needs product_variant_id and "
                          "quantity > 0."})
        variant = ProductVariant.objects.filter(
            pk=variant_id, deleted_at__isnull=True) \
            .select_related("product").first()
        if variant is None:
            raise serializers.ValidationError(
                {"items": f"Variant {variant_id} not found."})
        unit_cost, source = latest_cost(variant)
        line_total = services.money(unit_cost * quantity)
        total += line_total
        rows.append({
            "product_variant_id": variant.id,
            "product_name": variant.product.name,
            "sku": variant.sku,
            "volume_ml": variant.volume_ml,
            "quantity": str(quantity),
            "unit_cost": str(unit_cost),
            "cost_source": source,
            "line_total": str(line_total),
        })
    return rows, services.money(total)


def restock_preview(batch, planned, raw_items=None):
    """Live preview before closing: settlement + profit withdrawal /
    extra capital + per-person contribution rows for a planned amount
    (same math create_restock_lot applies at close)."""
    items, estimate_total = estimate_items(raw_items)
    if planned is None:
        planned = estimate_total if items else (
            batch.planned_restock_amount or Decimal("0"))
    data = settlement_data(batch.code)
    pool = data["_profit"]
    withdrawal_total = max(pool - planned, Decimal("0"))
    extra_total = max(planned - pool, Decimal("0"))
    rows = data["staff"]
    n = len(rows) or 1
    contributions = []
    for row in rows:
        withdrawal = withdrawal_total / n
        extra = extra_total / n
        due = (row["_held"] - row["_purchase"] - row["_fund"]
               - row["_adj"] - withdrawal + extra)
        contributions.append({
            "staff_id": row["staff_id"], "staff_name": row["staff_name"],
            "money_held": str(services.money(row["_held"])),
            "profit_withdrawal": str(services.money(withdrawal)),
            "extra_capital": str(services.money(extra)),
            "amount_due": str(services.money(due)),
        })
    return {
        "batch_code": batch.code, "status": batch.status,
        "settlement": public_settlement(batch.code),
        "pool_amount": str(services.money(pool)),
        "planned_restock_amount": str(services.money(planned)),
        "estimate_items": items,
        "estimate_total": str(estimate_total),
        "profit_withdrawal_total": str(services.money(withdrawal_total)),
        "extra_capital_total": str(services.money(extra_total)),
        "contributions": contributions,
    }


def batch_row(batch):
    pending = Order.objects.filter(
        deleted_at__isnull=True, batch_code=batch.code).exclude(
        order_status__code__in=PENDING_EXCLUDE).count()
    orders_count = Order.objects.filter(
        deleted_at__isnull=True, batch_code=batch.code).count()
    completed = Order.objects.filter(
        deleted_at__isnull=True, batch_code=batch.code,
        order_status__code__in=["COMPLETED", "DELIVERED"]).count()
    return {
        "id": batch.id, "code": batch.code, "batch_code": batch.code,
        "status": batch.status,
        "is_current": batch.code == current_batch_code()
        and batch.status == "OPEN",
        "opened_at": batch.opened_at, "closed_at": batch.closed_at,
        "planned_restock_amount": (
            str(batch.planned_restock_amount)
            if batch.planned_restock_amount is not None else None),
        "orders_count": orders_count,
        "completed_orders_count": completed,
        "pending_orders_count": pending,
        "note": batch.note,
    }


class AdminBatchListView(APIView):
    permission_classes = [IsStaff]

    def get(self, request):
        ensure_batches()
        batches = list(SalesBatch.objects.filter(deleted_at__isnull=True))
        batches.sort(key=lambda b: (0, -int(b.code)) if b.code.isdigit()
                     else (1, b.code))
        return ApiResponse.success(data={
            "current_batch_code": current_batch_code(),
            "batches": [batch_row(b) for b in batches],
        })

    def post(self, request):
        """Open a new batch manually (next numeric code by default)."""
        code = str(request.data.get("code")
                   or request.data.get("batch_code") or "").strip()
        if not code:
            numeric = [int(c) for c in _numeric_codes() if str(c).isdigit()]
            code = str(max(numeric) + 1) if numeric else "1"
        if SalesBatch.objects.filter(code=code,
                                     deleted_at__isnull=True).exists():
            return ApiResponse.error(
                message=f"Đợt {code} đã tồn tại.",
                errors={"code": "Batch exists."},
                status_code=status.HTTP_400_BAD_REQUEST)
        batch = SalesBatch.objects.create(
            code=code, note=request.data.get("note") or None,
            created_by=request.user, updated_by=request.user)
        audit(request, "BATCH", "sales_batches", batch.id, "OPENED",
              {"code": batch.code, "status": batch.status})
        return ApiResponse.success(data=batch_row(batch),
                                   status_code=status.HTTP_201_CREATED)


def _get_batch(code):
    ensure_batches()
    return SalesBatch.objects.filter(
        code=str(code), deleted_at__isnull=True).first()


class AdminBatchPlannedView(APIView):
    """Save the planned restock amount on an OPEN batch before closing
    (draft), so it survives reloads; closing reuses it."""
    permission_classes = [IsStaff]

    def patch(self, request, code):
        batch = _get_batch(code)
        if batch is None:
            return ApiResponse.error(
                message="Đợt không tồn tại.", errors={"code": "Not found."},
                status_code=status.HTTP_404_NOT_FOUND)
        if batch.status == "CLOSED":
            return closed_batch_error(batch.code)
        planned = parse_planned(request.data.get("planned_restock_amount"))
        batch.planned_restock_amount = planned
        batch.updated_by = request.user
        batch.save(update_fields=["planned_restock_amount", "updated_at",
                                  "updated_by"])
        audit(request, "BATCH", "sales_batches", batch.id, "PLANNED",
              {"code": batch.code,
               "planned_restock_amount": (
                   str(planned) if planned is not None else None)})
        return ApiResponse.success(data={
            "batch": batch_row(batch),
            "preview": restock_preview(batch, planned),
        })


class AdminBatchRestockPreviewView(APIView):
    """POST {planned_restock_amount?, items?: [{product_variant_id,
    quantity}]} -> settlement + withdrawal/extra/contribution preview.
    With items and no amount, planned = estimate at latest cost."""
    permission_classes = [IsStaff]

    def post(self, request, code):
        batch = _get_batch(code)
        if batch is None:
            return ApiResponse.error(
                message="Đợt không tồn tại.", errors={"code": "Not found."},
                status_code=status.HTTP_404_NOT_FOUND)
        planned = parse_planned(request.data.get("planned_restock_amount"))
        return ApiResponse.success(data=restock_preview(
            batch, planned, request.data.get("items")))


class AdminBatchCloseView(APIView):
    permission_classes = [IsStaff]

    def post(self, request, code):
        ensure_batches()
        batch = SalesBatch.objects.filter(
            code=str(code), deleted_at__isnull=True).first()
        if batch is None:
            return ApiResponse.error(
                message="Đợt không tồn tại.", errors={"code": "Not found."},
                status_code=status.HTTP_404_NOT_FOUND)
        if batch.status == "CLOSED":
            return closed_batch_error(batch.code)
        pending = Order.objects.filter(
            deleted_at__isnull=True, batch_code=batch.code).exclude(
            order_status__code__in=PENDING_EXCLUDE)
        if pending.exists():
            return ApiResponse.error(
                message=f"Chưa chốt được đợt {batch.code}: còn "
                        f"{pending.count()} đơn dở chưa hoàn thành/hủy.",
                errors={"pending_orders_count": pending.count(),
                        "pending_order_nos": list(
                            pending.values_list("order_no", flat=True)[:20])},
                status_code=status.HTTP_400_BAD_REQUEST)
        # Amount entered/saved before closing is used when the close
        # call itself does not carry one.
        planned = parse_planned(request.data.get("planned_restock_amount"))
        if planned is None:
            planned = batch.planned_restock_amount
        with transaction.atomic():
            data = settlement_data(batch.code)
            snapshot = public_settlement(batch.code)
            batch.status = "CLOSED"
            batch.closed_at = timezone.now()
            batch.closed_by = request.user
            batch.planned_restock_amount = planned
            batch.settlement_snapshot = snapshot
            batch.updated_by = request.user
            batch.save()
            lot = None
            if planned and planned > 0:
                lot = create_restock_lot(batch, planned, data, request.user)
            numeric = [int(c) for c in _numeric_codes() if str(c).isdigit()]
            next_code = str(max(numeric + [int(batch.code)
                                           if batch.code.isdigit() else 0]) + 1)
            SalesBatch.objects.get_or_create(
                code=next_code, defaults={"status": "OPEN"})
            audit(request, "BATCH", "sales_batches", batch.id, "CLOSED",
                  {"code": batch.code, "status": "CLOSED",
                   "next_batch_code": next_code,
                   "planned_restock_amount": (
                       str(planned) if planned is not None else None),
                   "restock_lot_code": lot.code if lot else None,
                   "settlement_totals": snapshot.get("totals")},
                  old_data={"code": batch.code, "status": "OPEN"})
        return ApiResponse.success(data={
            "batch": batch_row(batch),
            "next_batch_code": next_code,
            "current_batch_code": current_batch_code(),
            "settlement": snapshot,
            "restock_lot": lot_row(lot) if lot else None,
        }, message=f"Đã chốt đợt {batch.code}, mở đợt {next_code}.")


def create_restock_lot(batch, planned, data, user):
    pool = data["_profit"]  # revenue - purchase cost (net cash)
    withdrawal_total = max(pool - planned, Decimal("0"))
    extra_total = max(planned - pool, Decimal("0"))
    rows = data["staff"]
    n = len(rows) or 1
    lot = RestockLot.objects.create(
        code=services.next_code(RestockLot, "code", "LO"),
        source_batch=batch, planned_amount=planned,
        profit_withdrawal_total=services.money(withdrawal_total),
        extra_capital_total=services.money(extra_total),
        created_by=user, updated_by=user)
    for row in rows:
        withdrawal = withdrawal_total / n
        extra = extra_total / n
        due = (row["_held"] - row["_purchase"] - row["_fund"]
               - row["_adj"] - withdrawal + extra)
        RestockContribution.objects.create(
            lot=lot, staff_id=row["staff_id"],
            money_held=services.money(row["_held"]),
            profit_withdrawal=services.money(withdrawal),
            extra_capital=services.money(extra),
            amount_due=services.money(due),
            created_by=user, updated_by=user)
    return lot


def lot_row(lot):
    contributions = []
    paid_total = Decimal("0")
    for c in lot.contributions.filter(deleted_at__isnull=True) \
            .select_related("staff"):
        paid_total += c.amount_paid or Decimal("0")
        contributions.append({
            "id": c.id, "staff_id": c.staff_id,
            "staff_name": c.staff.full_name,
            "money_held": str(c.money_held),
            "profit_withdrawal": str(c.profit_withdrawal),
            "extra_capital": str(c.extra_capital),
            "amount_due": str(c.amount_due),
            "amount_paid": str(c.amount_paid),
            "remaining": str(services.money(c.amount_due - c.amount_paid)),
            "advance_due": str(c.advance_due),
        })
    purchases = lot.purchases.filter(deleted_at__isnull=True).exclude(
        purchase_status__code="CANCELLED") \
        .select_related("purchase_status") \
        .order_by("-purchase_date", "-id")
    spent = purchases.aggregate(t=Sum("total_amount"))["t"] or Decimal("0")
    purchase_rows = [{
        "id": p.id, "purchase_no": p.purchase_no,
        "purchase_date": p.purchase_date,
        "supplier_name": p.supplier_name_snapshot,
        "warehouse_name": p.warehouse_name_snapshot,
        "batch_code": p.batch_code,
        "status_code": p.purchase_status.code if p.purchase_status_id else None,
        "total_amount": str(services.money(p.total_amount)),
    } for p in purchases]
    shortfall = max(lot.planned_amount - paid_total, Decimal("0"))
    return {
        "id": lot.id, "code": lot.code,
        "source_batch_code": lot.source_batch.code,
        "planned_amount": str(lot.planned_amount),
        "profit_withdrawal_total": str(lot.profit_withdrawal_total),
        "extra_capital_total": str(lot.extra_capital_total),
        "status": lot.status, "note": lot.note,
        "paid_total": str(services.money(paid_total)),
        "shortfall": str(services.money(shortfall)),
        "advance_per_person": str(services.money(
            shortfall / len(contributions))) if contributions else "0",
        "spent_total": str(services.money(spent)),
        # Multiple purchase slips per lot: purchased vs planned.
        "purchased_amount": str(services.money(spent)),
        "remaining_amount": str(services.money(
            lot.planned_amount - spent)),
        "purchases_count": len(purchase_rows),
        "purchases": purchase_rows,
        "contributions": contributions,
        "created_at": lot.created_at,
    }


class AdminRestockLotListView(APIView):
    permission_classes = [IsStaff]

    def get(self, request):
        lots = RestockLot.objects.filter(
            deleted_at__isnull=True).select_related("source_batch")
        return ApiResponse.success(
            data=[lot_row(lot) for lot in lots])


class AdminRestockContributionPayView(APIView):
    permission_classes = [IsStaff]

    def patch(self, request, pk):
        c = RestockContribution.objects.filter(
            pk=pk, deleted_at__isnull=True).select_related("lot").first()
        if c is None:
            return ApiResponse.error(message="Không tìm thấy dòng nộp tiền.",
                                     status_code=status.HTTP_404_NOT_FOUND)
        if "amount_paid" in request.data:
            try:
                c.amount_paid = services.money(
                    Decimal(str(request.data["amount_paid"])))
            except Exception:
                raise serializers.ValidationError(
                    {"amount_paid": "Must be a number."})
        if "add_paid" in request.data:
            c.amount_paid = services.money(
                c.amount_paid + Decimal(str(request.data["add_paid"])))
        c.updated_by = request.user
        c.save()
        lot = c.lot
        paid = lot.contributions.filter(deleted_at__isnull=True).aggregate(
            t=Sum("amount_paid"))["t"] or Decimal("0")
        if paid >= lot.planned_amount and lot.status == "COLLECTING":
            lot.status = "FUNDED"
            lot.save(update_fields=["status", "updated_at"])
        audit(request, "RESTOCK", "restock_contributions", c.id,
              "PAYMENT",
              {"lot_id": lot.id, "lot_code": lot.code,
               "staff_id": c.staff_id,
               "amount_due": str(c.amount_due),
               "amount_paid": str(c.amount_paid),
               "lot_status": lot.status,
               "paid_total": str(services.money(paid)),
               "planned_amount": str(lot.planned_amount)})
        return ApiResponse.success(data=lot_row(lot))


class AdminRestockLotAdvanceView(APIView):
    """Record equal-split advance when buying before fund is full."""
    permission_classes = [IsStaff]

    def post(self, request, pk):
        lot = RestockLot.objects.filter(pk=pk, deleted_at__isnull=True).first()
        if lot is None:
            return ApiResponse.error(message="Lô nhập không tồn tại.",
                                     status_code=status.HTTP_404_NOT_FOUND)
        paid = lot.contributions.filter(deleted_at__isnull=True).aggregate(
            t=Sum("amount_paid"))["t"] or Decimal("0")
        shortfall = max(lot.planned_amount - paid, Decimal("0"))
        rows = list(lot.contributions.filter(deleted_at__isnull=True))
        per = services.money(shortfall / len(rows)) if rows else Decimal("0")
        for c in rows:
            c.advance_due = per
            c.updated_by = request.user
            c.save(update_fields=["advance_due", "updated_at"])
        audit(request, "RESTOCK", "restock_lots", lot.id, "ADVANCE",
              {"lot_code": lot.code,
               "shortfall": str(services.money(shortfall)),
               "advance_per_person": str(per),
               "contributions_count": len(rows)})
        return ApiResponse.success(
            data=lot_row(lot),
            message=f"Phần ứng thêm {shortfall} chia đều {len(rows)} người.")


def slip_row(slip):
    return {
        "id": slip.id, "code": slip.code, "batch_code": slip.batch_code,
        "adjustment_type": slip.adjustment_type,
        "staff_id": slip.staff_id,
        "staff_name": slip.staff.full_name if slip.staff_id else None,
        "warehouse_id": slip.warehouse_id,
        "warehouse_name": (slip.warehouse.warehouse_name
                           if slip.warehouse_id else None),
        "product_variant_id": slip.product_variant_id,
        "product_name": (slip.product_variant.product.name
                         if slip.product_variant_id else None),
        "sku": slip.product_variant.sku if slip.product_variant_id else None,
        "amount": str(slip.amount), "quantity": str(slip.quantity),
        "reason": slip.reason,
        "reference_batch_code": slip.reference_batch_code,
        "reference_note": slip.reference_note,
        "status": slip.status, "created_at": slip.created_at,
    }


class AdminAdjustmentSlipListCreateView(APIView):
    permission_classes = [IsStaff]

    def get(self, request):
        qs = AdjustmentSlip.objects.filter(deleted_at__isnull=True) \
            .select_related("staff", "warehouse", "product_variant",
                            "product_variant__product")
        batch = request.query_params.get("batch_code")
        if batch:
            qs = qs.filter(batch_code=batch)
        return ApiResponse.success(data=[slip_row(s) for s in qs[:200]])

    def post(self, request):
        data = request.data
        adj_type = str(data.get("adjustment_type") or "FUND").upper()
        if adj_type not in ("FUND", "STOCK", "RETURN"):
            raise serializers.ValidationError(
                {"adjustment_type": "Use FUND, STOCK or RETURN."})
        reason = str(data.get("reason") or "").strip()
        if not reason:
            raise serializers.ValidationError(
                {"reason": "Lý do điều chỉnh là bắt buộc."})
        amount = services.money(Decimal(str(data.get("amount") or 0)))
        quantity = Decimal(str(data.get("quantity") or 0))
        staff = warehouse = variant = None
        if data.get("staff_id"):
            staff = Staff.objects.filter(
                pk=data["staff_id"], deleted_at__isnull=True).first()
            if staff is None:
                raise serializers.ValidationError({"staff_id": "Not found."})
        if data.get("warehouse_id"):
            warehouse = Warehouse.objects.filter(
                pk=data["warehouse_id"], deleted_at__isnull=True).first()
            if warehouse is None:
                raise serializers.ValidationError(
                    {"warehouse_id": "Not found."})
        if data.get("product_variant_id"):
            variant = ProductVariant.objects.filter(
                pk=data["product_variant_id"],
                deleted_at__isnull=True).select_related("product").first()
            if variant is None:
                raise serializers.ValidationError(
                    {"product_variant_id": "Not found."})
        if adj_type in ("STOCK", "RETURN") and quantity:
            if warehouse is None or variant is None:
                raise serializers.ValidationError(
                    {"warehouse_id": "Điều chỉnh tồn cần kho + sản phẩm."})
            current = WarehouseInventory.objects.filter(
                warehouse=warehouse, product_variant=variant).first()
            available = current.quantity if current else Decimal("0")
            if available + quantity < 0:
                return ApiResponse.error(
                    message="Điều chỉnh làm tồn kho âm.",
                    errors={"quantity": f"Tồn hiện tại {available}."},
                    status_code=status.HTTP_400_BAD_REQUEST)
        with transaction.atomic():
            slip = AdjustmentSlip.objects.create(
                code=services.next_code(AdjustmentSlip, "code", "DC"),
                batch_code=current_batch_code(),
                adjustment_type=adj_type, staff=staff,
                warehouse=warehouse, product_variant=variant,
                amount=amount, quantity=quantity, reason=reason,
                reference_batch_code=data.get("reference_batch_code") or None,
                reference_note=data.get("reference_note") or None,
                created_by=request.user, updated_by=request.user)
            if quantity and warehouse and variant:
                txn = services.create_inventory_transaction(
                    type_code="ADJUSTMENT", type_name="Điều chỉnh",
                    reference_type="ADJUSTMENT_SLIP", reference_id=slip.id,
                    user=request.user, note=reason)
                services.apply_inventory_change(
                    warehouse=warehouse, variant=variant, delta=quantity,
                    movement_code="IN" if quantity > 0 else "OUT",
                    transaction_obj=txn, user=request.user, note=reason)
            audit(request, "INVENTORY", "adjustment_slips", slip.id,
                  "CREATED",
                  {"code": slip.code, "batch_code": slip.batch_code,
                   "adjustment_type": adj_type,
                   "staff_id": slip.staff_id,
                   "warehouse_id": slip.warehouse_id,
                   "product_variant_id": slip.product_variant_id,
                   "sku": variant.sku if variant else None,
                   "amount": str(amount), "quantity": str(quantity),
                   "reason": reason,
                   "reference_batch_code": slip.reference_batch_code})
        return ApiResponse.success(
            data=slip_row(slip), status_code=status.HTTP_201_CREATED,
            message=f"Đã ghi phiếu điều chỉnh {slip.code} vào đợt "
                    f"{slip.batch_code}.")
