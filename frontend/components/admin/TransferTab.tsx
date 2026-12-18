"use client";

/**
 * Chia hàng (stock transfer between staff warehouses): create phiếu in a
 * modal with many lines, each picked from the source warehouse's current
 * stock (tồn shown next to the product, over-stock blocked), plus the
 * edit form used by the transfer detail modal in OpsSections.
 *   GET   /admin/inventory/?staff=<tên>&in_stock=true&page_size=100
 *   POST  /admin/transfers/        {from/to staff+warehouse, note, items[]}
 *   PATCH /admin/transfers/<id>/   {note, items[]}
 */

import { useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { ArrowRightLeft, CircleAlert, LoaderCircle, Plus, Trash2 } from "lucide-react";
import { apiFetch, parsePaginated } from "@/lib/api";
import {
  idOf,
  inventoryQty,
  nameOfPerson,
  pick,
  textOf,
  variantIdOf,
  type Row,
  type StaffMember,
} from "@/lib/adminOps";
import {
  Notice,
  errorText,
  ghostBtnCls,
  inputCls,
  is401,
  labelCls,
  parseAmount,
  primaryBtnCls,
  smallBtnCls,
  textareaCls,
} from "./adminUi";
import { OpsModal } from "./opsUi";
import VariantPicker from "./VariantPicker";

type TransferLine = {
  key: string;
  variantId: string;
  label: string;
  quantity: string;
  /** Pick via VariantPicker instead of the source-stock select. */
  manual: boolean;
};

let lineSeq = 0;
const newLine = (): TransferLine => ({
  key: `transfer-line-${++lineSeq}`,
  variantId: "",
  label: "",
  quantity: "1",
  manual: false,
});

type StockOption = { variantId: number; label: string; qty: number };

function stockLabel(row: Row): string {
  const name = textOf(
    pick(row, ["product_name", "product", "name", "variant_name", "product_name_snapshot"]),
  );
  const volume = pick(row, ["volume_ml"]);
  const sku = pick(row, ["sku", "variant_sku", "sku_snapshot"]);
  return `${name}${volume ? ` ${textOf(volume)}ml` : ""}${sku ? ` · ${textOf(sku)}` : ""}`;
}

/** Current in-stock rows of one person's warehouse (bounded page). */
function useSourceStock(fromName: string, onUnauthorized: () => void) {
  const [options, setOptions] = useState<StockOption[]>([]);
  const [loading, setLoading] = useState(false);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    if (!fromName) return;
    let cancelled = false;
    const t = window.setTimeout(() => setLoading(true), 0);
    const params = new URLSearchParams({
      page: "1",
      page_size: "100",
      staff: fromName,
      in_stock: "true",
      sort: "product_name",
    });
    apiFetch<unknown>(`/admin/inventory/?${params.toString()}`)
      .then((data) => {
        if (cancelled) return;
        const byVariant = new Map<number, StockOption>();
        for (const row of parsePaginated<Row>(data).rows) {
          const vid = variantIdOf(row);
          if (vid === null) continue;
          const existing = byVariant.get(vid);
          if (existing) existing.qty += inventoryQty(row);
          else byVariant.set(vid, { variantId: vid, label: stockLabel(row), qty: inventoryQty(row) });
        }
        setOptions(Array.from(byVariant.values()));
        setFailed(false);
        setLoading(false);
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        if (is401(err)) return onUnauthorized();
        setOptions([]);
        setFailed(true);
        setLoading(false);
      });
    return () => {
      cancelled = true;
      window.clearTimeout(t);
    };
  }, [fromName, onUnauthorized]);

  const stockByVariant = useMemo(
    () => new Map(options.map((o) => [o.variantId, o])),
    [options],
  );
  return { options, stockByVariant, loading, failed };
}

