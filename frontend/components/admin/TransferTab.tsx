"use client";

import { useEffect, useState, type FormEvent } from "react";
import { ArrowRightLeft, CircleAlert, LoaderCircle } from "lucide-react";
import { ApiError, apiFetch, parsePaginated } from "@/lib/api";
import {
  inventoryQty,
  pick,
  textOf,
  variantIdOf,
  type Row,
  type StaffMember,
} from "@/lib/adminOps";

const inputCls =
  "h-11 w-full rounded-xl border border-emerald-100/20 bg-[#06120b] px-3.5 text-emerald-50 placeholder:text-emerald-100/35 focus:border-orange-400 focus:outline-none";
const labelCls = "block text-sm font-medium text-emerald-100/80";

/** Candidate transfer endpoints; only a 404 moves to the next candidate. */
const TRANSFER_ENDPOINTS = [
  "/admin/inventory/transfers/",
  "/admin/transfers/",
  "/admin/stock-transfers/",
];

export default function TransferTab({
  staff,
  onTransferred,
  onUnauthorized,
}: {
  staff: StaffMember[];
  onTransferred: () => void;
  onUnauthorized: () => void;
}) {
  const [fromName, setFromName] = useState("");
  const [toName, setToName] = useState("");
  const [variantId, setVariantId] = useState("");
  const [quantity, setQuantity] = useState("1");
  const [note, setNote] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);

  const from = staff.find((s) => s.name === fromName) ?? staff[0];
  const to = staff.find((s) => s.name === toName) ?? staff[1] ?? staff[0];

  // Source stock is fetched per person from the server (bounded page),
  // not from a whole-table inventory load.
  const [sourceRows, setSourceRows] = useState<Row[]>([]);
  const [sourceLoading, setSourceLoading] = useState(false);
  const fromNameKey = from?.name ?? "";
  useEffect(() => {
    if (!fromNameKey) return;
    let cancelled = false;
    const t = window.setTimeout(() => setSourceLoading(true), 0);
    const params = new URLSearchParams({
      page: "1",
      page_size: "100",
      staff: fromNameKey,
      in_stock: "true",
      sort: "product_name",
    });
    apiFetch<unknown>(`/admin/inventory/?${params.toString()}`)
      .then((data) => {
        if (cancelled) return;
        setSourceRows(parsePaginated<Row>(data).rows);
        setSourceLoading(false);
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        if (err instanceof ApiError && err.status === 401) return onUnauthorized();
        setSourceRows([]);
        setSourceLoading(false);
      });
    return () => {
      cancelled = true;
      window.clearTimeout(t);
    };
  }, [fromNameKey, onUnauthorized]);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    setSuccess(null);
    if (!from || !to || from.name === to.name) {
      setError("Chọn hai người khác nhau để chia hàng.");
      return;
    }
    const qty = Number(quantity);
    if (!variantId || !Number.isInteger(qty) || qty <= 0) {
      setError("Chọn sản phẩm và số lượng nguyên dương.");
      return;
    }
    const body = {
      ...(from.warehouseId ? { from_warehouse_id: from.warehouseId } : {}),
      ...(to.warehouseId ? { to_warehouse_id: to.warehouseId } : {}),
      ...(from.id ? { from_staff_id: from.id } : {}),
      ...(to.id ? { to_staff_id: to.id } : {}),
      from_staff_name: from.name,
      to_staff_name: to.name,
      product_variant_id: Number(variantId),
      quantity: qty,
      ...(note.trim() ? { note: note.trim() } : {}),
    };
    setSubmitting(true);
    try {
      let lastError: unknown = null;
      for (const endpoint of TRANSFER_ENDPOINTS) {
        try {
          await apiFetch(endpoint, { method: "POST", body: JSON.stringify(body) });
          lastError = null;
          break;
        } catch (err) {
          if (err instanceof ApiError && err.status === 401) return onUnauthorized();
          lastError = err;
          // Only an unknown route justifies trying the next candidate;
          // a validation error means the endpoint exists — stop there.
          if (!(err instanceof ApiError && err.status === 404)) break;
        }
      }
      if (lastError) throw lastError;
      setSuccess(
        `Đã chia ${qty} sản phẩm từ ${from.name} sang ${to.name}. Tồn kho đã được làm mới.`,
      );
      setVariantId("");
      setQuantity("1");
      setNote("");
      onTransferred();
    } catch (err) {
      setError(
        err instanceof ApiError && err.status === 404
          ? "Backend chưa có API chia hàng (transfer) — phiếu chưa được ghi. Cần bổ sung endpoint transfer ở backend."
          : err instanceof Error
            ? err.message
            : "Chia hàng thất bại.",
      );
    } finally {
      setSubmitting(false);
    }
  };

  const staffSelect = (
    label: string,
    value: string,
    onChange: (v: string) => void,
  ) => (
    <label className={labelCls}>
      {label}
      <select
        value={value}
        onChange={(e) => onChange(e.target.value)}
        className={`${inputCls} mt-1.5`}
      >
        {staff.map((s) => (
          <option key={s.name} value={s.name}>
            {s.name}
            {s.warehouseId ? ` · kho #${s.warehouseId}` : ""}
          </option>
        ))}
      </select>
    </label>
  );

  return (
    <section className="max-w-3xl rounded-3xl border border-emerald-400/15 bg-[#0b1f13] p-6">
      <h2 className="flex items-center gap-2.5 text-2xl font-black tracking-tight text-white uppercase italic">
        <ArrowRightLeft className="size-6 text-orange-500" aria-hidden /> Chia hàng giữa nhân viên
      </h2>
      <p className="mt-2 text-sm text-emerald-100/65">
        Mỗi nhân viên giữ một kho riêng. Chuyển tồn từ kho của người này sang kho của người kia;
        hệ thống chỉ báo thành công khi backend ghi nhận phiếu.
      </p>

      <form onSubmit={submit} noValidate className="mt-6 space-y-5">
        <div className="grid gap-4 sm:grid-cols-2">
          {staffSelect("Từ kho của", from?.name ?? "", setFromName)}
          {staffSelect("Sang kho của", to?.name ?? "", setToName)}
        </div>

        <div className="grid gap-4 sm:grid-cols-[1fr_140px]">
          <label className={labelCls}>
            Sản phẩm (tồn của {from?.name ?? "—"}) *
            <select
              value={variantId}
              onChange={(e) => setVariantId(e.target.value)}
              className={`${inputCls} mt-1.5`}
            >
              <option value="">— Chọn sản phẩm —</option>
              {sourceRows
                .map((r) => ({ row: r, vid: variantIdOf(r) }))
                .filter((c): c is { row: Row; vid: number } => c.vid !== null)
                .map(({ row, vid }) => (
                  <option key={`${vid}-${String(row.id ?? "")}`} value={vid}>
                    #{vid} · {textOf(pick(row, ["product_name", "product", "name", "variant_name"]))}
                    {" · "}
                    {textOf(pick(row, ["sku", "variant_sku"]) ?? "")} · tồn {inventoryQty(row)}
                  </option>
                ))}
            </select>
            {sourceLoading ? (
              <span className="mt-1.5 block text-xs text-emerald-100/55">
                Đang tải tồn kho của {from?.name}…
              </span>
            ) : sourceRows.length === 0 ? (
              <span className="mt-1.5 block text-xs text-orange-300">
                Chưa thấy dòng tồn còn hàng nào thuộc kho của {from?.name}.
              </span>
            ) : null}
          </label>
          <label className={labelCls}>
            Số lượng *
            <input
              value={quantity}
              onChange={(e) => setQuantity(e.target.value)}
              inputMode="numeric"
              className={`${inputCls} mt-1.5`}
            />
          </label>
        </div>

        <label className={labelCls}>
          Ghi chú
          <input
            value={note}
            onChange={(e) => setNote(e.target.value)}
            placeholder="VD: chia hàng đợt mới về…"
            className={`${inputCls} mt-1.5`}
          />
        </label>

        {error && (
          <p role="alert" className="flex gap-2 rounded-xl border border-red-400/40 bg-red-400/10 px-3.5 py-3 text-sm text-red-200">
            <CircleAlert className="mt-0.5 size-4 shrink-0" aria-hidden /> {error}
          </p>
        )}
        {success && (
          <p className="rounded-xl border border-emerald-400/30 bg-emerald-400/10 px-3.5 py-3 text-sm text-emerald-100">
            {success}
          </p>
        )}

        <button
          type="submit"
          disabled={submitting}
          className="flex h-12 w-full items-center justify-center gap-2 rounded-full bg-orange-500 font-black tracking-wide text-black uppercase italic transition hover:bg-orange-400 disabled:opacity-50"
        >
          {submitting && <LoaderCircle className="size-5 animate-spin" aria-hidden />}
          {submitting ? "Đang ghi phiếu…" : "Chia hàng"}
        </button>
      </form>
    </section>
  );
}
