"use client";

/**
 * Purchases (Nhập hàng) and Transfers (Chia hàng), upgraded to the Orders
 * pattern: header + "Tạo phiếu" modal (form never occupies the page top),
 * server-filtered/paginated tables, detail modal with status stepper,
 * edit form and cancel-with-confirm.
 *   GET/PATCH /admin/purchases/<id>/   detail / edit / status_code=CANCELLED
 *   GET/PATCH /admin/transfers/<id>/   detail / edit / status_code=CANCELLED
 *   GET /admin/masterdata/suppliers/?page_size=100   supplier datalist/filter
 * Lists filter by q/status/date_from/date_to/staff/product/sort plus extra
 * batch_code + supplier (purchases) / from_staff_id + to_staff_id (transfers).
 * UIUX: text/mã/ngày left (DD/MM/YYYY), tiền/SL right + tabular-nums,
 * badge + Chi tiết centered, th alignment matches td, label above input,
 * primary button bottom-right, spacing multiples of 4/8.
 */

import { useCallback, useEffect, useState } from "react";
import { LoaderCircle, Plus, Printer, Trash2 } from "lucide-react";
import {
  apiFetch,
  asList,
  formatDate,
  formatVND,
  parsePaginated,
  toNumber,
  unwrapEnvelope,
} from "@/lib/api";
import {
  idOf,
  nameOfPerson,
  pick,
  textOf,
  type Row,
  type StaffMember,
} from "@/lib/adminOps";
import {
  EmptyRow,
  LoadingRow,
  Notice,
  errorText,
  ghostBtnCls,
  inputCls,
  is401,
  labelCls,
  parseAmount,
  primaryBtnCls,
  smallBtnCls,
} from "./adminUi";
import {
  FilterBar,
  Pager,
  centerTdCls,
  centerThCls,
  numTdCls,
  numThCls,
  tableWrapCls,
  tdCls,
  thCls,
  useServerList,
} from "./listUi";
import { PrintPaperSelect, openPrintSlip, usePrintPaper } from "./printSlip";
import { toastError } from "./adminToast";
import {
  InfoGrid,
  OpsModal,
  OpsStepper,
  StatusBadge,
  TotalsBlock,
  allowedTransitions,
  cancelBtnCls,
  statusCodeOf,
  statusLabelOf,
  type StatusOption,
} from "./opsUi";
import TransferTab, { TransferEditForm, transferPartyNames } from "./TransferTab";
import VariantPicker from "./VariantPicker";
import { fetchCurrentBatch } from "@/lib/batch";

const PURCHASE_FLOW: StatusOption[] = [
  { value: "DRAFT", label: "Nháp" },
  { value: "ORDERED", label: "Đã đặt" },
  { value: "RECEIVED", label: "Đã nhận" },
  { value: "COMPLETED", label: "Hoàn thành" },
];
const PURCHASE_STATUS: StatusOption[] = [
  ...PURCHASE_FLOW,
  { value: "CANCELLED", label: "Đã hủy" },
];

const TRANSFER_FLOW: StatusOption[] = [
  { value: "DRAFT", label: "Nháp" },
  { value: "IN_TRANSIT", label: "Đang chuyển" },
  { value: "COMPLETED", label: "Hoàn thành" },
];
const TRANSFER_STATUS: StatusOption[] = [
  ...TRANSFER_FLOW,
  { value: "CANCELLED", label: "Đã hủy" },
];

function itemsOf(row: Row): Row[] {
  return Array.isArray(row.items) ? (row.items as Row[]) : [];
}

function itemLabel(item: Row): string {
  const name = textOf(
    pick(item, ["product_name_snapshot", "product_name", "name", "sku_snapshot", "sku"]),
  );
  const volume = pick(item, ["volume_ml"]);
  const sku = pick(item, ["sku_snapshot", "sku"]);
  const skuText = sku && textOf(sku) !== name ? ` · ${textOf(sku)}` : "";
  return `${name}${volume ? ` ${textOf(volume)}ml` : ""}${skuText}`;
}

function itemsSummary(row: Row): string {
  const items = itemsOf(row);
  if (items.length === 0) return "—";
  return items
    .map((i) => `${itemLabel(i)} × ${toNumber(i.quantity ?? 1).toLocaleString("vi-VN")}`)
    .join(" · ");
}

function totalQty(row: Row): number {
  const declared = pick(row, ["total_quantity", "quantity_total", "total_qty"]);
  if (declared !== undefined) return toNumber(declared);
  return itemsOf(row).reduce((sum, i) => sum + toNumber(i.quantity ?? 0), 0);
}

function itemUnitCost(item: Row): number {
  return toNumber(pick(item, ["unit_cost", "cost_price", "unit_price", "price"]) ?? 0);
}

/** Tiền hàng / chiết khấu / tổng phiếu, derived across backend shapes. */
function purchaseAmounts(row: Row): { subtotal: number; discount: number; total: number } {
  const discount = toNumber(pick(row, ["discount_amount", "discount"]) ?? 0);
  const itemsTotal = itemsOf(row).reduce(
    (sum, i) => sum + toNumber(i.quantity ?? 0) * itemUnitCost(i),
    0,
  );
  const declaredSubtotal = pick(row, [
    "subtotal",
    "gross_total",
    "product_total",
    "items_total",
    "goods_total",
  ]);
  const declaredTotal = pick(row, ["total_amount", "grand_total", "total"]);
  const subtotal =
    declaredSubtotal !== undefined
      ? toNumber(declaredSubtotal)
      : itemsTotal > 0
        ? itemsTotal
        : declaredTotal !== undefined
          ? toNumber(declaredTotal) + discount
          : 0;
  const total =
    declaredTotal !== undefined ? toNumber(declaredTotal) : Math.max(0, subtotal - discount);
  return { subtotal, discount, total };
}

const supplierNameOf = (row: Row) =>
  nameOfPerson(pick(row, ["supplier_name_snapshot", "supplier_name", "supplier"])) ||
  textOf(pick(row, ["supplier_name_snapshot", "supplier_name"]));
const warehouseNameOf = (row: Row) =>
  nameOfPerson(pick(row, ["warehouse_name_snapshot", "warehouse_name", "warehouse"])) ||
  textOf(pick(row, ["warehouse_name_snapshot", "warehouse_name"]));
const importerNameOf = (row: Row) =>
  nameOfPerson(
    pick(row, ["imported_by_name", "importer_name", "imported_by", "importer", "created_by_name", "created_by"]),
  );
const batchCodeOf = (row: Row) => textOf(pick(row, ["batch_code", "purchase_batch", "batch"]));
const lotCodeOf = (row: Row) => textOf(pick(row, ["restock_lot_code"]));

/* ------------------------------------------------------------------ */
/* Purchase form (create + edit share it)                              */
/* ------------------------------------------------------------------ */

type Supplier = { id: number | null; name: string };

type PurchaseLine = {
  key: string;
  variantId: string;
  label: string;
  quantity: string;
  unitCost: string;
};

type PurchaseDraft = {
  supplier: string;
  warehouseId: string;
  importer: string;
  batch: string;
  restockLotId: string;
  discount: string;
  note: string;
  lines: PurchaseLine[];
};

let purchaseLineSeq = 0;
const newPurchaseLine = (): PurchaseLine => ({
  key: `purchase-line-${++purchaseLineSeq}`,
  variantId: "",
  label: "",
  quantity: "1",
  unitCost: "",
});

const emptyPurchaseDraft = (batch = ""): PurchaseDraft => ({
  supplier: "",
  warehouseId: "",
  importer: "",
  batch,
  restockLotId: "",
  discount: "",
  note: "",
  lines: [newPurchaseLine()],
});

function draftFromPurchase(row: Row, staff: StaffMember[]): PurchaseDraft {
  const items = itemsOf(row);
  let warehouseId = idOf(pick(row, ["warehouse_id", "warehouse"]));
  if (warehouseId === null) {
    const snapshot = warehouseNameOf(row);
    warehouseId =
      staff.find((s) => s.warehouseId !== null && snapshot.includes(s.name))?.warehouseId ??
      null;
  }
  const discount = pick(row, ["discount_amount", "discount"]);
  return {
    supplier: supplierNameOf(row) === "—" ? "" : supplierNameOf(row),
    warehouseId: warehouseId ? String(warehouseId) : "",
    importer: importerNameOf(row),
    batch: batchCodeOf(row) === "—" ? "" : batchCodeOf(row),
    restockLotId: row.restock_lot_id ? String(row.restock_lot_id) : "",
    discount: discount === undefined ? "" : String(Math.round(toNumber(discount))),
    note: String(pick(row, ["note", "internal_note"]) ?? ""),
    lines:
      items.length === 0
        ? [newPurchaseLine()]
        : items.map((i) => {
            const vid = idOf(
              pick(i, ["product_variant_id", "variant_id", "product_variant", "variant"]),
            );
            return {
              key: `purchase-line-${++purchaseLineSeq}`,
              variantId: vid ? String(vid) : "",
              label: itemLabel(i),
              quantity: String(toNumber(i.quantity ?? 1) || 1),
              unitCost: String(Math.round(itemUnitCost(i))),
            };
          }),
  };
}