/** Requested quantity aggregated per variant (duplicate lines add up). */
function requestedByVariant(lines: TransferLine[]): Map<number, number> {
  const map = new Map<number, number>();
  for (const line of lines) {
    const vid = Number(line.variantId);
    if (!Number.isInteger(vid) || vid <= 0) continue;
    map.set(vid, (map.get(vid) ?? 0) + (parseAmount(line.quantity) ?? 0));
  }
  return map;
}

function TransferLinesEditor({
  lines,
  setLines,
  fromName,
  stock,
  originalQty,
  onUnauthorized,
}: {
  lines: TransferLine[];
  setLines: (lines: TransferLine[]) => void;
  fromName: string;
  stock: ReturnType<typeof useSourceStock>;
  /** Qty already on the phiếu being edited: still available to re-allocate. */
  originalQty?: Map<number, number>;
  onUnauthorized: () => void;
}) {
  const requested = requestedByVariant(lines);
  const availableOf = (variantId: string): number | null => {
    if (stock.failed) return null; // unknown stock: warn, do not block
    const vid = Number(variantId);
    if (!Number.isInteger(vid) || vid <= 0) return null;
    return (stock.stockByVariant.get(vid)?.qty ?? 0) + (originalQty?.get(vid) ?? 0);
  };
  const setLine = (key: string, partial: Partial<TransferLine>) =>
    setLines(lines.map((l) => (l.key === key ? { ...l, ...partial } : l)));

  const totalQty = lines.reduce((sum, l) => sum + (parseAmount(l.quantity) ?? 0), 0);

  return (
    <div className="space-y-3">
      <p className="text-sm font-medium text-emerald-100/80">
        Chi tiết chia hàng{" "}
        <span className="text-emerald-100/50">
          (tồn hiện tại của kho {fromName || "—"}
          {stock.loading ? " · đang tải…" : ""})
        </span>
      </p>
      {stock.failed && (
        <Notice kind="error">
          Không tải được tồn kho của {fromName} để đối chiếu — vẫn tạo được phiếu, máy chủ sẽ
          kiểm tra tồn khi ghi.
        </Notice>
      )}
      {!stock.loading && !stock.failed && stock.options.length === 0 && (
        <p className="text-sm text-orange-300">
          Chưa thấy dòng tồn còn hàng nào thuộc kho của {fromName}. Có thể tìm sản phẩm khác ở
          từng dòng, nhưng số lượng vượt tồn sẽ bị chặn.
        </p>
      )}
      {lines.map((line, idx) => {
        const available = availableOf(line.variantId);
        const wanted = requested.get(Number(line.variantId)) ?? 0;
        const overStock = available !== null && line.variantId !== "" && wanted > available;
        const inStockList = stock.stockByVariant.has(Number(line.variantId));
        return (
          <div key={line.key} className="rounded-2xl border border-emerald-400/15 bg-black/20 p-4">
            <div className="grid gap-3 sm:grid-cols-[1fr_120px_auto] sm:items-end">
              <div className={labelCls}>
                Sản phẩm *
                <div className="mt-1.5">
                  {line.manual ? (
                    <VariantPicker
                      value={line.variantId}
                      label={line.label}
                      onUnauthorized={onUnauthorized}
                      onChange={(variantId, label) => setLine(line.key, { variantId, label })}
                    />
                  ) : (
                    <select
                      value={line.variantId}
                      onChange={(e) => {
                        const opt = stock.stockByVariant.get(Number(e.target.value));
                        setLine(line.key, {
                          variantId: e.target.value,
                          label: opt?.label ?? "",
                        });
                      }}
                      className={inputCls}
                      aria-label={`Sản phẩm dòng ${idx + 1}`}
                    >
                      <option value="">— Chọn sản phẩm từ tồn kho chia —</option>
                      {line.variantId && !inStockList && (
                        <option value={line.variantId}>
                          {line.label || `Biến thể #${line.variantId}`} · tồn hiện tại{" "}
                          {available ?? "—"}
                        </option>
                      )}
                      {stock.options.map((o) => (
                        <option key={o.variantId} value={o.variantId}>
                          {o.label} · tồn {o.qty.toLocaleString("vi-VN")}
                        </option>
                      ))}
                    </select>
                  )}
                </div>
              </div>
              <label className={labelCls}>
                Số lượng *
                <input
                  value={line.quantity}
                  onChange={(e) => setLine(line.key, { quantity: e.target.value })}
                  inputMode="numeric"
                  className={`${inputCls} mt-1.5 text-right tabular-nums ${
                    overStock ? "border-red-400/70 text-red-200" : ""
                  }`}
                />
              </label>
              <button
                type="button"
                aria-label="Xóa dòng chia hàng"
                disabled={lines.length === 1}
                onClick={() => setLines(lines.filter((l) => l.key !== line.key))}
                className="flex h-11 items-center justify-center rounded-full border border-emerald-100/20 px-3 text-emerald-100/70 transition hover:bg-white/5 hover:text-red-300 disabled:opacity-30"
              >
                <Trash2 className="size-4" aria-hidden />
              </button>
            </div>
            <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs">
              {line.variantId && (
                <span className={overStock ? "font-bold text-red-300" : "text-emerald-100/60"}>
                  Tồn kho chia:{" "}
                  <span className="tabular-nums">
                    {available === null ? "chưa rõ" : available.toLocaleString("vi-VN")}
                  </span>
                  {originalQty?.get(Number(line.variantId))
                    ? ` (gồm ${originalQty.get(Number(line.variantId))?.toLocaleString("vi-VN")} đã có trên phiếu)`
                    : ""}
                  {overStock &&
                    ` — đang chia ${wanted.toLocaleString("vi-VN")}, vượt tồn! Giảm số lượng để tiếp tục.`}
                </span>
              )}
              <button
                type="button"
                onClick={() => setLine(line.key, { manual: !line.manual })}
                className="font-semibold text-orange-300 underline-offset-2 hover:underline"
              >
                {line.manual ? "Chọn từ tồn kho chia" : "Tìm sản phẩm khác"}
              </button>
            </div>
          </div>
        );
      })}
      <div className="flex flex-wrap items-center gap-3">
        <button
          type="button"
          onClick={() => setLines([...lines, newLine()])}
          className={smallBtnCls}
        >
          <Plus className="size-4" aria-hidden /> Thêm dòng
        </button>
        <p className="ml-auto text-sm text-emerald-100/70">
          Tổng số lượng:{" "}
          <strong className="text-right tabular-nums text-orange-200">
            {totalQty.toLocaleString("vi-VN")}
          </strong>
        </p>
      </div>
    </div>
  );
}

