"""Models for the system app — tables from docs/database/database_v1.md.

Table names are preserved via ``db_table``; audit/soft-delete columns come
from core.models bases (deleted_at/deleted_by, no is_deleted column).
"""

from django.conf import settings
from django.db import models

from core.models import LookupModel, SoftDeleteModel

class SystemModule(LookupModel):
    code = models.CharField(max_length=50, unique=True)
    icon = models.CharField(max_length=100, null=True, blank=True)
    route = models.CharField(max_length=255, null=True, blank=True)

    class Meta:
        db_table = "system_modules"

class SettingGroup(LookupModel):
    code = models.CharField(max_length=50, unique=True)

    class Meta:
        db_table = "setting_groups"

class SystemSetting(SoftDeleteModel):
    setting_group = models.ForeignKey("system.SettingGroup", on_delete=models.PROTECT, related_name="settings")
    setting_key = models.CharField(max_length=100, unique=True)
    setting_name = models.CharField(max_length=255)
    setting_value = models.TextField(null=True, blank=True)
    data_type = models.CharField(max_length=30)
    description = models.TextField(null=True, blank=True)
    is_system = models.BooleanField(default=False)
    is_editable = models.BooleanField(default=True)
    sort_order = models.IntegerField(default=0)
    is_active = models.BooleanField(default=True)

    class Meta:
        db_table = "system_settings"
        ordering = ['setting_group', 'sort_order', 'id']

    def __str__(self):
        return str(self.setting_key)


class MoneyBagTransaction(SoftDeleteModel):
    """Deviation: extra table beyond the 52 in database_v1.md.

    Excel 'Money Bag' capital/withdrawals and chuyển quỹ (fund transfers
    between the 3 staff / into the fund) are transaction history, which
    key-value system_settings cannot represent.  See docs/excel-mapping.md.
    transaction_type: CAPITAL | WITHDRAWAL | FUND_TRANSFER
    (FUND_TRANSFER with to_staff null = nộp quỹ into the Money Bag).
    """

    transaction_no = models.CharField(max_length=20, unique=True)
    transaction_type = models.CharField(max_length=30, db_index=True)
    amount = models.DecimalField(max_digits=14, decimal_places=2)
    from_staff = models.ForeignKey(
        "staff.Staff", on_delete=models.SET_NULL,
        related_name="money_bag_out", null=True, blank=True)
    to_staff = models.ForeignKey(
        "staff.Staff", on_delete=models.SET_NULL,
        related_name="money_bag_in", null=True, blank=True)
    transaction_date = models.DateTimeField(db_index=True)
    # Sales batch (đợt) this transfer settles, for batch settlement
    # (Tính tiền mỗi đợt): FUND_TRANSFER rows with a batch_code reduce
    # that batch's settlement_due for from_staff.
    batch_code = models.CharField(
        max_length=50, null=True, blank=True, db_index=True)
    note = models.TextField(null=True, blank=True)
    is_active = models.BooleanField(default=True)

    class Meta:
        db_table = "money_bag_transactions"
        ordering = ["-transaction_date", "-id"]
        constraints = [
            models.CheckConstraint(
                condition=models.Q(amount__gt=0),
                name="money_bag_amount_positive"),
        ]
        indexes = [
            models.Index(fields=["transaction_type", "transaction_date"],
                         name="idx_money_bag_type_date"),
        ]

    def __str__(self):
        return f"{self.transaction_no} {self.transaction_type} {self.amount}"


class SalesBatch(SoftDeleteModel):
    """Đợt bán: OPEN is current; CLOSED is locked forever (no edits).
    Closing auto-opens max+1. Corrections go via AdjustmentSlip in
    the current batch, never by editing a closed batch."""
    code = models.CharField(max_length=50, unique=True, db_index=True)
    status = models.CharField(max_length=20, default="OPEN", db_index=True)
    opened_at = models.DateTimeField(auto_now_add=True)
    closed_at = models.DateTimeField(null=True, blank=True)
    closed_by = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.SET_NULL, null=True, blank=True, related_name="closed_batches")
    planned_restock_amount = models.DecimalField(max_digits=14, decimal_places=2, null=True, blank=True)
    settlement_snapshot = models.JSONField(null=True, blank=True)
    note = models.TextField(null=True, blank=True)
    is_active = models.BooleanField(default=True)
    class Meta:
        db_table = "sales_batches"
        ordering = ["-id"]
    def __str__(self): return f"Đợt {self.code} ({self.status})"

