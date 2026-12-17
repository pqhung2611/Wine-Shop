"""Shared server-side list querying for admin endpoints.

Contract (all list endpoints):
  ?page=1&page_size=20          (page_size max 100; per_page/limit alias)
  ?q=...  (search alias)        free-text search, endpoint-specific fields
  ?status=NEW,CONFIRMED         status code(s), comma-separated
  ?date_from=YYYY-MM-DD&date_to=YYYY-MM-DD   inclusive range (from/to alias)
  ?staff_id= / ?person_id= / ?staff= / ?person=   staff id or name
  ?product_id= / ?product= / ?variant_id= / ?sku=
  ?sort=-order_date,order_total (ordering alias; whitelist per endpoint,
                                 unknown field -> 400)

Responses use StandardPagination: envelope data=[...] plus flat
{count, page, page_size, results} and pagination{...}.
"""

from datetime import datetime, time, timedelta

from django.db.models import Q
from django.utils import timezone
from rest_framework import serializers

TRUE_VALUES = ("1", "true", "True", "yes", "on")
FALSE_VALUES = ("0", "false", "False", "no", "off")


def param(request, *names):
    for name in names:
        value = request.query_params.get(name)
        if value not in (None, ""):
            return value
    return None


def search_term(request):
    return param(request, "q", "search", "keyword")


def bool_param(request, *names):
    """True/False/None; invalid value -> 400."""
    raw = param(request, *names)
    if raw is None:
        return None
    if raw in TRUE_VALUES:
        return True
    if raw in FALSE_VALUES:
        return False
    raise serializers.ValidationError(
        {names[0]: "Must be a boolean (true/false)."})


def int_param(request, *names):
    raw = param(request, *names)
    if raw is None:
        return None
    try:
        return int(raw)
    except (TypeError, ValueError):
        raise serializers.ValidationError({names[0]: "Must be an integer."})


def parse_date_value(raw, field):
    """YYYY-MM-DD (date) or ISO datetime -> aware datetime bounds helper."""
    raw = (raw or "").strip()
    try:
        return datetime.strptime(raw, "%Y-%m-%d").date(), True
    except ValueError:
        pass
    try:
        parsed = datetime.fromisoformat(raw.replace("Z", "+00:00"))
    except ValueError:
        raise serializers.ValidationError(
            {field: "Must be YYYY-MM-DD or an ISO datetime."})
    if timezone.is_naive(parsed):
        parsed = timezone.make_aware(parsed, timezone.get_current_timezone())
    return parsed, False


def apply_date_range(qs, request, field):
    """date_from/date_to (from/to) inclusive on a DateTimeField."""
    tz = timezone.get_current_timezone()
    raw_from = param(request, "date_from", "from", "start_date")
    raw_to = param(request, "date_to", "to", "end_date")
    if raw_from:
        value, is_date = parse_date_value(raw_from, "date_from")
        start = (datetime.combine(value, time.min, tzinfo=tz)
                 if is_date else value)
        qs = qs.filter(**{f"{field}__gte": start})
    if raw_to:
        value, is_date = parse_date_value(raw_to, "date_to")
        if is_date:
            end = datetime.combine(value + timedelta(days=1), time.min,
                                   tzinfo=tz)
            qs = qs.filter(**{f"{field}__lt": end})
        else:
            qs = qs.filter(**{f"{field}__lte": value})
    return qs


def apply_status(qs, request, field):
    """status/status_code: one or comma-separated lookup codes."""
    raw = param(request, "status", "status_code")
    if not raw:
        return qs
    codes = [c.strip().upper() for c in raw.split(",") if c.strip()]
    if codes:
        qs = qs.filter(**{f"{field}__in": codes})
    return qs


def apply_staff(qs, request, id_fields, name_fields=(),
                param_names=("staff_id", "person_id", "staff", "person")):
    """Filter by staff/person: numeric value matches any id field,
    text matches any staff full_name field (icontains)."""
    raw = param(request, *param_names)
    if not raw:
        return qs
    query = Q()
    if str(raw).isdigit():
        for field in id_fields:
            query |= Q(**{field: int(raw)})
    for field in name_fields:
        query |= Q(**{f"{field}__icontains": raw})
    if not query:
        return qs
    return qs.filter(query)


def apply_product(qs, request, *, product_id_field=None,
                  variant_id_field=None, sku_field=None,
                  name_fields=()):
    """product/product_id, variant_id/product_variant_id, sku filters."""
    product = param(request, "product_id", "product")
    if product and product_id_field:
        if str(product).isdigit():
            qs = qs.filter(**{product_id_field: int(product)})
        else:
            query = Q()
            for field in name_fields:
                query |= Q(**{f"{field}__icontains": product})
            if sku_field:
                query |= Q(**{f"{sku_field}__icontains": product})
            if query:
                qs = qs.filter(query)
    variant = param(request, "product_variant_id", "variant_id", "variant")
    if variant and variant_id_field:
        if not str(variant).isdigit():
            raise serializers.ValidationError(
                {"variant_id": "Must be an integer."})
        qs = qs.filter(**{variant_id_field: int(variant)})
    sku = param(request, "sku")
    if sku and sku_field:
        qs = qs.filter(**{f"{sku_field}__iexact": sku})
    return qs


def apply_sort(qs, request, whitelist, default):
    """sort/ordering=-field,field against a whitelist {alias: orm_field}."""
    raw = param(request, "sort", "ordering", "order_by")
    if not raw:
        return qs.order_by(*default)
    fields = []
    for token in raw.split(","):
        token = token.strip()
        if not token:
            continue
        descending = token.startswith("-")
        name = token[1:] if descending else token
        if name not in whitelist:
            raise serializers.ValidationError(
                {"sort": f"Unsupported sort field: {name}. "
                         f"Allowed: {', '.join(sorted(whitelist))}."})
        fields.append(("-" if descending else "") + whitelist[name])
    if not fields:
        return qs.order_by(*default)
    # Stable tie-breaker so pagination never shuffles equal rows.
    if not any(f.lstrip("-") in ("id", "pk") for f in fields):
        fields.append("-id")
    return qs.order_by(*fields)