/** Validate + merge duplicate variants; returns items or an error message. */
function buildItems(
  lines: TransferLine[],
  stock: ReturnType<typeof useSourceStock>,
  originalQty?: Map<number, number>,
): { items: { product_variant_id: number; quantity: number }[] } | { error: string } {
  const filled = lines.filter((l) => l.variantId.trim() !== "");
  if (filled.length === 0) return { error: "Chọn ít nhất một sản phẩm để chia hàng." };
  for (const line of filled) {
    const qty = parseAmount(line.quantity);
    if (qty === null || !Number.isInteger(qty) || qty <= 0) {
      return { error: "Mỗi dòng chia hàng cần số lượng nguyên dương." };
    }
  }
  if (!stock.failed) {
    for (const [vid, wanted] of requestedByVariant(filled)) {
      const available =
        (stock.stockByVariant.get(vid)?.qty ?? 0) + (originalQty?.get(vid) ?? 0);
      if (wanted > available) {
        const label =
          stock.stockByVariant.get(vid)?.label ??
          filled.find((l) => Number(l.variantId) === vid)?.label ??
          `Biến thể #${vid}`;
        return {
          error: `“${label}” chỉ còn tồn ${available.toLocaleString("vi-VN")} ở kho chia, không chia được ${wanted.toLocaleString("vi-VN")}.`,
        };
      }
    }
  }
  const merged = new Map<number, number>();
  for (const line of filled) {
    const vid = Number(line.variantId);
    merged.set(vid, (merged.get(vid) ?? 0) + (parseAmount(line.quantity) ?? 0));
  }
  return {
    items: Array.from(merged, ([product_variant_id, quantity]) => ({
      product_variant_id,
      quantity,
    })),
  };
}