class RestockLot(SoftDeleteModel):
    """Lô nhập hàng funded from a closed batch settlement. Purchases
    linked here are paid from the fund and never counted as purchase
    cost of any sales batch (replaces the Excel 'NR' batch hack)."""
    code = models.CharField(max_length=20, unique=True)
    source_batch = models.ForeignKey(SalesBatch, on_delete=models.PROTECT, related_name="restock_lots")
    planned_amount = models.DecimalField(max_digits=14, decimal_places=2)
    profit_withdrawal_total = models.DecimalField(max_digits=14, decimal_places=2, default=0)
    extra_capital_total = models.DecimalField(max_digits=14, decimal_places=2, default=0)
    status = models.CharField(max_length=20, default="COLLECTING", db_index=True)
    note = models.TextField(null=True, blank=True)
    is_active = models.BooleanField(default=True)
    class Meta:
        db_table = "restock_lots"
        ordering = ["-id"]

class RestockContribution(SoftDeleteModel):
    lot = models.ForeignKey(RestockLot, on_delete=models.CASCADE, related_name="contributions")
    staff = models.ForeignKey("staff.Staff", on_delete=models.PROTECT, related_name="restock_contributions")
    money_held = models.DecimalField(max_digits=14, decimal_places=2, default=0)
    profit_withdrawal = models.DecimalField(max_digits=14, decimal_places=2, default=0)
    extra_capital = models.DecimalField(max_digits=14, decimal_places=2, default=0)
    amount_due = models.DecimalField(max_digits=14, decimal_places=2, default=0)
    amount_paid = models.DecimalField(max_digits=14, decimal_places=2, default=0)
    advance_due = models.DecimalField(max_digits=14, decimal_places=2, default=0)
    note = models.TextField(null=True, blank=True)
    is_active = models.BooleanField(default=True)
    class Meta:
        db_table = "restock_contributions"
        ordering = ["id"]
        constraints=[models.UniqueConstraint(fields=["lot","staff"], condition=models.Q(deleted_at__isnull=True), name="uniq_lot_staff_contribution")]

class AdjustmentSlip(SoftDeleteModel):
    """Phiếu điều chỉnh quỹ/tồn/trả hàng ghi vào đợt hiện tại khi
    đợt cũ đã chốt. FUND: amount>0 quỹ bù cho người (giảm cần nộp),
    amount<0 người nộp thêm. STOCK: quantity signed vào kho.
    RETURN: amount như FUND + quantity hoàn tồn nếu có kho/variant."""
    code = models.CharField(max_length=20, unique=True)
    batch_code = models.CharField(max_length=50, db_index=True)
    adjustment_type = models.CharField(max_length=20, db_index=True)
    staff = models.ForeignKey("staff.Staff", on_delete=models.SET_NULL, null=True, blank=True, related_name="adjustment_slips")
    warehouse = models.ForeignKey("warehouse.Warehouse", on_delete=models.SET_NULL, null=True, blank=True, related_name="adjustment_slips")
    product_variant = models.ForeignKey("catalog.ProductVariant", on_delete=models.SET_NULL, null=True, blank=True, related_name="adjustment_slips")
    amount = models.DecimalField(max_digits=14, decimal_places=2, default=0)
    quantity = models.DecimalField(max_digits=12, decimal_places=2, default=0)
    reason = models.TextField()
    reference_batch_code = models.CharField(max_length=50, null=True, blank=True)
    reference_note = models.CharField(max_length=255, null=True, blank=True)
    status = models.CharField(max_length=20, default="APPLIED")
    is_active = models.BooleanField(default=True)
    class Meta:
        db_table = "adjustment_slips"
        ordering = ["-id"]
