"""Admin customer endpoints: list/detail/tier/merge/guest orders.

Mounted under /api/admin/customers/ (see api/urls.py).  Identity,
points and tier rules live in api.customer_services.
"""

from decimal import Decimal, InvalidOperation

from django.db import transaction
from django.db.models import Count, Q, Sum
from django.shortcuts import get_object_or_404
from rest_framework import serializers as drf_serializers
from rest_framework import status
from rest_framework.views import APIView

from api import customer_services as cs
from api import querying, services
from api.serializers import CustomerSerializer, OrderSerializer
from apps.customer.models import (
    Customer, CustomerContact, LoyaltyPointTransaction,
    canonical_contact_platform, normalize_contact_handle,
    normalize_phone_value,
)
from apps.orders.models import Order, OrderItem
from shared.pagination.pagination import StandardPagination
from shared.permissions.permissions import IsStaff
from shared.responses.responses import ApiResponse

PHONE_RE = __import__("re").compile(r"^\+?[0-9\s.\-()]{8,20}$")


def _error(message, errors, code=status.HTTP_400_BAD_REQUEST):
    return ApiResponse.error(message=message, errors=errors,
                             status_code=code)


def _audit(request, entity_id, action, new_data=None):
    from api.views import audit
    audit(request, "CUSTOMER", "customers", entity_id, action, new_data)


def guest_summary_payload():
    stats = cs.guest_stats()
    qty = stats["total_items"]
    return {
        "id": None,
        "customer_code": None,
        "full_name": "Khách lẻ",
        "phone": None,
        "email": None,
        "contacts": [],
        "tier": "GUEST",
        "tier_label": cs.TIER_LABELS["GUEST"],
        "completed_orders": stats["completed_orders"],
        "total_product_amount": str(stats["total_product_amount"]),
        "total_items": int(qty) if qty == int(qty) else float(qty),
        "loyalty_points": 0,
        "note": None,
        "offer_note": None,
        "first_order_at": stats["first_order_at"].isoformat()
        if stats["first_order_at"] else None,
        "last_order_at": stats["last_order_at"].isoformat()
        if stats["last_order_at"] else None,
        "latest_address": stats["latest_address"],
        "possible_duplicates": [],
        "is_guest": True,
        "guest_orders": stats["guest_orders"],
        "pending_orders": stats["pending_orders"],
        "total_orders": stats["completed_orders"],
        "total_spent": str(stats["total_product_amount"]),
        "is_active": True,
        "created_at": None,
        "updated_at": None,
    }


def customer_detail_payload(request, customer):
    cs.attach_stats([customer])
    cs.attach_duplicates([customer])
    data = CustomerSerializer(customer).data
    # Top products from completed orders.
    top = OrderItem.objects.filter(
        order__customer=customer, deleted_at__isnull=True,
        order__deleted_at__isnull=True,
        order__order_status__code__in=cs.COMPLETED_CODES,
    ).exclude(order__loyalty_transactions__transaction_type="REDEEM",
              order__loyalty_transactions__deleted_at__isnull=True,
              ).values(
        "product_variant_id", "product_variant__product_id",
        "sku_snapshot", "product_name_snapshot",
    ).annotate(
        quantity=Sum("quantity"), total_amount=Sum("subtotal"),
        orders=Count("order_id", distinct=True),
    ).order_by("-quantity", "-total_amount")[:10]
    data["top_products"] = [{
        "product_variant_id": row["product_variant_id"],
        "product_id": row["product_variant__product_id"],
        "sku": row["sku_snapshot"],
        "product_name": row["product_name_snapshot"],
        "name": row["product_name_snapshot"],
        "quantity": (int(row["quantity"])
                     if row["quantity"] == int(row["quantity"])
                     else float(row["quantity"])),
        "total_quantity": (int(row["quantity"])
                           if row["quantity"] == int(row["quantity"])
                           else float(row["quantity"])),
        "total_amount": str(services.money(row["total_amount"] or 0)),
        "orders": row["orders"],
    } for row in top]
    history = cs.points_history_payload(customer)
    data["points_history"] = history
    data["loyalty_point_transactions"] = history
    try:
        orders_limit = int(request.query_params.get("orders_limit", 50))
    except (TypeError, ValueError):
        orders_limit = 50
    orders_limit = max(1, min(orders_limit, 200))
    from api.views import order_queryset
    orders = order_queryset().filter(
        customer=customer).order_by("-order_date", "-id")[:orders_limit]
    data["orders"] = OrderSerializer(orders, many=True).data
    data["stats"] = {
        "completed_orders": data["completed_orders"],
        "total_product_amount": data["total_product_amount"],
        "total_items": data["total_items"],
        "first_order_at": data["first_order_at"],
        "last_order_at": data["last_order_at"],
        "tier": data["tier"],
        "tier_label": data["tier_label"],
        "loyalty_points": data["loyalty_points"],
    }
    data["tier_thresholds"] = _thresholds_payload(cs.tier_thresholds())
    return data