function StaffSelect({
  label,
  value,
  staff,
  onChange,
  disabled,
}: {
  label: string;
  value: string;
  staff: StaffMember[];
  onChange: (v: string) => void;
  disabled?: boolean;
}) {
  const known = staff.some((s) => s.name === value);
  return (
    <label className={labelCls}>
      {label}
      <select
        value={value}
        disabled={disabled}
        onChange={(e) => onChange(e.target.value)}
        className={`${inputCls} mt-1.5 disabled:opacity-60`}
      >
        <option value="">— Chưa chọn —</option>
        {!known && value && <option value={value}>{value}</option>}
        {staff.map((s) => (
          <option key={s.name} value={s.name}>
            {s.name}
            {s.warehouseId ? ` · kho #${s.warehouseId}` : ""}
          </option>
        ))}
      </select>
    </label>
  );
}

export default function TransferTab({
  staff,
  currentStaffName = "",
  onTransferred,
  onUnauthorized,
  open,
  onClose,
}: {
  staff: StaffMember[];
  currentStaffName?: string;
  onTransferred: () => void;
  onUnauthorized: () => void;
  /** Controlled from OpsSections header button; uncontrolled standalone. */
  open?: boolean;
  onClose?: () => void;
}) {
  const [ownOpen, setOwnOpen] = useState(false);
  const isOpen = open ?? ownOpen;
  const close = () => {
    setOwnOpen(false);
    onClose?.();
  };

  const [fromName, setFromName] = useState(currentStaffName);
  const [toName, setToName] = useState("");
  const [lines, setLines] = useState<TransferLine[]>([newLine()]);
  const [note, setNote] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const from = staff.find((s) => s.name === fromName) ?? staff[0];
  const to = staff.find((s) => s.name === toName) ?? staff[1] ?? staff[0];
  const stock = useSourceStock(isOpen ? (from?.name ?? "") : "", onUnauthorized);

  // Changing the source warehouse invalidates stock-based picks.
  const prevFrom = useRef<string>("");
  useEffect(() => {
    const name = from?.name ?? "";
    if (prevFrom.current && prevFrom.current !== name) {
      setLines([newLine()]);
    }
    prevFrom.current = name;
  }, [from?.name]);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    if (!from || !to || from.name === to.name) {
      setError("Chọn hai người khác nhau để chia hàng (kho chia ≠ kho nhận).");
      return;
    }
    const built = buildItems(lines, stock);
    if ("error" in built) {
      setError(built.error);
      return;
    }
    setSubmitting(true);
    try {
      await apiFetch("/admin/transfers/", {
        method: "POST",
        body: JSON.stringify({
          ...(from.warehouseId ? { from_warehouse_id: from.warehouseId } : {}),
          ...(to.warehouseId ? { to_warehouse_id: to.warehouseId } : {}),
          ...(from.id ? { from_staff_id: from.id } : {}),
          ...(to.id ? { to_staff_id: to.id } : {}),
          from_staff_name: from.name,
          to_staff_name: to.name,
          items: built.items,
          ...(note.trim() ? { note: note.trim() } : {}),
        }),
      });
      setLines([newLine()]);
      setNote("");
      close();
      onTransferred();
    } catch (err) {
      if (is401(err)) return onUnauthorized();
      setError(errorText(err, "Chia hàng thất bại."));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <>
      {open === undefined && (
        <div className="flex flex-wrap items-start gap-3">
          <div className="min-w-56 flex-1">
            <h2 className="flex items-center gap-2.5 text-2xl font-black tracking-tight text-white uppercase italic">
              <ArrowRightLeft className="size-6 text-orange-500" aria-hidden /> Chia hàng
            </h2>
            <p className="mt-1 text-sm text-emerald-100/60">
              Chuyển tồn giữa kho của từng nhân viên theo phiếu nhiều dòng.
            </p>
          </div>
          <button type="button" onClick={() => setOwnOpen(true)} className={primaryBtnCls}>
            <Plus className="size-4" aria-hidden /> Tạo phiếu chia hàng
          </button>
        </div>
      )}
      {isOpen && (
        <OpsModal
          title="Tạo phiếu chia hàng"
          subtitle="Mỗi nhân viên giữ một kho riêng. Chọn kho chia → kho nhận, rồi thêm từng dòng sản phẩm theo tồn hiện tại của kho chia."
          onClose={close}
        >
          <form onSubmit={submit} noValidate className="space-y-5">
            <div className="grid gap-4 sm:grid-cols-2">
              <StaffSelect
                label="Kho chia (từ kho của) *"
                value={from?.name ?? ""}
                staff={staff}
                onChange={setFromName}
              />
              <StaffSelect
                label="Kho nhận (sang kho của) *"
                value={to?.name ?? ""}
                staff={staff}
                onChange={setToName}
              />
            </div>
            {from && to && from.name === to.name && (
              <p role="alert" className="flex gap-2 rounded-xl border border-red-400/40 bg-red-400/10 px-4 py-3 text-sm text-red-200">
                <CircleAlert className="mt-0.5 size-4 shrink-0" aria-hidden />
                Kho chia và kho nhận đang trùng nhau — chọn hai người khác nhau.
              </p>
            )}
            <TransferLinesEditor
              lines={lines}
              setLines={setLines}
              fromName={from?.name ?? ""}
              stock={stock}
              onUnauthorized={onUnauthorized}
            />
            <label className={labelCls}>
              Ghi chú
              <textarea
                value={note}
                onChange={(e) => setNote(e.target.value)}
                placeholder="VD: chia hàng đợt mới về…"
                rows={2}
                className={`${textareaCls} mt-1.5`}
              />
            </label>
            {error && <Notice kind="error">{error}</Notice>}
            <div className="flex flex-wrap justify-end gap-3">
              <button type="button" onClick={close} className={ghostBtnCls}>
                Hủy bỏ
              </button>
              <button type="submit" disabled={submitting} className={primaryBtnCls}>
                {submitting && <LoaderCircle className="size-4 animate-spin" aria-hidden />}
                {submitting ? "Đang ghi phiếu…" : "Tạo phiếu chia hàng"}
              </button>
            </div>
          </form>
        </OpsModal>
      )}
    </>
  );
}

