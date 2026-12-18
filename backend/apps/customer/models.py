"""Models for the customer app — tables from docs/database/database_v1.md.

Table names are preserved via ``db_table``; audit/soft-delete columns come
from core.models bases (deleted_at/deleted_by, no is_deleted column).
"""

import re
import unicodedata
from urllib.parse import parse_qs, unquote, urlparse

from django.db import models

from core.models import LookupModel, SoftDeleteModel

# Platforms that can identify a customer without a phone number.
CONTACT_PLATFORM_NAMES = {
    "FACEBOOK": "Facebook",
    "TIKTOK": "TikTok",
    "ZALO": "Zalo",
}
CONTACT_PLATFORM_ALIASES = {
    "FB": "FACEBOOK",
    "FACEBOOK": "FACEBOOK",
    "TT": "TIKTOK",
    "TIKTOK": "TIKTOK",
    "ZALO": "ZALO",
}


def normalize_phone_value(value):
    """Canonical VN phone: separators removed, +84/84 -> leading 0.

    Returns None for blank input so ``phone IS NULL`` is the one and
    only representation of "no phone" (unique-when-present relies on
    it)."""
    if value in (None, ""):
        return None
    phone = re.sub(r"[\s.\-()]", "", str(value).strip())
    if phone.startswith("+84"):
        phone = "0" + phone[3:]
    elif phone.startswith("84") and len(phone) == 11:
        phone = "0" + phone[2:]
    return phone or None


def canonical_contact_platform(value):
    """FACEBOOK/TIKTOK/ZALO code for a platform input, else None."""
    if not value:
        return None
    return CONTACT_PLATFORM_ALIASES.get(str(value).strip().upper())


def normalize_contact_handle(platform, value):
    """Canonical handle for identity matching.

    Lower-cased, leading @ and platform URL prefixes stripped, query
    string / trailing slash removed; a phone-like Zalo handle is
    canonicalised like a phone number.  ``Facebook.com/@Shop.ABC/``
    and ``shop.abc`` therefore resolve to the same customer."""
    if value in (None, ""):
        return ""
    handle = unquote(str(value).strip()).strip()
    if "://" in handle or handle.lower().startswith(
            ("www.", "facebook.com", "fb.com", "m.facebook.com",
             "tiktok.com", "zalo.me")):
        parsed = urlparse(handle if "://" in handle else f"https://{handle}")
        handle = parsed.path or handle
        # facebook.com/profile.php?id=12345 -> the numeric id is the
        # identity; "profile.php" alone would collide for everyone.
        if handle.strip("/").lower().endswith("profile.php"):
            profile_id = parse_qs(parsed.query).get("id", [None])[0]
            if profile_id:
                return profile_id.strip().lower()
    handle = handle.strip().strip("/")
    # Drop any remaining host prefix pasted without a scheme.
    handle = re.sub(
        r"^(www\.|m\.)?(facebook\.com|fb\.com|tiktok\.com|zalo\.me)/",
        "", handle, flags=re.IGNORECASE)
    handle = handle.split("?")[0].split("#")[0].strip().strip("/")
    handle = handle.lstrip("@").strip()
    handle = re.sub(r"\s+", "", handle).lower()
    if canonical_contact_platform(platform) in ("TIKTOK", "ZALO"):
        # tiktok.com/@user/video/123 -> user; zalo.me/090... -> number
        handle = handle.split("/")[0].lstrip("@")
    if canonical_contact_platform(platform) == "ZALO":
        phone = normalize_phone_value(handle)
        if phone and re.fullmatch(r"\+?\d{8,15}", phone):
            return phone
    return handle


def normalize_person_name(value):
    """Diacritic/case-insensitive name key for duplicate warnings."""
    text = unicodedata.normalize("NFKD", str(value or ""))
    text = "".join(c for c in text if not unicodedata.combining(c))
    text = text.replace("đ", "d").replace("Đ", "D")
    return re.sub(r"\s+", " ", text).strip().lower()

class Gender(LookupModel):
    code = models.CharField(max_length=20, unique=True)
    name = models.CharField(max_length=50)

    class Meta:
        db_table = "genders"

class CustomerSource(LookupModel):
    pass

    class Meta:
        db_table = "customer_sources"

class CustomerType(LookupModel):
    pass

    class Meta:
        db_table = "customer_types"

class ContactPlatform(LookupModel):
    pass

    class Meta:
        db_table = "contact_platforms"

class AddressType(LookupModel):
    pass

    class Meta:
        db_table = "address_types"