def _thresholds_payload(thresholds):
    return {
        "quen_min_completed_orders":
            thresholds["quen_min_completed_orders"],
        "vip_min_completed_orders":
            thresholds["vip_min_completed_orders"],
        "vip_min_product_total": str(
            services.money(thresholds["vip_min_product_total"])),
    }


CUSTOMER_SORTS = {
    "created_at", "full_name", "loyalty_points", "id",
    "completed_orders", "total_product_amount", "total_items",
    "last_order_at", "first_order_at", "total_spent", "total_orders",
}


class AdminCustomerListView(APIView):
    serializer_class = CustomerSerializer
    permission_classes = [IsStaff]

    def get(self, request):
        qs = Customer.objects.filter(deleted_at__isnull=True)
        search = querying.search_term(request) or \
            request.query_params.get("phone")
        if search:
            digits = normalize_phone_value(search) or search
            qs = qs.filter(
                Q(full_name__icontains=search)
                | Q(phone__icontains=search)
                | Q(phone__icontains=digits)
                | Q(customer_code__icontains=search)
                | Q(email__icontains=search)
                | Q(note__icontains=search)
                | Q(offer_note__icontains=search)
                | Q(contacts__contact_value__icontains=search.lower())
                | Q(contacts__normalized_value__icontains=search.lower())
                | Q(contacts__contact_platform__code__icontains=search),
            ).distinct()
        qs = querying.apply_date_range(qs, request, "created_at")
        customers = cs.attach_stats(list(qs))
        cs.attach_duplicates(customers)

        tier_param = querying.param(request, "tier", "tier_code")
        tier = cs.canonical_tier(tier_param) if tier_param else None
        if tier_param and tier is None:
            raise drf_serializers.ValidationError(
                {"tier": "Use MOI, QUEN, VIP or GUEST."})
        if tier == "GUEST":
            customers = []
        elif tier:
            customers = [c for c in customers if c._tier == tier]

        sort = querying.param(request, "sort", "ordering", "order_by") \
            or "-created_at"
        reverse = sort.startswith("-")
        field = sort.lstrip("-")
        if field not in CUSTOMER_SORTS:
            raise drf_serializers.ValidationError(
                {"sort": f"Unknown sort field '{field}'."})

        def sort_key(c):
            if field in ("completed_orders", "total_product_amount",
                         "total_items", "first_order_at", "last_order_at"):
                value = c._stats[field]
            elif field == "total_spent":
                value = c._stats["total_product_amount"]
            elif field == "total_orders":
                value = c._stats["completed_orders"]
            else:
                value = getattr(c, field, None)
            # None sorts last in both directions via the tuple flag.
            return (value is None, value)

        customers.sort(key=sort_key, reverse=reverse)
        if reverse:
            # Re-pin None values to the end after the reverse sort.
            customers.sort(key=lambda c: sort_key(c)[0])

        paginator = StandardPagination()
        page = paginator.paginate_queryset(customers, request, view=self)
        data = CustomerSerializer(page, many=True).data
        response = paginator.get_paginated_response(data)
        include_guest = querying.bool_param(
            request, "include_guest_summary", "include_guest",
            "guest_summary")
        if include_guest or tier == "GUEST":
            summary = guest_summary_payload()
            response.data["guest_summary"] = summary
            # Also expose it as a pseudo-row on the first page so list
            # UIs can render Khách lẻ alongside real customers.
            if paginator.page.number == 1 and tier in (None, "GUEST"):
                response.data["data"] = list(response.data["data"]) + [summary]
                response.data["results"] = response.data["data"]
        response.data["tier_thresholds"] = _thresholds_payload(
            cs.tier_thresholds())
        return response

    def post(self, request):
        """Create a customer profile directly (phone and/or contacts)."""
        data = request.data
        full_name = str(data.get("full_name") or
                        data.get("customer_name") or "").strip()
        contacts = data.get("contacts") or []
        first_contact = contacts[0] if contacts else {}
        platform = data.get("contact_platform") or \
            first_contact.get("platform")
        handle = data.get("contact_handle") or \
            first_contact.get("handle")
        if not full_name and not handle:
            return _error("Thiếu tên khách hàng.",
                          {"full_name": "This field is required."})
        raw_phone = data.get("phone") or data.get("customer_phone")
        if raw_phone and not PHONE_RE.match(str(raw_phone)):
            return _error("Số điện thoại không hợp lệ.",
                          {"phone": "Enter a valid phone number."})
        try:
            with transaction.atomic():
                existing = None
                phone = normalize_phone_value(raw_phone)
                if phone:
                    existing = cs.find_by_phone(phone)
                if existing is None and platform and handle:
                    existing = cs.find_by_contact(platform, handle)
                if existing is not None:
                    return _error(
                        "Khách hàng đã tồn tại với số điện thoại / "
                        "tài khoản liên hệ này.",
                        {"phone": "Customer already exists.",
                         "possible_duplicates": [existing.id],
                         "customer_id": existing.id})
                customer = cs.resolve_customer(
                    phone=phone, platform=platform, handle=handle,
                    full_name=full_name or None,
                    email=data.get("email") or None, user=request.user)
                if customer is None:
                    # No identity at all: plain profile, no phone/contact.
                    customer = Customer.objects.create(
                        customer_code=services.next_code(
                            Customer, "customer_code", "CUS", width=7),
                        full_name=full_name,
                        email=data.get("email") or None,
                        created_by=request.user,
                        updated_by=request.user)
                if data.get("note") or data.get("offer_note"):
                    customer.note = data.get("note") or None
                    customer.offer_note = data.get("offer_note") or None
                    customer.save(update_fields=[
                        "note", "offer_note", "updated_at"])
                if len(contacts) > 1:
                    error = AdminCustomerDetailView()._replace_contacts(
                        request, customer, contacts)
                    if error is not None:
                        transaction.set_rollback(True)
                        return error
                _audit(request, customer.id, "CREATED", {})
        except cs.CustomerIdentityError as exc:
            return _error(exc.message, exc.errors)
        customer.refresh_from_db()
        return ApiResponse.success(
            data=customer_detail_payload(request, customer),
            message="Customer created.",
            status_code=status.HTTP_201_CREATED)