function purchaseTotals(draft: PurchaseDraft) {
  const subtotal = draft.lines.reduce(
    (sum, l) => sum + (parseAmount(l.quantity) ?? 0) * (parseAmount(l.unitCost) ?? 0),
    0,
  );
  const discount = parseAmount(draft.discount) ?? 0;
  return { subtotal, discount, total: subtotal - discount };
}

function buildPurchaseBody(
  draft: PurchaseDraft,
  staff: StaffMember[],
  suppliers: Supplier[],
  editing: boolean,
): { body: Row } | { error: string } {
  const filled = draft.lines.filter((l) => l.variantId.trim() !== "");
  if (filled.length === 0) return { error: "Thêm ít nhất một dòng sản phẩm nhập hàng." };
  const items: Row[] = [];
  for (const line of filled) {
    const variantId = Number(line.variantId);
    const quantity = parseAmount(line.quantity);
    const unitCost = parseAmount(line.unitCost);
    if (
      !Number.isInteger(variantId) ||
      variantId <= 0 ||
      quantity === null ||
      !Number.isInteger(quantity) ||
      quantity <= 0 ||
      unitCost === null ||
      unitCost < 0
    ) {
      return {
        error: "Mỗi dòng nhập cần: biến thể hợp lệ, số lượng nguyên dương và giá vốn ≥ 0.",
      };
    }
    items.push({ product_variant_id: variantId, quantity, unit_cost: unitCost });
  }
  const { subtotal, discount } = purchaseTotals(draft);
  if (discount < 0) return { error: "Chiết khấu không được âm." };
  if (discount > subtotal) {
    return { error: "Chiết khấu đang lớn hơn tiền hàng — kiểm tra lại trước khi lưu." };
  }
  const supplier = draft.supplier.trim();
  const matchedSupplier = suppliers.find(
    (s) => s.name.toLowerCase() === supplier.toLowerCase(),
  );
  const warehouseStaff = staff.find(
    (s) => s.warehouseId !== null && String(s.warehouseId) === draft.warehouseId,
  );
  const importerStaff = staff.find((s) => s.name === draft.importer);
  const body: Row = {
    items,
    discount_amount: discount,
    discount,
    note: draft.note.trim(),
    ...(supplier
      ? {
          supplier_name: supplier,
          ...(matchedSupplier?.id ? { supplier_id: matchedSupplier.id } : {}),
        }
      : editing
        ? { supplier_name: "", supplier_id: null }
        : {}),
    ...(draft.warehouseId
      ? {
          warehouse_id: Number(draft.warehouseId),
          ...(warehouseStaff ? { warehouse_name: warehouseStaff.name } : {}),
        }
      : editing
        ? { warehouse_id: null }
        : {}),
    ...(draft.batch.trim()
      ? { batch_code: draft.batch.trim(), purchase_batch: draft.batch.trim() }
      : editing
        ? { batch_code: "", purchase_batch: "" }
        : {}),
    ...(draft.restockLotId
      ? { restock_lot_id: Number(draft.restockLotId) }
      : editing
        ? { restock_lot_id: null }
        : {}),
    ...(draft.importer
      ? {
          imported_by_name: draft.importer,
          ...(importerStaff?.id ? { imported_by_id: importerStaff.id } : {}),
        }
      : editing
        ? { imported_by_name: "", imported_by_id: null }
        : {}),
  };
  return { body };
}