/** Names on a transfer row across backend shapes. */
export function transferPartyNames(row: Row): { from: string; to: string } {
  const from =
    nameOfPerson(
      pick(row, [
        "from_staff_name",
        "source_staff_name",
        "from_staff",
        "source_staff",
        "source_warehouse_snapshot",
        "from_warehouse_name",
        "source_warehouse_name",
        "source_warehouse",
        "from_warehouse",
      ]),
    ) || textOf(pick(row, ["source_warehouse_snapshot", "from_warehouse_name"]));
  const to =
    nameOfPerson(
      pick(row, [
        "to_staff_name",
        "destination_staff_name",
        "to_staff",
        "destination_staff",
        "destination_warehouse_snapshot",
        "to_warehouse_name",
        "destination_warehouse_name",
        "destination_warehouse",
        "to_warehouse",
      ]),
    ) || textOf(pick(row, ["destination_warehouse_snapshot", "to_warehouse_name"]));
  return { from, to };
}

function linesFromTransfer(row: Row): TransferLine[] {
  const items = Array.isArray(row.items) ? (row.items as Row[]) : [];
  if (items.length === 0) return [newLine()];
  return items.map((i) => {
    const vid = idOf(pick(i, ["product_variant_id", "variant_id", "product_variant", "variant"]));
    const name = textOf(
      pick(i, ["product_name_snapshot", "product_name", "name", "sku_snapshot", "sku"]),
    );
    const volume = pick(i, ["volume_ml"]);
    return {
      key: `transfer-line-${++lineSeq}`,
      variantId: vid ? String(vid) : "",
      label: `${name}${volume ? ` ${textOf(volume)}ml` : ""}`,
      quantity: String(Math.round(Number(i.quantity ?? 1)) || 1),
      manual: false,
    };
  });
}