class AdminCustomerDetailView(APIView):
    serializer_class = CustomerSerializer
    permission_classes = [IsStaff]

    def get(self, request, pk):
        customer = get_object_or_404(
            Customer, pk=pk, deleted_at__isnull=True)
        return ApiResponse.success(
            data=customer_detail_payload(request, customer))

    def patch(self, request, pk):
        customer = get_object_or_404(
            Customer, pk=pk, deleted_at__isnull=True)
        data = request.data
        with transaction.atomic():
            customer = Customer.objects.select_for_update().get(
                pk=customer.pk)
            updates = []
            if "full_name" in data:
                name = str(data.get("full_name") or "").strip()
                if not name:
                    return _error("Tên khách hàng không được trống.",
                                  {"full_name": "This field is required."})
                customer.full_name = name
                updates.append("full_name")
            if "note" in data:
                customer.note = data.get("note") or None
                updates.append("note")
            if "offer_note" in data or "offer" in data:
                customer.offer_note = data.get(
                    "offer_note", data.get("offer")) or None
                updates.append("offer_note")
            if "email" in data:
                customer.email = data.get("email") or None
                updates.append("email")
            if "phone" in data:
                raw_phone = data.get("phone")
                if raw_phone and not PHONE_RE.match(str(raw_phone)):
                    return _error(
                        "Số điện thoại không hợp lệ.",
                        {"phone": "Enter a valid phone number."})
                phone = normalize_phone_value(raw_phone)
                if phone:
                    other = Customer.objects.filter(
                        phone=phone, deleted_at__isnull=True,
                    ).exclude(pk=customer.pk).first()
                    if other is not None:
                        return _error(
                            "Số điện thoại đã thuộc về khách hàng khác; "
                            "hãy gộp khách hàng nếu là cùng một người.",
                            {"phone": "Phone already belongs to "
                                      "another customer.",
                             "possible_duplicates": [other.id]})
                customer.phone = phone
                updates.append("phone")
            if updates:
                customer.updated_by = request.user
                customer.save(update_fields=updates + [
                    "updated_by", "updated_at"])
            if "contacts" in data:
                error = self._replace_contacts(request, customer,
                                               data.get("contacts"))
                if error is not None:
                    # Roll back the field updates above as well.
                    transaction.set_rollback(True)
                    return error
            _audit(request, customer.id, "UPDATED",
                   {"fields": sorted(data.keys())})
        customer.refresh_from_db()
        return ApiResponse.success(
            data=customer_detail_payload(request, customer),
            message="Customer updated.")

    def _replace_contacts(self, request, customer, contacts):
        """Replace-all contact list; returns an error response or None."""
        if contacts is None:
            contacts = []
        if not isinstance(contacts, list):
            return _error("contacts phải là danh sách.",
                          {"contacts": "Must be a list."})
        wanted = []
        for entry in contacts:
            if not isinstance(entry, dict):
                return _error("contacts phải là danh sách object.",
                              {"contacts": "Each contact must be an object."})
            platform = entry.get("platform") or entry.get(
                "contact_platform")
            handle = entry.get("handle") or entry.get("contact_value") \
                or entry.get("value")
            code = canonical_contact_platform(platform) if platform else None
            if not code:
                return _error(
                    "Nền tảng liên hệ không hợp lệ.",
                    {"contacts": "platform must be FACEBOOK, TIKTOK or ZALO."})
            normalized = normalize_contact_handle(code, handle)
            if not normalized:
                return _error("Thiếu tài khoản liên hệ.",
                              {"contacts": "handle is required."})
            other = CustomerContact.objects.filter(
                contact_platform__code=code,
                normalized_value=normalized,
                deleted_at__isnull=True,
                customer__deleted_at__isnull=True,
            ).exclude(customer=customer).first()
            if other is not None:
                return _error(
                    "Tài khoản liên hệ đã thuộc về khách hàng khác; "
                    "hãy gộp khách hàng nếu là cùng một người.",
                    {"contacts": "Contact already belongs to "
                                 "another customer.",
                     "possible_duplicates": [other.customer_id]})
            wanted.append((code, normalized,
                           bool(entry.get("is_primary"))))
        # Dedupe keeping the first occurrence.
        seen = set()
        unique_wanted = []
        for item in wanted:
            if item[:2] not in seen:
                seen.add(item[:2])
                unique_wanted.append(item)
        existing = {(c.contact_platform.code, c.normalized_value): c
                    for c in customer.contacts.filter(
                        deleted_at__isnull=True).select_related(
                        "contact_platform")}
        for key, contact in existing.items():
            if key not in seen:
                contact.soft_delete(user=request.user)
        for code, normalized, is_primary in unique_wanted:
            contact = existing.get((code, normalized))
            if contact is None:
                CustomerContact.objects.create(
                    customer=customer,
                    contact_platform=cs.get_or_create_platform(code),
                    contact_value=normalized, is_primary=is_primary,
                    created_by=request.user, updated_by=request.user)
            elif contact.is_primary != is_primary:
                contact.is_primary = is_primary
                contact.save(update_fields=["is_primary", "updated_at"])
        return None