class Customer(SoftDeleteModel):
    customer_code = models.CharField(max_length=30, unique=True)
    full_name = models.CharField(max_length=200)
    # Nullable: a customer may be known only by a Facebook/TikTok/Zalo
    # handle.  Unique among live customers when present (constraint
    # below); guest orders have no Customer row at all.
    phone = models.CharField(max_length=20, null=True, blank=True)
    email = models.EmailField(max_length=255, null=True, blank=True)
    birthday = models.DateField(null=True, blank=True)
    gender = models.ForeignKey("customer.Gender", on_delete=models.SET_NULL, related_name="customers", null=True, blank=True)
    customer_source = models.ForeignKey("customer.CustomerSource", on_delete=models.SET_NULL, related_name="customers", null=True, blank=True)
    customer_type = models.ForeignKey("customer.CustomerType", on_delete=models.SET_NULL, related_name="customers", null=True, blank=True)
    preferred_contact_platform = models.ForeignKey("customer.ContactPlatform", on_delete=models.SET_NULL, related_name="preferred_customers", null=True, blank=True)
    total_orders = models.PositiveIntegerField(default=0)
    total_spent = models.DecimalField(max_digits=14, decimal_places=2, default=0)
    last_order_at = models.DateTimeField(null=True, blank=True)
    # Deviation: loyalty point balance by phone (Excel operations).
    loyalty_points = models.IntegerField(default=0)
    note = models.TextField(null=True, blank=True)
    # Ưu đãi riêng cho khách (vd giảm ship, tặng ly) — staff-managed.
    offer_note = models.TextField(null=True, blank=True)
    is_active = models.BooleanField(default=True)

    class Meta:
        db_table = "customers"
        ordering = ['full_name']
        constraints = [
            models.CheckConstraint(condition=models.Q(total_spent__gte=0), name="customer_total_spent_nonnegative"),
            models.UniqueConstraint(
                fields=["phone"],
                condition=models.Q(phone__isnull=False)
                & ~models.Q(phone="")
                & models.Q(deleted_at__isnull=True),
                name="uniq_customer_phone_when_present"),
        ]
        indexes = [
            models.Index(fields=["last_order_at"], name="idx_customers_last_order_at"[:30]),
        ]

    def save(self, *args, **kwargs):
        self.phone = normalize_phone_value(self.phone)
        super().save(*args, **kwargs)

    def __str__(self):
        return str(self.full_name)

class CustomerAddress(SoftDeleteModel):
    customer = models.ForeignKey("customer.Customer", on_delete=models.CASCADE, related_name="addresses")
    address_type = models.ForeignKey("customer.AddressType", on_delete=models.SET_NULL, related_name="addresses", null=True, blank=True)
    receiver_name = models.CharField(max_length=200)
    receiver_phone = models.CharField(max_length=20, null=True, blank=True)
    address = models.TextField()
    is_default = models.BooleanField(default=False)
    note = models.TextField(null=True, blank=True)

    class Meta:
        db_table = "customer_addresses"

    def __str__(self):
        return str(self.receiver_name)

class CustomerContact(SoftDeleteModel):
    customer = models.ForeignKey("customer.Customer", on_delete=models.CASCADE, related_name="contacts")
    contact_platform = models.ForeignKey("customer.ContactPlatform", on_delete=models.PROTECT, related_name="contacts")
    # Stored already normalised (see normalize_contact_handle) so the
    # display handle and the identity key never drift apart.
    contact_value = models.CharField(max_length=255)
    normalized_value = models.CharField(max_length=255, blank=True, default="", db_index=True)
    is_primary = models.BooleanField(default=False)
    note = models.TextField(null=True, blank=True)

    class Meta:
        db_table = "customer_contacts"
        indexes = [
            models.Index(fields=["contact_platform", "normalized_value"],
                         name="idx_customer_contact_identity"),
        ]

    def save(self, *args, **kwargs):
        platform_code = None
        if self.contact_platform_id:
            # Avoid a query when the related object is already loaded.
            platform = self.__dict__.get("contact_platform") or \
                self.contact_platform
            platform_code = getattr(platform, "code", None)
        self.normalized_value = normalize_contact_handle(
            platform_code, self.contact_value)
        if self.normalized_value:
            self.contact_value = self.normalized_value
        super().save(*args, **kwargs)

    def __str__(self):
        return str(self.contact_value)


class LoyaltyPointTransaction(SoftDeleteModel):
    """Append-only loyalty ledger; Customer.loyalty_points is the
    cached balance and must equal SUM(points) over live rows.

    Points are earned only when an order reaches COMPLETED (based on
    product_total, shipping excluded), reversed when it leaves
    COMPLETED / is cancelled, and spent via REDEEM rows."""

    class TransactionType(models.TextChoices):
        EARN = "EARN", "Tích điểm"
        REVERSE = "REVERSE", "Thu hồi điểm"
        REDEEM = "REDEEM", "Đổi điểm"
        ADJUSTMENT = "ADJUSTMENT", "Điều chỉnh"
        MERGE = "MERGE", "Gộp khách hàng"

    customer = models.ForeignKey(
        "customer.Customer", on_delete=models.CASCADE,
        related_name="loyalty_transactions")
    order = models.ForeignKey(
        "orders.Order", on_delete=models.SET_NULL,
        related_name="loyalty_transactions", null=True, blank=True)
    transaction_type = models.CharField(
        max_length=20, choices=TransactionType.choices, db_index=True)
    # Signed: earn/adjust-up positive, reverse/redeem negative.
    points = models.IntegerField()
    balance_after = models.IntegerField()
    # product_total the points were computed from (earn/reverse).
    product_total = models.DecimalField(
        max_digits=14, decimal_places=2, null=True, blank=True)
    note = models.TextField(null=True, blank=True)

    class Meta:
        db_table = "loyalty_point_transactions"
        ordering = ["-created_at", "-id"]
        indexes = [
            models.Index(fields=["customer", "-created_at"],
                         name="idx_loyalty_customer_created"),
        ]

    def __str__(self):
        return f"{self.customer_id} {self.transaction_type} {self.points}"