/**
 * Edit ghi chú + dòng of an existing phiếu (kho chia/nhận giữ nguyên).
 * Available stock = tồn hiện tại kho chia + SL đã có trên phiếu, so
 * re-saving the same lines never trips the over-stock block.
 */
export function TransferEditForm({
  row,
  staff,
  onUnauthorized,
  onSaved,
  onCancel,
}: {
  row: Row;
  staff: StaffMember[];
  onUnauthorized: () => void;
  onSaved: () => void;
  onCancel: () => void;
}) {
  const parties = transferPartyNames(row);
  // Snapshot may read "Kho <tên>": resolve to the staff name for stock lookup.
  const resolveStaff = (name: string) =>
    staff.find((s) => name === s.name || name.includes(s.name))?.name ?? name;
  const fromName = resolveStaff(parties.from);
  const toName = resolveStaff(parties.to);
  const [lines, setLines] = useState<TransferLine[]>(() => linesFromTransfer(row));
  const [note, setNote] = useState(() => String(pick(row, ["note", "internal_note"]) ?? ""));
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const stock = useSourceStock(fromName === "—" ? "" : fromName, onUnauthorized);
  const originalQty = useMemo(() => {
    const map = new Map<number, number>();
    const items = Array.isArray(row.items) ? (row.items as Row[]) : [];
    for (const i of items) {
      const vid = idOf(pick(i, ["product_variant_id", "variant_id", "product_variant", "variant"]));
      if (vid !== null) map.set(vid, (map.get(vid) ?? 0) + (Number(i.quantity ?? 0) || 0));
    }
    return map;
  }, [row]);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    const built = buildItems(lines, stock, originalQty);
    if ("error" in built) {
      setError(built.error);
      return;
    }
    setSubmitting(true);
    try {
      await apiFetch(`/admin/transfers/${row.id}/`, {
        method: "PATCH",
        body: JSON.stringify({ note: note.trim(), items: built.items }),
      });
      onSaved();
    } catch (err) {
      if (is401(err)) return onUnauthorized();
      setError(errorText(err, "Lưu phiếu chia hàng thất bại."));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <form onSubmit={submit} noValidate className="space-y-5">
      <div className="grid gap-4 sm:grid-cols-2">
        <StaffSelect label="Kho chia (từ kho của)" value={fromName} staff={staff} onChange={() => undefined} disabled />
        <StaffSelect label="Kho nhận (sang kho của)" value={toName} staff={staff} onChange={() => undefined} disabled />
      </div>
      <TransferLinesEditor
        lines={lines}
        setLines={setLines}
        fromName={fromName}
        stock={stock}
        originalQty={originalQty}
        onUnauthorized={onUnauthorized}
      />
      <label className={labelCls}>
        Ghi chú
        <textarea
          value={note}
          onChange={(e) => setNote(e.target.value)}
          placeholder="Ghi chú phiếu chia hàng…"
          rows={2}
          className={`${textareaCls} mt-1.5`}
        />
      </label>
      {error && <Notice kind="error">{error}</Notice>}
      <div className="flex flex-wrap justify-end gap-3">
        <button type="button" onClick={onCancel} className={ghostBtnCls}>
          Hủy bỏ
        </button>
        <button type="submit" disabled={submitting} className={primaryBtnCls}>
          {submitting && <LoaderCircle className="size-4 animate-spin" aria-hidden />}
          {submitting ? "Đang lưu…" : "Lưu thay đổi"}
        </button>
      </div>
    </form>
  );
}