class AdminCustomerTierSettingsView(APIView):
    serializer_class = CustomerSerializer
    permission_classes = [IsStaff]

    def get(self, request):
        return ApiResponse.success(data={
            **_thresholds_payload(cs.tier_thresholds()),
            "tiers": [
                {"tier": code, "tier_label": cs.TIER_LABELS[code]}
                for code in ("MOI", "QUEN", "VIP", "GUEST")],
        })

    def patch(self, request):
        return self._update(request)

    def put(self, request):
        return self._update(request)

    def _update(self, request):
        updates = {}
        for field in cs.TIER_THRESHOLD_FIELDS:
            if field not in request.data:
                continue
            raw = request.data.get(field)
            try:
                value = Decimal(str(raw))
            except (InvalidOperation, TypeError, ValueError):
                return _error("Ngưỡng hạng khách không hợp lệ.",
                              {field: "Must be a number."})
            if value < 0:
                return _error("Ngưỡng hạng khách không hợp lệ.",
                              {field: "Must be >= 0."})
            updates[field] = int(value) if field.endswith(
                "completed_orders") else value
        if not updates:
            return _error(
                "Không có ngưỡng nào được gửi.",
                {"detail": "Send quen_min_completed_orders, "
                           "vip_min_completed_orders and/or "
                           "vip_min_product_total."})
        thresholds = cs.save_tier_thresholds(updates, user=request.user)
        return ApiResponse.success(
            data=_thresholds_payload(thresholds),
            message="Tier thresholds updated.")