function PurchaseForm({
  draft,
  setDraft,
  staff,
  suppliers,
  datalistId,
  onUnauthorized,
}: {
  draft: PurchaseDraft;
  setDraft: (d: PurchaseDraft) => void;
  staff: StaffMember[];
  suppliers: Supplier[];
  datalistId: string;
  onUnauthorized: () => void;
}) {
  const set = (partial: Partial<PurchaseDraft>) => setDraft({ ...draft, ...partial });
  const setLine = (key: string, partial: Partial<PurchaseLine>) =>
    set({ lines: draft.lines.map((l) => (l.key === key ? { ...l, ...partial } : l)) });
  const totals = purchaseTotals(draft);
  const totalQtyDraft = draft.lines.reduce(
    (sum, l) => sum + (parseAmount(l.quantity) ?? 0),
    0,
  );
  const [lots, setLots] = useState<Row[]>([]);
  useEffect(() => {
    apiFetch<unknown>("/admin/restock-lots/")
      .then((res) => { const d = unwrapEnvelope(res); setLots(Array.isArray(d) ? (d as Row[]) : []); })
      .catch(() => setLots([]));
  }, []);
  const warehouseKnown = staff.some(
    (s) => s.warehouseId !== null && String(s.warehouseId) === draft.warehouseId,
  );

  return (
    <div className="space-y-5">
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
        <label className={labelCls}>
          Nhà cung cấp
          <input
            value={draft.supplier}
            onChange={(e) => set({ supplier: e.target.value })}
            placeholder="Chọn nhà cung cấp hoặc nhập tên mới"
            list={datalistId}
            className={`${inputCls} mt-1.5`}
          />
          <datalist id={datalistId}>
            {suppliers.map((s) => (
              <option key={`${s.id ?? s.name}`} value={s.name} />
            ))}
          </datalist>
        </label>
        <label className={labelCls}>
          Nhập vào kho của
          <select
            value={draft.warehouseId}
            onChange={(e) => set({ warehouseId: e.target.value })}
            className={`${inputCls} mt-1.5`}
          >
            <option value="">— Chưa chọn kho —</option>
            {draft.warehouseId && !warehouseKnown && (
              <option value={draft.warehouseId}>Kho #{draft.warehouseId}</option>
            )}
            {staff
              .filter((s) => s.warehouseId !== null)
              .map((s) => (
                <option key={s.name} value={String(s.warehouseId)}>
                  Kho {s.name} (#{s.warehouseId})
                </option>
              ))}
          </select>
          {staff.every((s) => s.warehouseId === null) && (
            <span className="mt-1.5 block text-xs text-orange-300">
              Chưa có warehouse_id theo nhân viên từ máy chủ — phiếu nhập sẽ không gắn kho.
            </span>
          )}
        </label>
        <label className={labelCls}>
          Người nhập hàng
          <select
            value={draft.importer}
            onChange={(e) => set({ importer: e.target.value })}
            className={`${inputCls} mt-1.5`}
          >
            <option value="">— Chưa chọn —</option>
            {draft.importer && !staff.some((s) => s.name === draft.importer) && (
              <option value={draft.importer}>{draft.importer}</option>
            )}
            {staff.map((s) => (
              <option key={s.name} value={s.name}>
                {s.name}
              </option>
            ))}
          </select>
        </label>
        <label className={labelCls}>
          Đợt (tự load đợt lớn nhất, sửa được)
          <input
            value={draft.batch}
            onChange={(e) => set({ batch: e.target.value })}
            placeholder="Đợt hiện tại"
            className={`${inputCls} mt-1.5`}
          />
        </label>
        <label className={labelCls}>
          Lô nhập hàng (quỹ, không tính vào đợt bán)
          <select value={draft.restockLotId} onChange={(e) => set({ restockLotId: e.target.value })} className={`${inputCls} mt-1.5`}>
            <option value="">— Không, nhập theo đợt bán —</option>
            {lots.map((l) => (
              <option key={String(l.id)} value={String(l.id)}>
                Lô {String(l.code)} · đợt {String(l.source_batch_code)} · dự kiến {formatVND(l.planned_amount ?? 0)} · đã mua {formatVND(l.purchased_amount ?? l.spent_total ?? 0)} · còn lại {formatVND(l.remaining_amount ?? 0)}
              </option>
            ))}
          </select>
        </label>
        <label className={labelCls}>
          Chiết khấu (VNĐ)
          <input
            value={draft.discount}
            onChange={(e) => set({ discount: e.target.value })}
            placeholder="0"
            inputMode="numeric"
            className={`${inputCls} mt-1.5 text-right tabular-nums ${
              totals.discount > totals.subtotal && totals.subtotal > 0
                ? "border-red-400/70 text-red-200"
                : ""
            }`}
          />
          {totals.discount > totals.subtotal && totals.subtotal > 0 && (
            <span className="mt-1.5 block text-xs font-semibold text-red-300">
              Chiết khấu đang lớn hơn tiền hàng.
            </span>
          )}
        </label>
        <label className={`${labelCls} sm:col-span-2 lg:col-span-1`}>
          Ghi chú
          <input
            value={draft.note}
            onChange={(e) => set({ note: e.target.value })}
            placeholder="Ghi chú phiếu nhập…"
            className={`${inputCls} mt-1.5`}
          />
        </label>
      </div>

      <div className="space-y-3">
        <p className="text-sm font-medium text-emerald-100/80">Chi tiết nhập hàng</p>
        {draft.lines.map((line) => {
          const lineTotal =
            (parseAmount(line.quantity) ?? 0) * (parseAmount(line.unitCost) ?? 0);
          return (
            <div
              key={line.key}
              className="grid gap-3 sm:grid-cols-[1fr_110px_160px_150px_auto] sm:items-end"
            >
              <div className={labelCls}>
                Biến thể sản phẩm *
                <div className="mt-1.5">
                  <VariantPicker
                    value={line.variantId}
                    label={line.label}
                    onUnauthorized={onUnauthorized}
                    onChange={(variantId, label) => setLine(line.key, { variantId, label })}
                  />
                </div>
              </div>
              <label className={labelCls}>
                Số lượng *
                <input
                  value={line.quantity}
                  onChange={(e) => setLine(line.key, { quantity: e.target.value })}
                  inputMode="numeric"
                  className={`${inputCls} mt-1.5 text-right tabular-nums`}
                />
              </label>
              <label className={labelCls}>
                Giá vốn / đơn vị *
                <input
                  value={line.unitCost}
                  onChange={(e) => setLine(line.key, { unitCost: e.target.value })}
                  placeholder="VD: 350000"
                  inputMode="numeric"
                  className={`${inputCls} mt-1.5 text-right tabular-nums`}
                />
              </label>
              <div className={labelCls}>
                Thành tiền
                <p className="mt-1.5 flex h-11 items-center justify-end rounded-xl border border-emerald-100/10 bg-black/25 px-3.5 font-semibold tabular-nums whitespace-nowrap text-orange-200">
                  {formatVND(lineTotal)}
                </p>
              </div>
              <button
                type="button"
                aria-label="Xóa dòng nhập"
                disabled={draft.lines.length === 1}
                onClick={() =>
                  set({ lines: draft.lines.filter((l) => l.key !== line.key) })
                }
                className="flex h-11 items-center justify-center rounded-full border border-emerald-100/20 px-3 text-emerald-100/70 transition hover:bg-white/5 hover:text-red-300 disabled:opacity-30"
              >
                <Trash2 className="size-4" aria-hidden />
              </button>
            </div>
          );
        })}
        <button
          type="button"
          onClick={() => set({ lines: [...draft.lines, newPurchaseLine()] })}
          className={smallBtnCls}
        >
          <Plus className="size-4" aria-hidden /> Thêm dòng
        </button>
      </div>

      <TotalsBlock
        rows={[
          { label: "Tổng số lượng", value: totalQtyDraft.toLocaleString("vi-VN") },
          { label: "Tiền hàng", value: formatVND(totals.subtotal) },
          { label: "Chiết khấu", value: `− ${formatVND(totals.discount)}` },
          { label: "Tổng phiếu", value: formatVND(Math.max(0, totals.total)), strong: true },
        ]}
      />
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Nhập hàng                                                           */
/* ------------------------------------------------------------------ */

export function PurchasesSection({
  staff,
  currentStaffName = "",
  onUnauthorized,
  refreshNonce,
  onPurchased,
}: {
  staff: StaffMember[];
  currentStaffName?: string;
  onUnauthorized: () => void;
  refreshNonce: number;
  onPurchased: () => void;
}) {
  const list = useServerList("/admin/purchases/", { onUnauthorized, refreshNonce });
  const [printPaper, setPrintPaper] = usePrintPaper();
  const [suppliers, setSuppliers] = useState<Supplier[]>([]);
  const [batches, setBatches] = useState<{ code: string; count: number }[]>([]);
  const [currentBatch, setCurrentBatch] = useState("");
  const [creating, setCreating] = useState(false);
  const [createDraft, setCreateDraft] = useState<PurchaseDraft>(() => emptyPurchaseDraft());
  const [detail, setDetail] = useState<Row | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [editing, setEditing] = useState(false);
  const [editDraft, setEditDraft] = useState<PurchaseDraft | null>(null);
  const [saving, setSaving] = useState(false);
  const [transitioning, setTransitioning] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [lots, setLots] = useState<Row[]>([]);
  const [lotDetail, setLotDetail] = useState<Row | null>(null);
  const [lotDetailLoading, setLotDetailLoading] = useState(false);

  // Supplier datalist/filter + batch filter options + current batch.
  useEffect(() => {
    let cancelled = false;
    apiFetch<unknown>("/admin/masterdata/suppliers/?page_size=100")
      .then((data) => {
        if (cancelled) return;
        setSuppliers(
          parsePaginated<Row>(data)
            .rows.map((r) => ({
              id: idOf(r.id),
              name: String(pick(r, ["name", "supplier_name", "code"]) ?? "").trim(),
            }))
            .filter((s) => s.name !== ""),
        );
      })
      .catch((err: unknown) => {
        if (!cancelled && is401(err)) onUnauthorized();
        // Datalist is a convenience: free-text supplier still works.
      });
    apiFetch<unknown>("/admin/orders/batches/?page_size=100")
      .then((data) => {
        if (cancelled) return;
        const rows = asList<Row>(unwrapEnvelope(data));
        setBatches(
          rows
            .map((r) => ({
              code: String(pick(r, ["batch_code", "batch", "code"]) ?? "").trim(),
              count: toNumber(pick(r, ["orders_count", "count", "purchases_count"]) ?? 0),
            }))
            .filter((b) => b.code !== ""),
        );
      })
      .catch((err: unknown) => {
        if (!cancelled && is401(err)) onUnauthorized();
      });
    apiFetch<unknown>("/admin/restock-lots/")
      .then((data) => {
        if (cancelled) return;
        const d = unwrapEnvelope(data);
        setLots(Array.isArray(d) ? (d as Row[]) : []);
      })
      .catch((err: unknown) => {
        if (!cancelled && is401(err)) onUnauthorized();
      });
    fetchCurrentBatch()
      .then((code) => {
        if (!cancelled && code) setCurrentBatch(code);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [refreshNonce, onUnauthorized]);

  const batchOptions = batches.some((b) => b.code === currentBatch) || !currentBatch
    ? batches
    : [{ code: currentBatch, count: 0 }, ...batches];

  const patchExtra = (partial: Record<string, string>) =>
    list.patch({ extra: { ...list.filters.extra, ...partial } });

  const createPurchase = async () => {
    setMsg(null);
    setError(null);
    const built = buildPurchaseBody(createDraft, staff, suppliers, false);
    if ("error" in built) {
      setError(built.error);
      return;
    }
    setSaving(true);
    try {
      await apiFetch("/admin/purchases/", {
        method: "POST",
        body: JSON.stringify(built.body),
      });
      setCreating(false);
      setCreateDraft(emptyPurchaseDraft(currentBatch));
      setMsg("Đã tạo phiếu nhập hàng. Lịch sử và tồn kho đã được làm mới.");
      list.reload();
      onPurchased();
    } catch (err) {
      if (is401(err)) return onUnauthorized();
      setError(errorText(err, "Tạo phiếu nhập hàng thất bại."));
    } finally {
      setSaving(false);
    }
  };

  const openDetail = async (row: Row) => {
    setDetail(row);
    setEditing(false);
    setEditDraft(draftFromPurchase(row, staff));
    setMsg(null);
    setError(null);
    setDetailLoading(true);
    try {
      const data = await apiFetch<unknown>(`/admin/purchases/${row.id}/`);
      const fresh = unwrapEnvelope<Row>(data);
      if (fresh && typeof fresh === "object" && !Array.isArray(fresh)) {
        const merged = { ...row, ...fresh };
        setDetail(merged);
        setEditDraft(draftFromPurchase(merged, staff));
      }
    } catch (err) {
      if (is401(err)) return onUnauthorized();
      // Keep viewing/editing from the list row if detail fetch fails.
    } finally {
      setDetailLoading(false);
    }
  };

  const openLotDetail = async (lotId: unknown) => {
    if (!lotId) return;
    setLotDetailLoading(true);
    try {
      const d = unwrapEnvelope(await apiFetch<unknown>("/admin/restock-lots/"));
      const list = Array.isArray(d) ? (d as Row[]) : [];
      setLots(list);
      setLotDetail(list.find((l) => String(l.id) === String(lotId)) ?? null);
    } catch (err) {
      if (is401(err)) return onUnauthorized();
      setError(errorText(err, "Không tải được chi tiết lô nhập hàng."));
    } finally { setLotDetailLoading(false); }
  };

  const saveEdit = async () => {
    if (!detail || !editDraft) return;
    setMsg(null);
    setError(null);
    const built = buildPurchaseBody(editDraft, staff, suppliers, true);
    if ("error" in built) {
      setError(built.error);
      return;
    }
    setSaving(true);
    try {
      const updated = unwrapEnvelope<Row>(
        await apiFetch<unknown>(`/admin/purchases/${detail.id}/`, {
          method: "PATCH",
          body: JSON.stringify(built.body),
        }),
      );
      const merged =
        updated && typeof updated === "object" && !Array.isArray(updated)
          ? { ...detail, ...updated }
          : detail;
      setDetail(merged);
      setEditDraft(draftFromPurchase(merged, staff));
      setEditing(false);
      setMsg("Đã lưu thay đổi phiếu nhập hàng.");
      list.reload();
      onPurchased();
    } catch (err) {
      if (is401(err)) return onUnauthorized();
      setError(errorText(err, "Lưu phiếu nhập hàng thất bại."));
    } finally {
      setSaving(false);
    }
  };

  const transition = async (to: string) => {
    if (!detail) return;
    const no = textOf(detail.purchase_no ?? `#${textOf(detail.id)}`);
    if (
      to === "CANCELLED" &&
      !window.confirm(`Hủy phiếu nhập ${no}? Tồn kho liên quan sẽ được xử lý lại theo máy chủ.`)
    ) {
      return;
    }
    setMsg(null);
    setError(null);
    setTransitioning(to);
    try {
      const updated = unwrapEnvelope<Row>(
        await apiFetch<unknown>(`/admin/purchases/${detail.id}/`, {
          method: "PATCH",
          body: JSON.stringify({ status_code: to, status: to }),
        }),
      );
      const merged =
        updated && typeof updated === "object" && !Array.isArray(updated)
          ? { ...detail, ...updated }
          : { ...detail, status_code: to, allowed_transitions: undefined };
      setDetail(merged);
      setEditDraft(draftFromPurchase(merged, staff));
      setEditing(false);
      setMsg(
        `Phiếu ${no}: ${statusLabelOf(PURCHASE_STATUS, detail)} → ${
          PURCHASE_STATUS.find((s) => s.value === to)?.label ?? to
        }.`,
      );
      list.reload();
      onPurchased();
    } catch (err) {
      if (is401(err)) return onUnauthorized();
      setError(errorText(err, "Chuyển trạng thái phiếu nhập thất bại."));
    } finally {
      setTransitioning(null);
    }
  };

  const detailAmounts = detail ? purchaseAmounts(detail) : null;

  const printPurchase = () => {
    if (!detail || !detailAmounts) return;
    const ok = openPrintSlip(
      {
        title: `PHIẾU NHẬP HÀNG ${textOf(detail.purchase_no ?? `#${textOf(detail.id)}`)}`,
        metaLines: [
          `Ngày nhập: ${formatDate(pick(detail, ["purchase_date", "created_at"]))}${batchCodeOf(detail) !== "—" ? ` · Đợt ${batchCodeOf(detail)}` : ""}`,
          `Nhà cung cấp: ${supplierNameOf(detail)}`,
          `Kho nhập: ${warehouseNameOf(detail)} · Người nhập: ${importerNameOf(detail) || "—"}`,
          ...(textOf(pick(detail, ["note", "internal_note"])) !== "—"
            ? [`Ghi chú: ${textOf(pick(detail, ["note", "internal_note"]))}`]
            : []),
        ],
        columns: [
          { label: "#", align: "center" },
          { label: "Sản phẩm" },
          { label: "SL", align: "right" },
          { label: "Giá vốn", align: "right" },
          { label: "Thành tiền", align: "right" },
        ],
        rows: itemsOf(detail).map((item, idx) => [
          String(idx + 1),
          itemLabel(item),
          toNumber(item.quantity ?? 0).toLocaleString("vi-VN"),
          formatVND(itemUnitCost(item)),
          formatVND(toNumber(item.quantity ?? 0) * itemUnitCost(item)),
        ]),
        totals: [
          { label: "Tổng số lượng", value: totalQty(detail).toLocaleString("vi-VN") },
          { label: "Tiền hàng", value: formatVND(detailAmounts.subtotal) },
          { label: "Chiết khấu", value: `− ${formatVND(detailAmounts.discount)}` },
          { label: "Tổng phiếu", value: formatVND(detailAmounts.total), strong: true },
        ],
        signatures: ["Người giao hàng", "Người nhận hàng"],
      },
      printPaper,
    );
    if (!ok) toastError("Trình duyệt chặn cửa sổ in phiếu nhập.");
  };
  const detailTransitions = detail
    ? allowedTransitions(detail).filter((t) => t !== "CANCELLED")
    : [];

  return (
    <section>
      <div className="flex flex-wrap items-start gap-3">
        <div className="min-w-56 flex-1">
          <h2 className="text-2xl font-black tracking-tight text-white uppercase italic">
            Nhập hàng
          </h2>
          <p className="mt-1 text-sm text-emerald-100/60">
            Phiếu nhập theo đợt: Nháp → Đã đặt → Đã nhận → Hoàn thành. Lọc/phân trang trên máy
            chủ.
          </p>
        </div>
        <button
          type="button"
          onClick={() => {
            setCreateDraft((d) => {
              const me = staff.find((s) => s.name === currentStaffName);
              return {
                ...d,
                batch: d.batch || currentBatch,
                importer: d.importer || currentStaffName,
                warehouseId:
                  d.warehouseId ||
                  (me?.warehouseId ? String(me.warehouseId) : ""),
              };
            });
            setCreating(true);
            setMsg(null);
            setError(null);
          }}
          className={primaryBtnCls}
        >
          <Plus className="size-4" aria-hidden /> Tạo phiếu nhập
        </button>
      </div>

      <div className="mt-5">
        <FilterBar
          list={list}
          searchPlaceholder="Mã phiếu, nhà cung cấp, kho, đợt, sản phẩm…"
          statusOptions={PURCHASE_STATUS}
          staff={staff}
          sortOptions={[
            { value: "", label: "Mới nhất trước" },
            { value: "purchase_date", label: "Ngày nhập cũ → mới" },
            { value: "-total_amount", label: "Tổng phiếu cao → thấp" },
            { value: "total_amount", label: "Tổng phiếu thấp → cao" },
            { value: "batch_code", label: "Theo đợt (batch)" },
          ]}
        >
          <label className={labelCls}>
            Đợt (batch)
            <select
              value={list.filters.extra.batch_code ?? ""}
              onChange={(e) =>
                patchExtra({ batch_code: e.target.value, batch: e.target.value })
              }
              className={`${inputCls} mt-1.5`}
            >
              <option value="">Tất cả các đợt</option>
              {batchOptions.map((b) => (
                <option key={b.code} value={b.code}>
                  Đợt {b.code}
                  {b.count > 0 ? ` (${b.count.toLocaleString("vi-VN")})` : ""}
                </option>
              ))}
            </select>
          </label>
          <label className={labelCls}>
            Nhà cung cấp
            <select
              value={list.filters.extra.supplier_name ?? ""}
              onChange={(e) =>
                patchExtra({ supplier_name: e.target.value, supplier: e.target.value })
              }
              className={`${inputCls} mt-1.5`}
            >
              <option value="">Tất cả nhà cung cấp</option>
              {suppliers.map((s) => (
                <option key={`${s.id ?? s.name}`} value={s.name}>
                  {s.name}
                </option>
              ))}
            </select>
          </label>
          <label className={labelCls}>
            Lô nhập hàng
            <select
              value={list.filters.extra.restock_lot_id ?? ""}
              onChange={(e) => patchExtra({ restock_lot_id: e.target.value })}
              className={`${inputCls} mt-1.5`}
            >
              <option value="">Tất cả các lô</option>
              <option value="none">Không gắn lô (theo đợt bán)</option>
              {lots.map((l) => (
                <option key={String(l.id)} value={String(l.id)}>
                  Lô {String(l.code)} · đợt {String(l.source_batch_code)} · còn lại {formatVND(l.remaining_amount ?? 0)}
                </option>
              ))}
            </select>
          </label>
        </FilterBar>
      </div>

      <div className="mt-4 space-y-3">
        {error && !detail && !creating && <Notice kind="error">{error}</Notice>}
        {msg && !detail && !creating && <Notice kind="success">{msg}</Notice>}
        {list.error && <Notice kind="error">{list.error}</Notice>}
      </div>

      <div className="mt-5">
        {list.loading && list.rows.length === 0 ? (
          <LoadingRow label="Đang tải lịch sử nhập hàng…" />
        ) : list.rows.length === 0 ? (
          <EmptyRow label="Không có phiếu nhập nào khớp bộ lọc." />
        ) : (
          <div className={tableWrapCls}>
            <table className="w-full min-w-[1300px] text-left text-sm">
              <thead>
                <tr className="border-b border-emerald-400/15 text-xs tracking-widest text-orange-400 uppercase">
                  <th className={thCls}>Phiếu / Ngày</th>
                  <th className={thCls}>Nhà cung cấp</th>
                  <th className={thCls}>Kho · Người nhập</th>
                  <th className={thCls}>Đợt</th>
                  <th className={thCls}>Lô nhập</th>
                  <th className={numThCls}>SL</th>
                  <th className={numThCls}>Tiền hàng</th>
                  <th className={numThCls}>Chiết khấu</th>
                  <th className={numThCls}>Tổng phiếu</th>
                  <th className={centerThCls}>Trạng thái</th>
                  <th className={centerThCls}>Chi tiết</th>
                </tr>
              </thead>
              <tbody>
                {list.rows.map((r) => {
                  const amounts = purchaseAmounts(r);
                  const importer = importerNameOf(r);
                  return (
                    <tr
                      key={String(r.id)}
                      className="border-b border-white/5 last:border-0 hover:bg-white/[0.02]"
                    >
                      <td className={tdCls}>
                        <p className="font-semibold whitespace-nowrap text-emerald-50">
                          {textOf(r.purchase_no ?? `#${textOf(r.id)}`)}
                        </p>
                        <p className="mt-0.5 text-xs whitespace-nowrap text-emerald-100/55">
                          {formatDate(pick(r, ["purchase_date", "created_at"]))}
                        </p>
                      </td>
                      <td className={`${tdCls} max-w-56 text-emerald-100/80`}>
                        <span className="line-clamp-2">{supplierNameOf(r)}</span>
                      </td>
                      <td className={tdCls}>
                        <p className="whitespace-nowrap text-emerald-100/80">
                          {warehouseNameOf(r)}
                        </p>
                        {importer && (
                          <p className="mt-0.5 text-xs whitespace-nowrap text-emerald-100/55">
                            Người nhập: {importer}
                          </p>
                        )}
                      </td>
                      <td className={`${tdCls} whitespace-nowrap text-emerald-100/80`}>
                        {batchCodeOf(r)}
                      </td>
                      <td className={`${tdCls} whitespace-nowrap`}>
                        {r.restock_lot_id ? (
                          <button
                            type="button"
                            onClick={() => void openLotDetail(r.restock_lot_id)}
                            title="Xem chi tiết lô nhập hàng"
                            className="rounded-full bg-orange-500/15 px-3 py-1 text-xs font-bold text-orange-300 transition hover:bg-orange-500/25"
                          >
                            {lotCodeOf(r) !== "—" ? lotCodeOf(r) : `Lô #${textOf(r.restock_lot_id)}`}
                          </button>
                        ) : (
                          <span className="text-emerald-100/45">—</span>
                        )}
                      </td>
                      <td className={`${numTdCls} whitespace-nowrap text-emerald-50`}>
                        {totalQty(r).toLocaleString("vi-VN")}
                      </td>
                      <td className={`${numTdCls} whitespace-nowrap text-emerald-50`}>
                        {formatVND(amounts.subtotal)}
                      </td>
                      <td className={`${numTdCls} whitespace-nowrap text-emerald-100/75`}>
                        {amounts.discount > 0 ? `− ${formatVND(amounts.discount)}` : formatVND(0)}
                      </td>
                      <td className={`${numTdCls} font-bold whitespace-nowrap text-orange-200`}>
                        {formatVND(amounts.total)}
                      </td>
                      <td className={centerTdCls}>
                        <StatusBadge options={PURCHASE_STATUS} row={r} />
                        {r.is_cash_returned === true && (
                          <span className="mt-1.5 inline-flex rounded-full bg-orange-500/15 px-2.5 py-1 text-xs font-bold whitespace-nowrap text-orange-300">
                            Đã chuyển lại tiền
                          </span>
                        )}
                      </td>
                      <td className={centerTdCls}>
                        <button
                          type="button"
                          onClick={() => void openDetail(r)}
                          className={smallBtnCls}
                        >
                          Chi tiết
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
        <Pager list={list} />
      </div>

      {lotDetailLoading && (
        <div className="mt-4"><LoadingRow label="Đang tải chi tiết lô…" /></div>
      )}
      {lotDetail && (
        <OpsModal
          title={`Lô ${textOf(lotDetail.code)} · từ đợt ${textOf(lotDetail.source_batch_code)}`}
          subtitle="Chi tiết lô nhập hàng · các phiếu nhập gắn lô này xem ngay trong danh sách Nhập hàng (lọc theo lô)"
          badge={<span className="rounded-full bg-orange-500 px-3 py-1 text-xs font-bold text-emerald-950">{textOf(lotDetail.status)}</span>}
          onClose={() => setLotDetail(null)}
          maxWidth="max-w-6xl"
        >
          <div className="mt-4 grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
            {([
              ["Dự kiến nhập", lotDetail.planned_amount],
              ["Đã mua (các phiếu)", lotDetail.purchased_amount ?? lotDetail.spent_total],
              ["Còn lại so với dự kiến", lotDetail.remaining_amount],
              ["Đã gom quỹ", lotDetail.paid_total],
              ["Còn thiếu quỹ", lotDetail.shortfall],
              ["Lời rút ra", lotDetail.profit_withdrawal_total],
              ["Vốn góp thêm", lotDetail.extra_capital_total],
            ] as [string, unknown][]).map(([label, v]) => (
              <div key={label} className="rounded-2xl border border-emerald-400/15 bg-black/25 p-4">
                <p className="text-xs font-semibold tracking-widest text-orange-400 uppercase">{label}</p>
                <p className="mt-1 text-right text-xl font-black tabular-nums text-white">{formatVND(v ?? 0)}</p>
              </div>
            ))}
          </div>
          <h4 className="mt-6 text-base font-bold text-orange-50">
            Phiếu nhập của lô ({toNumber(lotDetail.purchases_count).toLocaleString("vi-VN")} phiếu)
          </h4>
          {(Array.isArray(lotDetail.purchases) ? (lotDetail.purchases as Row[]) : []).length === 0 ? (
            <p className="mt-2 text-sm text-emerald-100/60">Chưa có phiếu nào gắn lô này.</p>
          ) : (
            <div className={`${tableWrapCls} mt-3`}>
              <table className="w-full min-w-[760px] text-left text-sm">
                <thead><tr className="border-b border-emerald-400/15 text-xs tracking-widest text-orange-400 uppercase">
                  <th className={thCls}>Phiếu</th><th className={thCls}>Ngày nhập</th>
                  <th className={thCls}>Nhà cung cấp</th><th className={thCls}>Kho</th>
                  <th className={centerThCls}>Trạng thái</th>
                  <th className={numThCls}>Tổng phiếu</th>
                </tr></thead>
                <tbody>{(lotDetail.purchases as Row[]).map((p) => (
                  <tr key={textOf(p.id)} className="border-b border-white/5 last:border-0">
                    <td className={`${tdCls} font-semibold text-emerald-50`}>{textOf(p.purchase_no)}</td>
                    <td className={`${tdCls} tabular-nums whitespace-nowrap`}>{formatDate(p.purchase_date).slice(0, 10)}</td>
                    <td className={tdCls}>{textOf(p.supplier_name)}</td>
                    <td className={tdCls}>{textOf(p.warehouse_name)}</td>
                    <td className={centerTdCls}><span className="rounded-full bg-white/10 px-3 py-1 text-xs font-bold text-emerald-100/80">{textOf(p.status_code)}</span></td>
                    <td className={`${numTdCls} whitespace-nowrap font-semibold text-orange-200`}>{formatVND(p.total_amount ?? 0)}</td>
                  </tr>))}
                </tbody>
              </table>
            </div>
          )}
          <h4 className="mt-6 text-base font-bold text-orange-50">Bảng nộp tiền từng người</h4>
          <div className={`${tableWrapCls} mt-3`}>
            <table className="w-full min-w-[760px] text-left text-sm">
              <thead><tr className="border-b border-emerald-400/15 text-xs tracking-widest text-orange-400 uppercase">
                <th className={thCls}>Người</th>
                <th className={numThCls}>Cần nộp</th>
                <th className={numThCls}>Đã nộp</th>
                <th className={numThCls}>Còn lại</th>
              </tr></thead>
              <tbody>{(Array.isArray(lotDetail.contributions) ? (lotDetail.contributions as Row[]) : []).map((c) => (
                <tr key={textOf(c.id)} className="border-b border-white/5 last:border-0">
                  <td className={`${tdCls} font-semibold text-emerald-50`}>{textOf(c.staff_name)}</td>
                  {[c.amount_due, c.amount_paid, c.remaining].map((v, i) => (
                    <td key={i} className={`${numTdCls} whitespace-nowrap`}>{formatVND(v ?? 0)}</td>
                  ))}
                </tr>))}
              </tbody>
            </table>
          </div>
        </OpsModal>
      )}

      {creating && (
        <OpsModal
          title="Tạo phiếu nhập hàng"
          subtitle="Nhập nhiều dòng sản phẩm với giá vốn từng dòng; đợt tự load đợt lớn nhất, vẫn sửa được. Nhà cung cấp chọn từ danh sách hoặc nhập tên mới."
          onClose={() => setCreating(false)}
          footer={
            <>
              <button type="button" onClick={() => setCreating(false)} className={ghostBtnCls}>
                Hủy bỏ
              </button>
              <button
                type="button"
                disabled={saving}
                data-enter-save
                onClick={() => void createPurchase()}
                className={primaryBtnCls}
              >
                {saving && <LoaderCircle className="size-4 animate-spin" aria-hidden />}
                {saving ? "Đang ghi phiếu…" : "Tạo phiếu nhập"}
              </button>
            </>
          }
        >
          {error && (
            <div className="mb-4">
              <Notice kind="error">{error}</Notice>
            </div>
          )}
          <PurchaseForm
            draft={createDraft}
            setDraft={setCreateDraft}
            staff={staff}
            suppliers={suppliers}
            datalistId="purchase-supplier-options"
            onUnauthorized={onUnauthorized}
          />
        </OpsModal>
      )}

      {detail && detailAmounts && (
        <OpsModal
          title={`Phiếu nhập ${textOf(detail.purchase_no ?? `#${textOf(detail.id)}`)}`}
          badge={<StatusBadge options={PURCHASE_STATUS} row={detail} />}
          subtitle={
            <>
              {formatDate(pick(detail, ["purchase_date", "created_at"]))}
              {batchCodeOf(detail) !== "—" && ` · Đợt ${batchCodeOf(detail)}`}
              {detailLoading && " · Đang tải chi tiết…"}
            </>
          }
          onClose={() => setDetail(null)}
          footer={
            editing ? (
              <>
                <button
                  type="button"
                  onClick={() => {
                    setEditing(false);
                    setEditDraft(draftFromPurchase(detail, staff));
                    setError(null);
                  }}
                  className={ghostBtnCls}
                >
                  Hủy bỏ
                </button>
                <button
                  type="button"
                  disabled={saving}
                  data-enter-save
                  onClick={() => void saveEdit()}
                  className={primaryBtnCls}
                >
                  {saving && <LoaderCircle className="size-4 animate-spin" aria-hidden />}
                  {saving ? "Đang lưu…" : "Lưu thay đổi"}
                </button>
              </>
            ) : (
              <>
                {statusCodeOf(detail) !== "CANCELLED" && (
                  <button
                    type="button"
                    disabled={transitioning !== null}
                    onClick={() => void transition("CANCELLED")}
                    className={`${cancelBtnCls} mr-auto`}
                  >
                    {transitioning === "CANCELLED" && (
                      <LoaderCircle className="size-4 animate-spin" aria-hidden />
                    )}
                    Hủy phiếu
                  </button>
                )}
                <PrintPaperSelect paper={printPaper} onChange={setPrintPaper} />
                <button type="button" onClick={printPurchase} className={ghostBtnCls}>
                  <Printer className="size-4" aria-hidden /> In phiếu
                </button>
                <button type="button" onClick={() => setDetail(null)} className={ghostBtnCls}>
                  Đóng
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setEditDraft(draftFromPurchase(detail, staff));
                    setEditing(true);
                    setMsg(null);
                    setError(null);
                  }}
                  className={primaryBtnCls}
                >
                  Sửa phiếu
                </button>
              </>
            )
          }
        >
          <div className="rounded-3xl border border-emerald-400/15 bg-black/25 p-5">
            <OpsStepper
              steps={PURCHASE_FLOW}
              code={statusCodeOf(detail)}
              cancelledText="Phiếu nhập đã hủy."
              ariaLabel="Tiến trình phiếu nhập hàng"
            />
            {detailTransitions.length > 0 && (
              <div className="mt-5 flex flex-wrap gap-3">
                {detailTransitions.map((to) => (
                  <button
                    key={to}
                    type="button"
                    disabled={transitioning !== null}
                    onClick={() => void transition(to)}
                    className={primaryBtnCls}
                  >
                    {transitioning === to && (
                      <LoaderCircle className="size-4 animate-spin" aria-hidden />
                    )}
                    {PURCHASE_STATUS.find((s) => s.value === to)?.label ?? to}
                  </button>
                ))}
              </div>
            )}
          </div>

          {error && (
            <div className="mt-4">
              <Notice kind="error">{error}</Notice>
            </div>
          )}
          {msg && (
            <div className="mt-4">
              <Notice kind="success">{msg}</Notice>
            </div>
          )}

          <div className="mt-6">
            {editing && editDraft ? (
              <PurchaseForm
                draft={editDraft}
                setDraft={setEditDraft}
                staff={staff}
                suppliers={suppliers}
                datalistId="purchase-edit-supplier-options"
                onUnauthorized={onUnauthorized}
              />
            ) : (
              <div className="space-y-5">
                <InfoGrid
                  items={[
                    { label: "Nhà cung cấp", value: supplierNameOf(detail) },
                    { label: "Kho nhập", value: warehouseNameOf(detail) },
                    { label: "Người nhập", value: importerNameOf(detail) || "—" },
                    { label: "Đợt", value: batchCodeOf(detail) },
                    {
                      label: "Lô nhập hàng",
                      value: detail.restock_lot_id
                        ? `${lotCodeOf(detail) !== "—" ? lotCodeOf(detail) : `#${textOf(detail.restock_lot_id)}`}${detail.restock_lot_source_batch_code ? ` · từ đợt ${textOf(detail.restock_lot_source_batch_code)}` : ""}`
                        : "— (nhập theo đợt bán)",
                    },
                    {
                      label: "Ngày nhập",
                      value: formatDate(pick(detail, ["purchase_date", "created_at"])),
                    },
                    {
                      label: "Ghi chú",
                      value: textOf(pick(detail, ["note", "internal_note"])),
                    },
                  ]}
                />
                <div className={tableWrapCls}>
                  <table className="w-full min-w-[640px] text-left text-sm">
                    <thead>
                      <tr className="border-b border-emerald-400/15 text-xs tracking-widest text-orange-400 uppercase">
                        <th className={thCls}>Sản phẩm</th>
                        <th className={numThCls}>SL</th>
                        <th className={numThCls}>Giá vốn</th>
                        <th className={numThCls}>Thành tiền</th>
                      </tr>
                    </thead>
                    <tbody>
                      {itemsOf(detail).length === 0 ? (
                        <tr>
                          <td colSpan={4} className={`${tdCls} text-emerald-100/60`}>
                            Phiếu chưa có dòng sản phẩm nào.
                          </td>
                        </tr>
                      ) : (
                        itemsOf(detail).map((item, idx) => (
                          <tr
                            key={String(item.id ?? idx)}
                            className="border-b border-white/5 last:border-0"
                          >
                            <td className={`${tdCls} text-emerald-50`}>{itemLabel(item)}</td>
                            <td className={`${numTdCls} whitespace-nowrap text-emerald-50`}>
                              {toNumber(item.quantity ?? 0).toLocaleString("vi-VN")}
                            </td>
                            <td className={`${numTdCls} whitespace-nowrap text-emerald-100/75`}>
                              {formatVND(itemUnitCost(item))}
                            </td>
                            <td className={`${numTdCls} font-semibold whitespace-nowrap text-orange-200`}>
                              {formatVND(toNumber(item.quantity ?? 0) * itemUnitCost(item))}
                            </td>
                          </tr>
                        ))
                      )}
                    </tbody>
                  </table>
                </div>
                <TotalsBlock
                  rows={[
                    {
                      label: "Tổng số lượng",
                      value: totalQty(detail).toLocaleString("vi-VN"),
                    },
                    { label: "Tiền hàng", value: formatVND(detailAmounts.subtotal) },
                    {
                      label: "Chiết khấu",
                      value: `− ${formatVND(detailAmounts.discount)}`,
                    },
                    {
                      label: "Tổng phiếu",
                      value: formatVND(detailAmounts.total),
                      strong: true,
                    },
                  ]}
                />
              </div>
            )}
          </div>
        </OpsModal>
      )}
    </section>
  );
}

/* ------------------------------------------------------------------ */
/* Chia hàng                                                           */
/* ------------------------------------------------------------------ */

export function TransfersSection({
  staff,
  currentStaffName = "",
  onUnauthorized,
  refreshNonce,
  onTransferred,
}: {
  staff: StaffMember[];
  currentStaffName?: string;
  onUnauthorized: () => void;
  refreshNonce: number;
  onTransferred: () => void;
}) {
  const list = useServerList("/admin/transfers/", { onUnauthorized, refreshNonce });
  const [printPaper, setPrintPaper] = usePrintPaper();
  const [creating, setCreating] = useState(false);
  const [detail, setDetail] = useState<Row | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [editing, setEditing] = useState(false);
  const [transitioning, setTransitioning] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const patchExtra = (partial: Record<string, string>) =>
    list.patch({ extra: { ...list.filters.extra, ...partial } });

  /** Staff filter value encodes id vs name so extra params match the API. */
  const staffFilterValue = (side: "from" | "to") => {
    const extra = list.filters.extra;
    if (extra[`${side}_staff_id`]) return `id:${extra[`${side}_staff_id`]}`;
    if (extra[`${side}_staff`]) return `name:${extra[`${side}_staff`]}`;
    return "";
  };
  const patchStaffFilter = (side: "from" | "to", value: string) => {
    if (value.startsWith("id:")) {
      patchExtra({
        [`${side}_staff_id`]: value.slice(3),
        [`${side}_staff`]: "",
        [`${side}_staff_name`]: "",
      });
    } else if (value.startsWith("name:")) {
      const name = value.slice(5);
      patchExtra({
        [`${side}_staff_id`]: "",
        [`${side}_staff`]: name,
        [`${side}_staff_name`]: name,
      });
    } else {
      patchExtra({
        [`${side}_staff_id`]: "",
        [`${side}_staff`]: "",
        [`${side}_staff_name`]: "",
      });
    }
  };
  const staffFilterSelect = (label: string, side: "from" | "to") => (
    <label className={labelCls}>
      {label}
      <select
        value={staffFilterValue(side)}
        onChange={(e) => patchStaffFilter(side, e.target.value)}
        className={`${inputCls} mt-1.5`}
      >
        <option value="">Tất cả mọi người</option>
        {staff.map((s) => (
          <option key={s.name} value={s.id ? `id:${s.id}` : `name:${s.name}`}>
            {s.name}
          </option>
        ))}
      </select>
    </label>
  );

  const refreshDetail = useCallback(
    async (row: Row) => {
      setDetailLoading(true);
      try {
        const fresh = unwrapEnvelope<Row>(
          await apiFetch<unknown>(`/admin/transfers/${row.id}/`),
        );
        if (fresh && typeof fresh === "object" && !Array.isArray(fresh)) {
          setDetail({ ...row, ...fresh });
        }
      } catch (err) {
        if (is401(err)) return onUnauthorized();
        // Keep the list row if detail fetch fails.
      } finally {
        setDetailLoading(false);
      }
    },
    [onUnauthorized],
  );

  const openDetail = (row: Row) => {
    setDetail(row);
    setEditing(false);
    setMsg(null);
    setError(null);
    void refreshDetail(row);
  };

  const transition = async (to: string) => {
    if (!detail) return;
    const no = textOf(detail.transfer_no ?? `#${textOf(detail.id)}`);
    if (
      to === "CANCELLED" &&
      !window.confirm(`Hủy phiếu chia hàng ${no}? Tồn kho liên quan sẽ được xử lý lại theo máy chủ.`)
    ) {
      return;
    }
    setMsg(null);
    setError(null);
    setTransitioning(to);
    try {
      const updated = unwrapEnvelope<Row>(
        await apiFetch<unknown>(`/admin/transfers/${detail.id}/`, {
          method: "PATCH",
          body: JSON.stringify({ status_code: to, status: to }),
        }),
      );
      setDetail(
        updated && typeof updated === "object" && !Array.isArray(updated)
          ? { ...detail, ...updated }
          : { ...detail, status_code: to, allowed_transitions: undefined },
      );
      setEditing(false);
      setMsg(
        `Phiếu ${no}: ${statusLabelOf(TRANSFER_STATUS, detail)} → ${
          TRANSFER_STATUS.find((s) => s.value === to)?.label ?? to
        }.`,
      );
      list.reload();
      onTransferred();
    } catch (err) {
      if (is401(err)) return onUnauthorized();
      setError(errorText(err, "Chuyển trạng thái phiếu chia hàng thất bại."));
    } finally {
      setTransitioning(null);
    }
  };

  const detailParties = detail ? transferPartyNames(detail) : null;

  const printTransfer = () => {
    if (!detail || !detailParties) return;
    const ok = openPrintSlip(
      {
        title: `PHIẾU CHIA HÀNG ${textOf(detail.transfer_no ?? `#${textOf(detail.id)}`)}`,
        metaLines: [
          `Ngày chia: ${formatDate(pick(detail, ["transfer_date", "created_at"]))}`,
          `Người chia (kho nguồn): ${detailParties.from}`,
          `Người nhận (kho đích): ${detailParties.to}`,
          ...(textOf(pick(detail, ["note", "internal_note"])) !== "—"
            ? [`Ghi chú: ${textOf(pick(detail, ["note", "internal_note"]))}`]
            : []),
        ],
        columns: [
          { label: "#", align: "center" },
          { label: "Sản phẩm" },
          { label: "Số lượng", align: "right" },
        ],
        rows: itemsOf(detail).map((item, idx) => [
          String(idx + 1),
          itemLabel(item),
          toNumber(item.quantity ?? 0).toLocaleString("vi-VN"),
        ]),
        totals: [
          {
            label: "Tổng số lượng",
            value: totalQty(detail).toLocaleString("vi-VN"),
            strong: true,
          },
        ],
        signatures: ["Người chia hàng", "Người nhận hàng"],
      },
      printPaper,
    );
    if (!ok) toastError("Trình duyệt chặn cửa sổ in phiếu chia hàng.");
  };
  const detailTransitions = detail
    ? allowedTransitions(detail).filter((t) => t !== "CANCELLED")
    : [];

  return (
    <section>
      <div className="flex flex-wrap items-start gap-3">
        <div className="min-w-56 flex-1">
          <h2 className="text-2xl font-black tracking-tight text-white uppercase italic">
            Chia hàng
          </h2>
          <p className="mt-1 text-sm text-emerald-100/60">
            Chuyển tồn giữa kho của từng nhân viên theo phiếu nhiều dòng: Nháp → Đang chuyển →
            Hoàn thành. Lọc/phân trang trên máy chủ.
          </p>
        </div>
        <button
          type="button"
          onClick={() => {
            setCreating(true);
            setMsg(null);
            setError(null);
          }}
          className={primaryBtnCls}
        >
          <Plus className="size-4" aria-hidden /> Tạo phiếu chia hàng
        </button>
      </div>

      <TransferTab
        staff={staff}
        currentStaffName={currentStaffName}
        onUnauthorized={onUnauthorized}
        open={creating}
        onClose={() => setCreating(false)}
        onTransferred={() => {
          setCreating(false);
          setMsg("Đã tạo phiếu chia hàng. Lịch sử và tồn kho đã được làm mới.");
          list.reload();
          onTransferred();
        }}
      />

      <div className="mt-5">
        <FilterBar
          list={list}
          searchPlaceholder="Mã phiếu, kho nguồn/đích, sản phẩm, ghi chú…"
          statusOptions={TRANSFER_STATUS}
          staff={staff}
          showStaff={false}
          sortOptions={[
            { value: "", label: "Mới nhất trước" },
            { value: "transfer_date", label: "Ngày chia cũ → mới" },
            { value: "transfer_no", label: "Mã phiếu A–Z" },
          ]}
        >
          {staffFilterSelect("Người chia", "from")}
          {staffFilterSelect("Người nhận", "to")}
        </FilterBar>
      </div>

      <div className="mt-4 space-y-3">
        {error && !detail && <Notice kind="error">{error}</Notice>}
        {msg && !detail && <Notice kind="success">{msg}</Notice>}
        {list.error && <Notice kind="error">{list.error}</Notice>}
      </div>

      <div className="mt-5">
        {list.loading && list.rows.length === 0 ? (
          <LoadingRow label="Đang tải lịch sử chia hàng…" />
        ) : list.rows.length === 0 ? (
          <EmptyRow label="Không có phiếu chia hàng nào khớp bộ lọc." />
        ) : (
          <div className={tableWrapCls}>
            <table className="w-full min-w-[980px] text-left text-sm">
              <thead>
                <tr className="border-b border-emerald-400/15 text-xs tracking-widest text-orange-400 uppercase">
                  <th className={thCls}>Phiếu / Ngày</th>
                  <th className={thCls}>Người chia → Người nhận</th>
                  <th className={thCls}>Chi tiết</th>
                  <th className={numThCls}>Tổng SL</th>
                  <th className={centerThCls}>Trạng thái</th>
                  <th className={centerThCls}>Chi tiết</th>
                </tr>
              </thead>
              <tbody>
                {list.rows.map((r) => {
                  const parties = transferPartyNames(r);
                  return (
                    <tr
                      key={String(r.id)}
                      className="border-b border-white/5 last:border-0 hover:bg-white/[0.02]"
                    >
                      <td className={tdCls}>
                        <p className="font-semibold whitespace-nowrap text-emerald-50">
                          {textOf(r.transfer_no ?? `#${textOf(r.id)}`)}
                        </p>
                        <p className="mt-0.5 text-xs whitespace-nowrap text-emerald-100/55">
                          {formatDate(pick(r, ["transfer_date", "created_at"]))}
                        </p>
                      </td>
                      <td className={`${tdCls} whitespace-nowrap text-emerald-100/80`}>
                        {parties.from} <span className="text-orange-400">→</span> {parties.to}
                      </td>
                      <td className={`${tdCls} max-w-80 text-emerald-100/75`}>
                        <span className="line-clamp-2">{itemsSummary(r)}</span>
                        {Boolean(pick(r, ["note", "internal_note"])) && (
                          <span className="mt-0.5 block truncate text-xs text-emerald-100/50 italic">
                            {textOf(pick(r, ["note", "internal_note"]))}
                          </span>
                        )}
                      </td>
                      <td className={`${numTdCls} font-semibold whitespace-nowrap text-orange-200`}>
                        {totalQty(r).toLocaleString("vi-VN")}
                      </td>
                      <td className={centerTdCls}>
                        <StatusBadge options={TRANSFER_STATUS} row={r} />
                      </td>
                      <td className={centerTdCls}>
                        <button
                          type="button"
                          onClick={() => openDetail(r)}
                          className={smallBtnCls}
                        >
                          Chi tiết
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
        <Pager list={list} />
      </div>

      {detail && detailParties && (
        <OpsModal
          title={`Phiếu chia hàng ${textOf(detail.transfer_no ?? `#${textOf(detail.id)}`)}`}
          badge={<StatusBadge options={TRANSFER_STATUS} row={detail} />}
          subtitle={
            <>
              {formatDate(pick(detail, ["transfer_date", "created_at"]))} · {detailParties.from}{" "}
              → {detailParties.to}
              {detailLoading && " · Đang tải chi tiết…"}
            </>
          }
          onClose={() => setDetail(null)}
          footer={
            editing ? undefined : (
              <>
                {statusCodeOf(detail) !== "CANCELLED" && (
                  <button
                    type="button"
                    disabled={transitioning !== null}
                    onClick={() => void transition("CANCELLED")}
                    className={`${cancelBtnCls} mr-auto`}
                  >
                    {transitioning === "CANCELLED" && (
                      <LoaderCircle className="size-4 animate-spin" aria-hidden />
                    )}
                    Hủy phiếu
                  </button>
                )}
                <PrintPaperSelect paper={printPaper} onChange={setPrintPaper} />
                <button type="button" onClick={printTransfer} className={ghostBtnCls}>
                  <Printer className="size-4" aria-hidden /> In phiếu
                </button>
                <button type="button" onClick={() => setDetail(null)} className={ghostBtnCls}>
                  Đóng
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setEditing(true);
                    setMsg(null);
                    setError(null);
                  }}
                  className={primaryBtnCls}
                >
                  Sửa phiếu
                </button>
              </>
            )
          }
        >
          <div className="rounded-3xl border border-emerald-400/15 bg-black/25 p-5">
            <OpsStepper
              steps={TRANSFER_FLOW}
              code={statusCodeOf(detail)}
              cancelledText="Phiếu chia hàng đã hủy."
              ariaLabel="Tiến trình phiếu chia hàng"
            />
            {detailTransitions.length > 0 && (
              <div className="mt-5 flex flex-wrap gap-3">
                {detailTransitions.map((to) => (
                  <button
                    key={to}
                    type="button"
                    disabled={transitioning !== null}
                    onClick={() => void transition(to)}
                    className={primaryBtnCls}
                  >
                    {transitioning === to && (
                      <LoaderCircle className="size-4 animate-spin" aria-hidden />
                    )}
                    {TRANSFER_STATUS.find((s) => s.value === to)?.label ?? to}
                  </button>
                ))}
              </div>
            )}
          </div>

          {error && (
            <div className="mt-4">
              <Notice kind="error">{error}</Notice>
            </div>
          )}
          {msg && (
            <div className="mt-4">
              <Notice kind="success">{msg}</Notice>
            </div>
          )}

          <div className="mt-6">
            {editing ? (
              <TransferEditForm
                // Remount when the fresh detail lands so lines match server.
                key={String(detail.id) + String(detail.updated_at ?? "")}
                row={detail}
                staff={staff}
                onUnauthorized={onUnauthorized}
                onCancel={() => {
                  setEditing(false);
                  setError(null);
                }}
                onSaved={() => {
                  setEditing(false);
                  setMsg("Đã lưu thay đổi phiếu chia hàng.");
                  list.reload();
                  onTransferred();
                  void refreshDetail(detail);
                }}
              />
            ) : (
              <div className="space-y-5">
                <InfoGrid
                  items={[
                    { label: "Người chia (kho nguồn)", value: detailParties.from },
                    { label: "Người nhận (kho đích)", value: detailParties.to },
                    {
                      label: "Ngày chia",
                      value: formatDate(pick(detail, ["transfer_date", "created_at"])),
                    },
                    {
                      label: "Tổng số lượng",
                      value: (
                        <span className="tabular-nums">
                          {totalQty(detail).toLocaleString("vi-VN")}
                        </span>
                      ),
                    },
                    {
                      label: "Ghi chú",
                      value: textOf(pick(detail, ["note", "internal_note"])),
                    },
                  ]}
                />
                <div className={tableWrapCls}>
                  <table className="w-full min-w-[520px] text-left text-sm">
                    <thead>
                      <tr className="border-b border-emerald-400/15 text-xs tracking-widest text-orange-400 uppercase">
                        <th className={thCls}>Sản phẩm</th>
                        <th className={numThCls}>Số lượng</th>
                      </tr>
                    </thead>
                    <tbody>
                      {itemsOf(detail).length === 0 ? (
                        <tr>
                          <td colSpan={2} className={`${tdCls} text-emerald-100/60`}>
                            Phiếu chưa có dòng sản phẩm nào.
                          </td>
                        </tr>
                      ) : (
                        itemsOf(detail).map((item, idx) => (
                          <tr
                            key={String(item.id ?? idx)}
                            className="border-b border-white/5 last:border-0"
                          >
                            <td className={`${tdCls} text-emerald-50`}>{itemLabel(item)}</td>
                            <td className={`${numTdCls} font-semibold whitespace-nowrap text-orange-200`}>
                              {toNumber(item.quantity ?? 0).toLocaleString("vi-VN")}
                            </td>
                          </tr>
                        ))
                      )}
                      <tr className="border-t border-emerald-400/15">
                        <td className={`${tdCls} font-bold text-emerald-50`}>Tổng số lượng</td>
                        <td className={`${numTdCls} font-black whitespace-nowrap text-orange-200`}>
                          {totalQty(detail).toLocaleString("vi-VN")}
                        </td>
                      </tr>
                    </tbody>
                  </table>
                </div>
              </div>
            )}
          </div>
        </OpsModal>
      )}
    </section>
  );
}