class AdminCustomerMergeView(APIView):
    """POST /admin/customers/<target_id>/merge/ {source_id}

    Moves orders, loyalty history/balance, contacts and addresses
    from source into target, then soft-deletes the source."""

    permission_classes = [IsStaff]

    def post(self, request, pk):
        source_id = request.data.get("source_id") or request.data.get(
            "source_customer_id")
        if not source_id:
            return _error("Thiếu source_id.",
                          {"source_id": "This field is required."})
        if int(source_id) == int(pk):
            return _error("Không thể gộp khách hàng vào chính họ.",
                          {"source_id": "Source and target must differ."})
        with transaction.atomic():
            target = Customer.objects.select_for_update().filter(
                pk=pk, deleted_at__isnull=True).first()
            source = Customer.objects.select_for_update().filter(
                pk=source_id, deleted_at__isnull=True).first()
            if target is None or source is None:
                return _error(
                    "Khách hàng không tồn tại.",
                    {"source_id" if source is None else "customer_id":
                     "Customer not found."},
                    code=status.HTTP_404_NOT_FOUND)
            moved_orders = Order.objects.filter(
                customer=source).update(customer=target)
            # Loyalty: move history, then reconcile any legacy balance
            # that has no history rows with a MERGE ledger entry.
            source_history_sum = LoyaltyPointTransaction.objects.filter(
                customer=source, deleted_at__isnull=True,
            ).aggregate(total=Sum("points"))["total"] or 0
            LoyaltyPointTransaction.objects.filter(
                customer=source).update(customer=target)
            unrecorded = (source.loyalty_points or 0) - source_history_sum
            # Cached balance moves in full; the moved history rows
            # already account for most of it, so the MERGE row only
            # carries the unrecorded remainder (0 = pure marker) and
            # SUM(points) stays equal to the balance.
            target.loyalty_points = (target.loyalty_points or 0) + \
                (source.loyalty_points or 0)
            target.save(update_fields=["loyalty_points", "updated_at"])
            LoyaltyPointTransaction.objects.create(
                customer=target,
                transaction_type=
                LoyaltyPointTransaction.TransactionType.MERGE,
                points=unrecorded,
                balance_after=target.loyalty_points,
                note=f"Gộp khách #{source.id} ({source.full_name}) "
                     f"vào khách này",
                created_by=request.user, updated_by=request.user)
            # Contacts: move, dropping exact duplicates of target's.
            target_contacts = {
                (c.contact_platform.code, c.normalized_value)
                for c in target.contacts.filter(
                    deleted_at__isnull=True).select_related(
                    "contact_platform")}
            moved_contacts = 0
            for contact in source.contacts.filter(
                    deleted_at__isnull=True).select_related(
                    "contact_platform"):
                key = (contact.contact_platform.code,
                       contact.normalized_value)
                if key in target_contacts:
                    contact.soft_delete(user=request.user)
                else:
                    contact.customer = target
                    contact.is_primary = False
                    contact.save(update_fields=[
                        "customer", "is_primary", "updated_at"])
                    target_contacts.add(key)
                    moved_contacts += 1
            source.addresses.filter(deleted_at__isnull=True).update(
                customer=target)
            # Fill blanks on target from source; keep both notes.
            updates = []
            if not target.phone and source.phone:
                # Clear the source row first: the unique-when-present
                # constraint would reject target taking the phone
                # while the (still live) source row holds it.
                Customer.objects.filter(pk=source.pk).update(phone=None)
                target.phone = source.phone
                source.phone = None
                updates.append("phone")
            if not target.email and source.email:
                target.email = source.email
                updates.append("email")
            for field in ("note", "offer_note"):
                source_value = getattr(source, field)
                if source_value and source_value != getattr(target, field):
                    current = getattr(target, field)
                    setattr(target, field,
                            f"{current}\n{source_value}" if current
                            else source_value)
                    updates.append(field)
            if updates:
                target.updated_by = request.user
                target.save(update_fields=updates + [
                    "updated_by", "updated_at"])
            source.loyalty_points = 0
            source.is_active = False
            source.save(update_fields=[
                "phone", "loyalty_points", "is_active", "updated_at"])
            source.soft_delete(user=request.user)
            cs.recompute_customer_totals(target.id)
            _audit(request, target.id, "MERGED",
                   {"source_id": source.id,
                    "moved_orders": moved_orders,
                    "moved_contacts": moved_contacts})
        target.refresh_from_db()
        data = customer_detail_payload(request, target)
        data["merged_source_id"] = int(source_id)
        data["moved_orders"] = moved_orders
        return ApiResponse.success(data=data,
                                   message="Customers merged.")


def _assign_guest_orders(request, customer, order_ids):
    """Shared assign logic; returns (error_response, result_dict)."""
    if not isinstance(order_ids, list) or not order_ids:
        return _error("Thiếu order_ids.",
                      {"order_ids": "A non-empty list is required."}), None
    try:
        order_ids = [int(i) for i in order_ids]
    except (TypeError, ValueError):
        return _error("order_ids không hợp lệ.",
                      {"order_ids": "Must be a list of integers."}), None
    points_awarded = 0
    with transaction.atomic():
        orders = list(Order.objects.select_for_update(of=("self",)).filter(
            pk__in=order_ids, deleted_at__isnull=True).select_related(
            "order_status"))
        found_ids = {o.id for o in orders}
        missing = [i for i in order_ids if i not in found_ids]
        if missing:
            return _error("Đơn hàng không tồn tại.",
                          {"order_ids": f"Order(s) not found: {missing}"}), None
        not_guest = [o.id for o in orders if o.customer_id is not None]
        if not_guest:
            return _error(
                "Chỉ gán được đơn khách lẻ (chưa có khách hàng).",
                {"order_ids": f"Order(s) already have a customer: "
                              f"{not_guest}"}), None
        for order in orders:
            order.customer = customer
            # Fill blank snapshot fields from the profile; keep the
            # original guest snapshot otherwise.
            if not order.customer_phone and customer.phone:
                order.customer_phone = customer.phone
            order.updated_by = request.user
            order.save(update_fields=[
                "customer", "customer_phone", "updated_by", "updated_at"])
            # Completed guest orders earn their points now.
            points_awarded += cs.sync_order_points(
                order, old_customer_id=None, old_awarded=0,
                final_status_code=order.order_status.code,
                user=request.user)
        cs.recompute_customer_totals(customer.id)
        _audit(request, customer.id, "ASSIGN_GUEST_ORDERS",
               {"order_ids": order_ids, "points_awarded": points_awarded})
    return None, {"assigned_order_ids": order_ids,
                  "points_awarded": points_awarded}


class AdminCustomerAssignGuestOrdersView(APIView):
    serializer_class = CustomerSerializer
    permission_classes = [IsStaff]

    def post(self, request, pk):
        customer = get_object_or_404(
            Customer, pk=pk, deleted_at__isnull=True)
        error, result = _assign_guest_orders(
            request, customer, request.data.get("order_ids"))
        if error is not None:
            return error
        customer.refresh_from_db()
        data = customer_detail_payload(request, customer)
        data.update(result)
        return ApiResponse.success(data=data,
                                   message="Guest orders assigned.")


class AdminGuestOrdersView(APIView):
    """GET guest (customer=null) orders; POST assigns them."""

    serializer_class = OrderSerializer
    permission_classes = [IsStaff]

    def get(self, request):
        from api.views import order_queryset
        qs = order_queryset().filter(customer__isnull=True)
        qs = querying.apply_status(qs, request, "order_status__code")
        search = querying.search_term(request)
        if search:
            qs = qs.filter(
                Q(order_no__icontains=search)
                | Q(customer_name__icontains=search)
                | Q(customer_phone__icontains=search)
                | Q(shipping_receiver_name__icontains=search)
                | Q(shipping_receiver_phone__icontains=search)
                | Q(shipping_address__icontains=search)
                | Q(batch_code__icontains=search))
        qs = querying.apply_date_range(qs, request, "order_date")
        batch = querying.param(request, "batch_code", "batch")
        if batch:
            qs = qs.filter(batch_code=batch)
        qs = qs.distinct().order_by("-order_date", "-id")
        paginator = StandardPagination()
        page = paginator.paginate_queryset(qs, request, view=self)
        response = paginator.get_paginated_response(
            OrderSerializer(page, many=True).data)
        response.data["guest_summary"] = guest_summary_payload()
        return response

    def post(self, request):
        """POST {customer_id, order_ids} — alias of the per-customer
        assign endpoint."""
        customer_id = request.data.get("customer_id")
        if not customer_id:
            return _error("Thiếu customer_id.",
                          {"customer_id": "This field is required."})
        customer = get_object_or_404(
            Customer, pk=customer_id, deleted_at__isnull=True)
        error, result = _assign_guest_orders(
            request, customer, request.data.get("order_ids"))
        if error is not None:
            return error
        customer.refresh_from_db()
        data = customer_detail_payload(request, customer)
        data.update(result)
        return ApiResponse.success(data=data,
                                   message="Guest orders assigned.")


class AdminCustomerPointsHistoryView(APIView):
    serializer_class = CustomerSerializer
    permission_classes = [IsStaff]

    def get(self, request, pk):
        customer = get_object_or_404(
            Customer, pk=pk, deleted_at__isnull=True)
        try:
            limit = int(request.query_params.get("limit", 100))
        except (TypeError, ValueError):
            limit = 100
        history = cs.points_history_payload(
            customer, limit=max(1, min(limit, 500)))
        return ApiResponse.success(data={
            "customer_id": customer.id,
            "loyalty_points": customer.loyalty_points,
            "points_history": history,
            "results": history,
        })
