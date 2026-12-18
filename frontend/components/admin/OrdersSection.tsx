"use client";

/**
 * Orders: server-paginated list (status/batch/source/staff/date/search/sort
 * filtered by the API) + offline order creation + detail drawer with a
 * Jira-style status stepper.
 *   GET    /admin/orders/            list
 *   POST   /admin/orders/            create offline order (source_code STORE (offline / tại shop))
 *   GET    /admin/orders/<id>/       detail
 *   PATCH  /admin/orders/<id>/       edit fields/items, or status transition
 *   GET    /admin/orders/batches/    [{batch_code, orders_count}]
 * Flow: NEW Mới → CONFIRMED Đã xác nhận → PREPARING Chuẩn bị giao →
 * SHIPPING Đang giao → COMPLETED Hoàn thành (stock deducted then, from the
 * delivery staff's warehouse); CANCELLED Đã hủy. Transition buttons come
 * from the serializer's allowed_transitions when present.
 */

import { useCallback, useEffect, useMemo, useState } from "react";
import { Check, LoaderCircle, Plus, Printer, Trash2, X } from "lucide-react";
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
  orderStatusCode,
  orderTotal,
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
  textareaCls,
} from "./adminUi";
import { FilterBar, Pager, tableWrapCls, tdCls, thCls, useServerList } from "./listUi";
import VariantPicker from "./VariantPicker";
import { fetchCurrentBatch } from "@/lib/batch";

export const ORDER_FLOW = [
  { value: "NEW", label: "Mới" },
  { value: "CONFIRMED", label: "Đã xác nhận" },
  { value: "PREPARING", label: "Chuẩn bị giao" },
  { value: "SHIPPING", label: "Đang giao" },
  { value: "COMPLETED", label: "Hoàn thành" },
] as const;

export const ORDER_STATUS_OPTIONS = [
  ...ORDER_FLOW,
  { value: "CANCELLED", label: "Đã hủy" },
];

const STATUS_LABEL: Record<string, string> = {
  NEW: "Mới",
  CONFIRMED: "Đã xác nhận",
  PREPARING: "Chuẩn bị giao",
  SHIPPING: "Đang giao",
  DELIVERED: "Hoàn thành",
  COMPLETED: "Hoàn thành",
  CANCELLED: "Đã hủy",
  RETURNED: "Đã trả hàng",
};

const STATUS_PILL: Record<string, string> = {
  NEW: "bg-sky-400/15 text-sky-300",
  CONFIRMED: "bg-violet-400/15 text-violet-300",
  PREPARING: "bg-amber-400/15 text-amber-300",
  SHIPPING: "bg-orange-500/20 text-orange-300",
  DELIVERED: "bg-emerald-400/15 text-emerald-300",
  COMPLETED: "bg-emerald-400/15 text-emerald-300",
  CANCELLED: "bg-red-400/15 text-red-300",
  RETURNED: "bg-white/10 text-emerald-100/70",
};

/** Legacy DELIVERED counts as COMPLETED in the new flow. */
function flowCode(row: Row): string {
  const code = orderStatusCode(row);
  return code === "DELIVERED" ? "COMPLETED" : code;
}

const FALLBACK_TRANSITIONS: Record<string, string[]> = {
  NEW: ["CONFIRMED", "CANCELLED"],
  CONFIRMED: ["PREPARING", "NEW", "CANCELLED"],
  PREPARING: ["SHIPPING", "CONFIRMED", "CANCELLED"],
  SHIPPING: ["COMPLETED", "PREPARING", "CANCELLED"],
  COMPLETED: ["SHIPPING"],
  CANCELLED: ["NEW"],
};

function allowedTransitions(row: Row): string[] {
  const raw = pick(row, ["allowed_transitions", "transitions"]);
  if (Array.isArray(raw) && raw.length > 0) {
    const codes = raw
      .map((t) => {
        if (typeof t === "string") return t.toUpperCase();
        if (t && typeof t === "object") {
          const o = t as Row;
          return String(pick(o, ["code", "status_code", "status", "to", "value"]) ?? "")
            .toUpperCase();
        }
        return "";
      })
      .map((c) => (c === "DELIVERED" ? "COMPLETED" : c))
      .filter((c) => c && c !== flowCode(row));
    if (codes.length > 0) return Array.from(new Set(codes));
  }
  return FALLBACK_TRANSITIONS[flowCode(row)] ?? [];
}

function transitionLabel(from: string, to: string): string {
  if (to === "CANCELLED") return "Hủy đơn";
  if (from === "CANCELLED" && to === "NEW") return "Mở lại đơn";
  const fromIdx = ORDER_FLOW.findIndex((s) => s.value === from);
  const toIdx = ORDER_FLOW.findIndex((s) => s.value === to);
  if (toIdx >= 0 && fromIdx >= 0 && toIdx < fromIdx) {
    return `Quay lại: ${STATUS_LABEL[to] ?? to}`;
  }
  return STATUS_LABEL[to] ?? to;
}

function sourceLabel(row: Row): string {
  const code = String(pick(row, ["source_code", "source", "channel"]) ?? "").toUpperCase();
  if (!code) return "—";
  if (code === "STORE" || code === "OFFLINE") return "Tại shop";
  if (["ONLINE", "WEBSITE", "WEB"].includes(code)) return "Website";
  return code;
}

function staffName(row: Row, keys: string[]): string {
  const v = pick(row, keys);
  if (!v) return "";
  if (typeof v === "object") {
    const o = v as Row;
    return String(pick(o, ["full_name", "name", "username"]) ?? "");
  }
  return /^\d+$/.test(String(v)) ? "" : String(v);
}

const saleStaffName = (o: Row) =>
  staffName(o, ["sale_staff_name", "sales_staff_name", "sold_by_name", "sale_staff", "sales_staff", "sold_by"]);
const deliveryName = (o: Row) =>
  staffName(o, ["delivery_staff_name", "shipper_name", "delivery_staff", "shipper", "assigned_to_name", "assigned_to"]);
const cashName = (o: Row) =>
  staffName(o, ["cash_holder_name", "money_holder_name", "cash_holder", "money_holder"]);

type ItemDraft = {
  key: string;
  variantId: string;
  label: string;
  quantity: string;
  unitPrice: string;
};

type OrderDraft = {
  customerId: string;
  customerName: string;
  customerPhone: string;
  contactPlatform: string;
  contactHandle: string;
  customerInfo: string;
  address: string;
  batchCode: string;
  saleStaff: string;
  deliveryStaff: string;
  cashHolder: string;
  shippingFee: string;
  discount: string;
  note: string;
  items: ItemDraft[];
};

let itemKeySeq = 0;
const newItem = (): ItemDraft => ({
  key: `item-${++itemKeySeq}`,
  variantId: "",
  label: "",
  quantity: "1",
  unitPrice: "",
});

function itemsFromOrder(o: Row): ItemDraft[] {
  const items = Array.isArray(o.items) ? (o.items as Row[]) : [];
  return items.map((i) => {
    const variantId = idOf(
      pick(i, ["product_variant_id", "variant_id", "product_variant", "variant"]),
    );
    const name = textOf(
      pick(i, ["product_name_snapshot", "product_name", "name", "sku_snapshot", "sku"]),
    );
    const volume = pick(i, ["volume_ml"]);
    return {
      key: `item-${++itemKeySeq}`,
      variantId: variantId ? String(variantId) : "",
      label: `${name}${volume ? ` ${textOf(volume)}ml` : ""}`,
      quantity: String(toNumber(i.quantity ?? 1) || 1),
      unitPrice: String(
        Math.round(toNumber(pick(i, ["unit_price", "price", "sale_price"]) ?? 0)),
      ),
    };
  });
}

function draftFromOrder(o: Row): OrderDraft {
  const amount = (keys: string[]) => {
    const v = pick(o, keys);
    return v === undefined ? "" : String(Math.round(toNumber(v)));
  };
  return {
    customerId: String(pick(o, ["customer_id", "customer"]) ?? ""),
    customerName: String(pick(o, ["customer_name", "name"]) ?? ""),
    customerPhone: String(pick(o, ["customer_phone", "phone"]) ?? ""),
    contactPlatform: String(pick(o, ["contact_platform"]) ?? ""),
    contactHandle: String(pick(o, ["contact_handle"]) ?? ""),
    customerInfo: "",
    address: String(pick(o, ["shipping_address", "address", "customer_address"]) ?? ""),
    batchCode: String(pick(o, ["batch_code", "batch"]) ?? ""),
    saleStaff: saleStaffName(o),
    deliveryStaff: deliveryName(o),
    cashHolder: cashName(o),
    shippingFee: amount(["shipping_fee", "ship_fee", "delivery_fee"]),
    discount: amount(["discount_amount", "discount"]),
    note: String(pick(o, ["internal_note", "note"]) ?? ""),
    items: itemsFromOrder(o),
  };
}

const emptyDraft = (): OrderDraft => ({
  customerId: "",
  customerName: "",
  customerPhone: "",
  contactPlatform: "",
  contactHandle: "",
  customerInfo: "",
  address: "",
  batchCode: "",
  saleStaff: "",
  deliveryStaff: "",
  cashHolder: "",
  shippingFee: "",
  discount: "",
  note: "",
  items: [newItem()],
});

function itemsSummary(o: Row): string {
  const items = Array.isArray(o.items) ? (o.items as Row[]) : [];
  if (items.length === 0) return "—";
  return items
    .map(
      (i) =>
        `${textOf(pick(i, ["product_name_snapshot", "product_name", "name", "sku_snapshot", "sku"]))} × ${textOf(i.quantity ?? 1)}`,
    )
    .join(" · ");
}

function Stepper({ row }: { row: Row }) {
  const code = flowCode(row);
  if (code === "CANCELLED") {
    return (
      <p className="rounded-2xl border border-red-400/40 bg-red-400/10 px-4 py-3 text-sm font-bold text-red-200">
        Đơn đã hủy — bấm “Mở lại đơn” nếu muốn xử lý tiếp.
      </p>
    );
  }
  const currentIdx = ORDER_FLOW.findIndex((s) => s.value === code);
  return (
    <ol className="flex items-start" aria-label="Tiến trình đơn hàng">
      {ORDER_FLOW.map((step, idx) => {
        const done = currentIdx >= 0 && idx < currentIdx;
        const current = idx === currentIdx;
        return (
          <li key={step.value} className="relative flex flex-1 flex-col items-center">
            {idx > 0 && (
              <span
                aria-hidden
                className={`absolute top-4 right-1/2 left-[-50%] h-0.5 ${
                  done || current ? "bg-orange-500" : "bg-emerald-100/15"
                }`}
              />
            )}
            <span
              aria-current={current ? "step" : undefined}
              className={`relative z-10 flex size-8 items-center justify-center rounded-full border-2 text-xs font-black ${
                done
                  ? "border-orange-500 bg-orange-500 text-emerald-950"
                  : current
                    ? "border-orange-500 bg-[#0b1f13] text-orange-300 ring-4 ring-orange-500/20"
                    : "border-emerald-100/25 bg-[#0b1f13] text-emerald-100/45"
              }`}
            >
              {done ? <Check className="size-4" aria-hidden /> : idx + 1}
            </span>
            <span
              className={`mt-2 px-1 text-center text-[11px] leading-tight font-semibold sm:text-xs ${
                current
                  ? "text-orange-300"
                  : done
                    ? "text-emerald-50"
                    : "text-emerald-100/45"
              }`}
            >
              {step.label}
            </span>
          </li>
        );
      })}
    </ol>
  );
}

function StaffSelect({
  label,
  value,
  staff,
  onChange,
}: {
  label: string;
  value: string;
  staff: StaffMember[];
  onChange: (v: string) => void;
}) {
  const known = staff.some((s) => s.name === value);
  return (
    <label className={labelCls}>
      {label}
      <select
        value={value}
        onChange={(e) => onChange(e.target.value)}
        className={`${inputCls} mt-1.5`}
      >
        <option value="">— Chưa chọn —</option>
        {!known && value && <option value={value}>{value}</option>}
        {staff.map((s) => (
          <option key={s.name} value={s.name}>
            {s.name}
          </option>
        ))}
      </select>
    </label>
  );
}


function CustomerPicker({ draft, set, onUnauthorized }: {
  draft: OrderDraft;
  set: (partial: Partial<OrderDraft>) => void;
  onUnauthorized: () => void;
}) {
  const [q, setQ] = useState("");
  const [results, setResults] = useState<Row[]>([]);
  useEffect(() => {
    if (q.trim().length < 2) return;
    const t = window.setTimeout(() => {
      apiFetch<unknown>(`/admin/customers/?search=${encodeURIComponent(q.trim())}&page_size=8`)
        .then((data) => setResults(parsePaginated<Row>(data).rows))
        .catch((err: unknown) => { if (is401(err)) onUnauthorized(); });
    }, 350);
    return () => window.clearTimeout(t);
  }, [q, onUnauthorized]);
  return (
    <div className="mb-4">
      <label className={labelCls}>
        Chọn khách cũ (tìm theo tên / SĐT / Facebook / TikTok / Zalo)
        <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Gõ để tìm khách, trống là khách mới/vãng lai" className={`${inputCls} mt-1.5`} />
      </label>
      {draft.customerInfo && <p className="mt-2 text-sm text-orange-300">{draft.customerInfo}</p>}
      {results.length > 0 && (
        <div className="mt-2 divide-y divide-emerald-100/10 rounded-2xl border border-emerald-100/15">
          {results.map((c) => (
            <button key={String(c.id)} type="button" className="flex w-full items-center justify-between gap-3 px-4 py-2.5 text-left text-sm hover:bg-white/5"
              onClick={() => {
                const contacts = Array.isArray(c.contacts) ? (c.contacts as Row[]) : [];
                set({
                  customerId: String(c.id ?? ""),
                  customerName: String(c.full_name ?? ""),
                  customerPhone: String(c.phone ?? ""),
                  address: String(c.latest_address ?? draft.address),
                  contactPlatform: String(contacts[0]?.platform ?? ""),
                  contactHandle: String(contacts[0]?.handle ?? contacts[0]?.contact_value ?? ""),
                  customerInfo: `${textOf(c.tier_label ?? c.tier)} · ${toNumber(c.loyalty_points)} điểm · ${toNumber(c.completed_orders)} đơn hoàn thành`,
                });
                setResults([]); setQ("");
              }}>
              <span>{textOf(c.full_name)} · {textOf(c.phone)}</span>
              <span className="tabular-nums text-emerald-100/60">{textOf(c.tier_label ?? c.tier)} · {toNumber(c.loyalty_points)} điểm</span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

function OrderForm({
  draft,
  setDraft,
  staff,
  batches,
  onUnauthorized,
}: {
  draft: OrderDraft;
  setDraft: (d: OrderDraft) => void;
  staff: StaffMember[];
  batches: string[];
  onUnauthorized: () => void;
}) {
  const set = (partial: Partial<OrderDraft>) => setDraft({ ...draft, ...partial });
  const setItem = (key: string, partial: Partial<ItemDraft>) =>
    set({
      items: draft.items.map((i) => (i.key === key ? { ...i, ...partial } : i)),
    });

  const subtotal = draft.items.reduce(
    (sum, i) =>
      sum + (parseAmount(i.quantity) ?? 0) * (parseAmount(i.unitPrice) ?? 0),
    0,
  );
  const productTotal = subtotal - (parseAmount(draft.discount) ?? 0);
  const total = productTotal + (parseAmount(draft.shippingFee) ?? 0);

  return (
    <div>
      <CustomerPicker draft={draft} set={set} onUnauthorized={onUnauthorized} />
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
        <label className={labelCls}>
          Tên khách (trống = khách vãng lai)
          <input
            value={draft.customerName}
            onChange={(e) => set({ customerName: e.target.value })}
            placeholder="Tên khách hàng"
            className={`${inputCls} mt-1.5`}
          />
        </label>
        <label className={labelCls}>
          Số điện thoại (không bắt buộc)
          <input
            value={draft.customerPhone}
            onChange={(e) => set({ customerPhone: e.target.value })}
            placeholder="09xx xxx xxx"
            inputMode="tel"
            className={`${inputCls} mt-1.5`}
          />
        </label>
        <label className={labelCls}>
          Kênh liên hệ (nếu không có SĐT)
          <select value={draft.contactPlatform} onChange={(e) => set({ contactPlatform: e.target.value })} className={`${inputCls} mt-1.5`}>
            <option value="">Không có / khách vãng lai</option>
            <option value="Facebook">Facebook</option>
            <option value="TikTok">TikTok</option>
            <option value="Zalo">Zalo</option>
          </select>
        </label>
        <label className={labelCls}>
          Tên tài khoản trên kênh
          <input value={draft.contactHandle} onChange={(e) => set({ contactHandle: e.target.value })} placeholder="VD: Nguyễn Văn A" className={`${inputCls} mt-1.5`} />
        </label>
        <label className={labelCls}>
          Đợt (batch)
          <input
            value={draft.batchCode}
            onChange={(e) => set({ batchCode: e.target.value })}
            placeholder="Đợt hiện tại (sửa được)"
            list="order-batch-options"
            className={`${inputCls} mt-1.5`}
          />
          <datalist id="order-batch-options">
            {batches.map((b) => (
              <option key={b} value={b} />
            ))}
          </datalist>
        </label>
        <label className={`${labelCls} sm:col-span-2 lg:col-span-3`}>
          Địa chỉ giao
          <input
            value={draft.address}
            onChange={(e) => set({ address: e.target.value })}
            placeholder="Địa chỉ giao hàng"
            className={`${inputCls} mt-1.5`}
          />
        </label>
        <StaffSelect
          label="Người bán / chốt đơn"
          value={draft.saleStaff}
          staff={staff}
          onChange={(v) => set({ saleStaff: v })}
        />
        <StaffSelect
          label="Người giao (trừ kho người này khi hoàn thành)"
          value={draft.deliveryStaff}
          staff={staff}
          onChange={(v) => set({ deliveryStaff: v })}
        />
        <StaffSelect
          label="Người giữ tiền"
          value={draft.cashHolder}
          staff={staff}
          onChange={(v) => set({ cashHolder: v })}
        />
      </div>

      <p className="mt-5 text-sm font-medium text-emerald-100/80">
        Sản phẩm (gồm cả Combo / Gift Box) *
      </p>
      <div className="mt-2 space-y-3">
        {draft.items.map((item) => (
          <div
            key={item.key}
            className="grid gap-3 sm:grid-cols-[1fr_110px_160px_auto] sm:items-end"
          >
            <div className={labelCls}>
              Sản phẩm / biến thể
              <div className="mt-1.5">
                <VariantPicker
                  value={item.variantId}
                  label={item.label}
                  includeBundles
                  placeholder="Tìm sản phẩm, combo, gift box, SKU…"
                  onUnauthorized={onUnauthorized}
                  onChange={(variantId, label, price) =>
                    setItem(item.key, {
                      variantId,
                      label,
                      ...(variantId && price !== undefined && price > 0
                        ? { unitPrice: String(Math.round(price)) }
                        : {}),
                    })
                  }
                />
              </div>
            </div>
            <label className={labelCls}>
              Số lượng
              <input
                value={item.quantity}
                onChange={(e) => setItem(item.key, { quantity: e.target.value })}
                inputMode="numeric"
                className={`${inputCls} mt-1.5`}
              />
            </label>
            <label className={labelCls}>
              Đơn giá (VNĐ)
              <input
                value={item.unitPrice}
                onChange={(e) => setItem(item.key, { unitPrice: e.target.value })}
                inputMode="numeric"
                placeholder="0"
                className={`${inputCls} mt-1.5`}
              />
            </label>
            <button
              type="button"
              aria-label="Xóa dòng sản phẩm"
              disabled={draft.items.length <= 1}
              onClick={() =>
                set({ items: draft.items.filter((i) => i.key !== item.key) })
              }
              className="flex h-11 items-center justify-center gap-1.5 rounded-full border border-emerald-100/20 px-4 text-sm font-semibold text-emerald-50 transition hover:bg-white/5 hover:text-red-300 disabled:opacity-40"
            >
              <Trash2 className="size-4" aria-hidden /> Xóa
            </button>
          </div>
        ))}
      </div>
      <button
        type="button"
        onClick={() => set({ items: [...draft.items, newItem()] })}
        className={`${smallBtnCls} mt-3`}
      >
        <Plus className="size-4" aria-hidden /> Thêm sản phẩm
      </button>

      <div className="mt-5 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <label className={labelCls}>
          Phí ship (VNĐ)
          <input
            value={draft.shippingFee}
            onChange={(e) => set({ shippingFee: e.target.value })}
            inputMode="numeric"
            placeholder="0"
            className={`${inputCls} mt-1.5`}
          />
        </label>
        <label className={labelCls}>
          Giảm giá (VNĐ)
          <input
            value={draft.discount}
            onChange={(e) => set({ discount: e.target.value })}
            inputMode="numeric"
            placeholder="0"
            className={`${inputCls} mt-1.5`}
          />
        </label>
        <div className={labelCls}>
          Tổng tiền hàng
          <p className="mt-1.5 flex h-11 items-center rounded-xl border border-emerald-400/25 bg-black/25 px-3.5 text-base font-black text-emerald-50">
            {formatVND(productTotal)}
          </p>
          <span className="mt-1 block text-xs font-normal text-emerald-100/50">
            Đã trừ giảm giá, chưa gồm ship
          </span>
        </div>
        <div className={labelCls}>
          Tổng đơn (gồm ship)
          <p className="mt-1.5 flex h-11 items-center rounded-xl border border-orange-500/40 bg-orange-500/10 px-3.5 text-base font-black text-orange-200">
            {formatVND(total)}
          </p>
          <span className="mt-1 block text-xs font-normal text-emerald-100/50">
            Tiền hàng + phí ship khách trả
          </span>
        </div>
      </div>

      <label className={`${labelCls} mt-4`}>
        Ghi chú nội bộ
        <textarea
          value={draft.note}
          onChange={(e) => set({ note: e.target.value })}
          rows={2}
          placeholder="Ghi chú cho nhân viên…"
          className={`${textareaCls} mt-1.5`}
        />
      </label>
    </div>
  );
}

export default function OrdersSection({
  staff,
  currentStaffName = "",
  onUnauthorized,
  refreshNonce,
  querySeed,
}: {
  staff: StaffMember[];
  currentStaffName?: string;
  onUnauthorized: () => void;
  refreshNonce: number;
  querySeed: { value: string; nonce: number };
}) {
  const list = useServerList("/admin/orders/", {
    onUnauthorized,
    refreshNonce,
    querySeed,
  });
  const [batches, setBatches] = useState<{ code: string; count: number }[]>([]);
  const [currentBatch, setCurrentBatch] = useState("");
  const [msg, setMsg] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const [creating, setCreating] = useState(false);
  const [createDraft, setCreateDraft] = useState<OrderDraft>(emptyDraft);
  const [saving, setSaving] = useState(false);

  const [detail, setDetail] = useState<Row | null>(null);
  const [detailDraft, setDetailDraft] = useState<OrderDraft | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [transitioning, setTransitioning] = useState<string | null>(null);

  const fetchBatches = useCallback(async () => {
    const data = await apiFetch<unknown>("/admin/orders/batches/?page_size=100");
    return asList<Row>(unwrapEnvelope(data))
      .map((r) => ({
        code: String(pick(r, ["batch_code", "batch", "code"]) ?? ""),
        count: toNumber(r.orders_count ?? 0),
      }))
      .filter((b) => b.code);
  }, []);

  const loadBatches = useCallback(async () => {
    try {
      setBatches(await fetchBatches());
    } catch (err) {
      if (is401(err)) onUnauthorized();
      // Batch filter/options are optional; the list still works.
    }
  }, [fetchBatches, onUnauthorized]);

  useEffect(() => {
    let cancelled = false;
    fetchCurrentBatch()
      .then((code) => {
        if (cancelled || !code) return;
        setCurrentBatch(code);
        setCreateDraft((d) => (d.batchCode ? d : { ...d, batchCode: code }));
      })
      .catch(() => undefined);
    fetchBatches()
      .then((options) => {
        if (!cancelled) setBatches(options);
      })
      .catch((err: unknown) => {
        if (!cancelled && is401(err)) onUnauthorized();
      });
    return () => {
      cancelled = true;
    };
  }, [fetchBatches, onUnauthorized, refreshNonce]);

  const batchCodes = useMemo(() => batches.map((b) => b.code), [batches]);
  const staffByName = useCallback(
    (name: string) => staff.find((s) => s.name === name),
    [staff],
  );

  const orderBody = useCallback(
    (draft: OrderDraft): Row => {
      const sale = staffByName(draft.saleStaff);
      const delivery = staffByName(draft.deliveryStaff);
      const cash = staffByName(draft.cashHolder);
      return {
        ...(draft.customerId ? { customer_id: Number(draft.customerId) } : {}),
        customer_name: draft.customerName.trim() || "Khách vãng lai",
        customer_phone: draft.customerPhone.trim(),
        contact_platform: draft.contactPlatform,
        contact_handle: draft.contactHandle.trim(),
        shipping_address: draft.address.trim(),
        batch_code: draft.batchCode.trim(),
        ...(draft.saleStaff
          ? {
              sale_staff_name: draft.saleStaff,
              ...(sale?.id
                ? { sale_staff_id: sale.id, sales_staff_id: sale.id, sold_by_id: sale.id }
                : {}),
            }
          : {}),
        ...(draft.deliveryStaff
          ? {
              delivery_staff_name: draft.deliveryStaff,
              ...(delivery?.id ? { delivery_staff_id: delivery.id } : {}),
            }
          : {}),
        ...(draft.cashHolder
          ? {
              cash_holder_name: draft.cashHolder,
              ...(cash?.id ? { cash_holder_id: cash.id } : {}),
            }
          : {}),
        shipping_fee: parseAmount(draft.shippingFee) ?? 0,
        discount_amount: parseAmount(draft.discount) ?? 0,
        discount: parseAmount(draft.discount) ?? 0,
        internal_note: draft.note,
        items: draft.items
          .filter((i) => i.variantId)
          .map((i) => ({
            product_variant_id: Number(i.variantId),
            variant_id: Number(i.variantId),
            quantity: Math.max(1, parseAmount(i.quantity) ?? 1),
            unit_price: parseAmount(i.unitPrice) ?? 0,
          })),
      };
    },
    [staffByName],
  );

  const validate = (draft: OrderDraft, requirePhone = false): string | null => {
    void requirePhone; // guest / social-contact customers need no phone
    if (!draft.items.some((i) => i.variantId)) {
      return "Vui lòng chọn ít nhất một sản phẩm (hoặc combo/gift box).";
    }
    return null;
  };

  const createOrder = async () => {
    const problem = validate(createDraft);
    if (problem) return setError(problem);
    setSaving(true);
    setMsg(null);
    setError(null);
    try {
      const created = unwrapEnvelope<Row>(
        await apiFetch<unknown>("/admin/orders/", {
          method: "POST",
          body: JSON.stringify({ source_code: "STORE", ...orderBody(createDraft) }),
        }),
      );
      setCreating(false);
      setCreateDraft({ ...emptyDraft(), batchCode: currentBatch });
      setMsg(
        `Đã tạo đơn offline ${textOf(
          created && typeof created === "object"
            ? (created.order_no ?? created.id)
            : "",
        )}.`,
      );
      list.reload();
      void loadBatches();
    } catch (err) {
      if (is401(err)) return onUnauthorized();
      setError(errorText(err, "Tạo đơn offline thất bại."));
    } finally {
      setSaving(false);
    }
  };

  const openDetail = async (order: Row) => {
    setDetail(order);
    setDetailDraft(draftFromOrder(order));
    setDetailLoading(true);
    setMsg(null);
    setError(null);
    try {
      const fresh = unwrapEnvelope<Row>(
        await apiFetch<unknown>(`/admin/orders/${order.id}/`),
      );
      if (fresh && typeof fresh === "object" && Object.keys(fresh).length > 0) {
        const merged = { ...order, ...fresh };
        setDetail(merged);
        setDetailDraft(draftFromOrder(merged));
      }
    } catch (err) {
      if (is401(err)) return onUnauthorized();
      // Keep editing from the list row if detail fetch fails.
      setError(`Chưa tải được chi tiết mới nhất: ${errorText(err, "lỗi máy chủ")}`);
    } finally {
      setDetailLoading(false);
    }
  };

  const saveDetail = async () => {
    if (!detail || !detailDraft) return;
    const problem = validate(detailDraft);
    if (problem) return setError(problem);
    setSaving(true);
    setMsg(null);
    setError(null);
    try {
      const updated = unwrapEnvelope<Row>(
        await apiFetch<unknown>(`/admin/orders/${detail.id}/`, {
          method: "PATCH",
          body: JSON.stringify(orderBody(detailDraft)),
        }),
      );
      const merged =
        updated && typeof updated === "object" && Object.keys(updated).length > 0
          ? { ...detail, ...updated }
          : detail;
      setDetail(merged);
      setDetailDraft(draftFromOrder(merged));
      setMsg(`Đã lưu đơn ${textOf(merged.order_no ?? merged.id)}.`);
      list.reload();
      void loadBatches();
    } catch (err) {
      if (is401(err)) return onUnauthorized();
      setError(errorText(err, "Lưu đơn thất bại."));
    } finally {
      setSaving(false);
    }
  };

  const transition = async (to: string) => {
    if (!detail) return;
    const orderNo = textOf(detail.order_no ?? detail.id);
    if (to === "COMPLETED") {
      const who = deliveryName(detail) || detailDraft?.deliveryStaff || "";
      const ok = window.confirm(
        `Hoàn thành đơn ${orderNo}?\n\nTồn kho sẽ bị trừ ngay từ kho của người giao${
          who ? ` (${who})` : ""
        } — combo/gift box trừ theo từng sản phẩm thành phần. Hãy chắc chắn đã giao và nhận tiền.`,
      );
      if (!ok) return;
    } else if (to === "CANCELLED") {
      if (!window.confirm(`Hủy đơn ${orderNo}? Đơn đã trừ kho (nếu có) sẽ được hoàn tồn.`)) {
        return;
      }
    } else if (flowCode(detail) === "CANCELLED" && to === "NEW") {
      if (!window.confirm(`Mở lại đơn ${orderNo} về trạng thái Mới?`)) return;
    }
    setTransitioning(to);
    setMsg(null);
    setError(null);
    try {
      const updated = unwrapEnvelope<Row>(
        await apiFetch<unknown>(`/admin/orders/${detail.id}/`, {
          method: "PATCH",
          body: JSON.stringify({ status_code: to, status: to }),
        }),
      );
      const merged =
        updated && typeof updated === "object" && Object.keys(updated).length > 0
          ? { ...detail, ...updated }
          : { ...detail, status_code: to, allowed_transitions: undefined };
      setDetail(merged);
      setDetailDraft(draftFromOrder(merged));
      setMsg(
        `Đơn ${orderNo}: ${STATUS_LABEL[flowCode(detail)] ?? flowCode(detail)} → ${
          STATUS_LABEL[to] ?? to
        }.`,
      );
      list.reload();
    } catch (err) {
      if (is401(err)) return onUnauthorized();
      setError(
        `Không chuyển được trạng thái sang ${STATUS_LABEL[to] ?? to}: ${errorText(err, "lỗi máy chủ")}`,
      );
    } finally {
      setTransitioning(null);
    }
  };


  const printInvoice = async () => {
    if (!detail) return;
    const win = window.open("", "_blank", "width=820,height=1000");
    if (!win) return setError("Trình duyệt chặn cửa sổ in hóa đơn.");
    win.document.write("<p>Đang tải hóa đơn…</p>");
    try {
      const inv = unwrapEnvelope<Row>(
        await apiFetch<unknown>(`/admin/orders/${detail.id}/invoice/`),
      );
      const esc = (v: unknown) =>
        textOf(v).replace(/&/g, "&amp;").replace(/</g, "&lt;");
      const shop = (inv.shop ?? {}) as Row;
      const customer = (inv.customer ?? {}) as Row;
      const items = Array.isArray(inv.items) ? (inv.items as Row[]) : [];
      const rows = items
        .map(
          (i, idx) =>
            `<tr><td>${idx + 1}</td><td>${esc(i.product_name)}</td>` +
            `<td class="r">${esc(i.quantity)}</td>` +
            `<td class="r">${formatVND(i.unit_price ?? 0)}</td>` +
            `<td class="r">${formatVND(i.subtotal ?? 0)}</td></tr>`,
        )
        .join("");
      win.document.open();
      win.document.write(`<!doctype html><html lang="vi"><head>
        <meta charset="utf-8"><title>Hóa đơn ${esc(inv.order_no)}</title>
        <style>body{font-family:Arial,sans-serif;color:#111;margin:32px}
        h1{margin:0;font-size:26px}.muted{color:#555}table{width:100%;
        border-collapse:collapse;margin-top:18px}th,td{border:1px solid #ccc;
        padding:8px;text-align:left}.r{text-align:right}
        .totals{margin-left:auto;width:320px}.totals td{border:none}
        .grand{font-size:18px;font-weight:800}@media print{button{display:none}}
        </style></head><body>
        <h1>${esc(shop.name)}</h1>
        <p class="muted">${esc(shop.slogan)}<br>
        ${(Array.isArray(shop.stores) ? shop.stores : []).map(esc).join("<br>")}<br>
        ĐT: ${(Array.isArray(shop.phones) ? shop.phones : []).map(esc).join(" · ")}</p>
        <h2>HÓA ĐƠN BÁN HÀNG ${esc(inv.order_no)}</h2>
        <p>Ngày: ${esc(formatDate(inv.order_date))}${inv.batch_code ? ` · Đợt ${esc(inv.batch_code)}` : ""}<br>
        Khách hàng: <b>${esc(customer.name)}</b> · ${esc(customer.phone)}<br>
        Địa chỉ: ${esc(customer.address)}</p>
        <table><thead><tr><th>#</th><th>Sản phẩm</th><th class="r">SL</th>
        <th class="r">Đơn giá</th><th class="r">Thành tiền</th></tr></thead>
        <tbody>${rows}</tbody></table>
        <table class="totals">
        <tr><td>Tổng tiền hàng</td><td class="r">${formatVND(inv.product_total ?? 0)}</td></tr>
        <tr><td>Phí ship</td><td class="r">${formatVND(inv.shipping_fee ?? 0)}</td></tr>
        <tr class="grand"><td>Tổng đơn</td><td class="r">${formatVND(inv.order_total ?? 0)}</td></tr>
        </table>
        <p class="muted">Cảm ơn quý khách. Sản phẩm dành cho người từ 18 tuổi.
        Đã uống rượu bia — không lái xe.</p>
        <button onclick="window.print()">In / Lưu PDF</button>
        <script>window.onload=()=>setTimeout(()=>window.print(),300)</script>
        </body></html>`);
      win.document.close();
    } catch (err) {
      win.close();
      if (is401(err)) return onUnauthorized();
      setError(errorText(err, "Xuất hóa đơn thất bại."));
    }
  };

  const patchExtra = (partial: Record<string, string>) =>
    list.patch({ extra: { ...list.filters.extra, ...partial } });

  return (
    <section>
      <div className="flex flex-wrap items-start gap-3">
        <div className="min-w-56 flex-1">
          <h2 className="text-2xl font-black tracking-tight text-white uppercase italic">
            Đơn hàng
          </h2>
          <p className="mt-1 text-sm text-emerald-100/60">
            Mới → Đã xác nhận → Chuẩn bị giao → Đang giao → Hoàn thành (trừ tồn kho
            người giao). Lọc/phân trang trên máy chủ.
          </p>
        </div>
        <button
          type="button"
          onClick={() => {
            setCreateDraft((d) => ({
              ...d,
              batchCode: d.batchCode || currentBatch,
              // Default to the logged-in staff (editable: noting for
              // someone else is common).
              saleStaff: d.saleStaff || currentStaffName,
              deliveryStaff: d.deliveryStaff || currentStaffName,
              cashHolder: d.cashHolder || currentStaffName,
            }));
            setCreating(true);
            setMsg(null);
            setError(null);
          }}
          className={primaryBtnCls}
        >
          <Plus className="size-4" aria-hidden /> Tạo đơn offline
        </button>
      </div>

      <div className="mt-5">
        <FilterBar
          list={list}
          searchPlaceholder="Mã đơn, tên khách, SĐT, sản phẩm…"
          statusOptions={ORDER_STATUS_OPTIONS}
          staff={staff}
          sortOptions={[
            { value: "", label: "Mới nhất trước" },
            { value: "order_date", label: "Ngày đặt cũ → mới" },
            { value: "-order_total", label: "Tổng tiền cao → thấp" },
            { value: "order_total", label: "Tổng tiền thấp → cao" },
            { value: "customer_name", label: "Tên khách A–Z" },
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
              {batches.map((b) => (
                <option key={b.code} value={b.code}>
                  {b.code} ({b.count.toLocaleString("vi-VN")} đơn)
                </option>
              ))}
            </select>
          </label>
          <label className={labelCls}>
            Nguồn đơn
            <select
              value={list.filters.extra.source_code ?? ""}
              onChange={(e) =>
                patchExtra({ source_code: e.target.value, source: e.target.value })
              }
              className={`${inputCls} mt-1.5`}
            >
              <option value="">Tất cả nguồn</option>
              <option value="STORE">Tại shop</option>
              <option value="ONLINE">Website</option>
            </select>
          </label>
        </FilterBar>
      </div>

      <div className="mt-4 space-y-3">
        {error && !detail && !creating && <Notice kind="error">{error}</Notice>}
        {msg && <Notice kind="success">{msg}</Notice>}
        {list.error && <Notice kind="error">{list.error}</Notice>}
      </div>

      <div className="mt-5">
        {list.loading && list.rows.length === 0 ? (
          <LoadingRow label="Đang tải đơn hàng…" />
        ) : list.rows.length === 0 ? (
          <EmptyRow label="Không có đơn hàng nào khớp bộ lọc." />
        ) : (
          <div className={tableWrapCls}>
            <table className="w-full min-w-[1240px] text-left text-sm">
              <thead>
                <tr className="border-b border-emerald-400/15 text-xs tracking-widest text-orange-400 uppercase">
                  <th className={thCls}>Đơn / Ngày</th>
                  <th className={thCls}>Khách hàng</th>
                  <th className={thCls}>Sản phẩm</th>
                  <th className={thCls}>Đợt</th>
                  <th className={thCls}>Nguồn</th>
                  <th className={`${thCls} text-right tabular-nums`}>Tổng tiền hàng</th>
                  <th className={`${thCls} text-right tabular-nums`}>Phí ship</th>
                  <th className={`${thCls} text-right tabular-nums`}>Tổng đơn</th>
                  <th className={`${thCls} text-center`}>Trạng thái</th>
                  <th className={`${thCls} text-right tabular-nums`}>Thao tác</th>
                </tr>
              </thead>
              <tbody>
                {list.rows.map((o) => {
                  const code = flowCode(o);
                  return (
                    <tr
                      key={String(o.id)}
                      className="border-b border-white/5 last:border-0 hover:bg-white/[0.02]"
                    >
                      <td className={tdCls}>
                        <p className="font-semibold whitespace-nowrap text-emerald-50">
                          {textOf(o.order_no ?? `#${textOf(o.id)}`)}
                        </p>
                        <p className="mt-0.5 text-xs whitespace-nowrap text-emerald-100/55">
                          {formatDate(pick(o, ["order_date", "created_at"]))}
                        </p>
                      </td>
                      <td className={tdCls}>
                        <p className="font-medium text-emerald-50">
                          {textOf(o.customer_name)}
                        </p>
                        <p className="mt-0.5 text-xs text-emerald-100/55">
                          {textOf(o.customer_phone)}
                        </p>
                      </td>
                      <td className={`${tdCls} max-w-72 text-emerald-100/75`}>
                        <span className="line-clamp-2">{itemsSummary(o)}</span>
                      </td>
                      <td className={`${tdCls} whitespace-nowrap text-emerald-100/75`}>
                        {textOf(pick(o, ["batch_code", "batch"]))}
                      </td>
                      <td className={`${tdCls} whitespace-nowrap text-emerald-100/75`}>
                        {sourceLabel(o)}
                      </td>
                      <td className={`${tdCls} text-right tabular-nums whitespace-nowrap text-emerald-50`}>
                        {formatVND(pick(o, ["product_total"]) ?? 0)}
                      </td>
                      <td className={`${tdCls} text-right tabular-nums whitespace-nowrap text-emerald-100/75`}>
                        {formatVND(pick(o, ["shipping_fee"]) ?? 0)}
                      </td>
                      <td
                        className={`${tdCls} text-right tabular-nums font-bold whitespace-nowrap text-orange-200`}
                      >
                        {formatVND(orderTotal(o))}
                      </td>
                      <td className={`${tdCls} text-center`}>
                        <span
                          className={`inline-flex rounded-full px-2.5 py-1 text-xs font-bold whitespace-nowrap ${
                            STATUS_PILL[code] ?? "bg-white/10 text-emerald-100/70"
                          }`}
                        >
                          {STATUS_LABEL[code] ?? textOf(pick(o, ["status_name"]))}
                        </span>
                      </td>
                      <td className={tdCls}>
                        <div className="flex justify-end">
                          <button
                            type="button"
                            onClick={() => void openDetail(o)}
                            className={smallBtnCls}
                          >
                            Chi tiết
                          </button>
                        </div>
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

      {creating && (
        <div className="fixed inset-0 z-50 flex items-end justify-center sm:items-center sm:p-6">
          <button
            type="button"
            aria-label="Đóng form tạo đơn"
            onClick={() => setCreating(false)}
            className="absolute inset-0 bg-black/70"
          />
          <div
            role="dialog"
            aria-modal="true"
            aria-label="Tạo đơn offline"
            className="relative max-h-[92vh] w-full max-w-4xl overflow-y-auto rounded-t-3xl border border-emerald-400/20 bg-[#0b1f13] p-5 shadow-2xl shadow-black/60 sm:rounded-3xl sm:p-6"
          >
            <div className="flex items-start gap-3">
              <div className="min-w-0 flex-1">
                <h3 className="text-lg font-black tracking-tight text-white uppercase italic">
                  Tạo đơn offline
                </h3>
                <p className="mt-1 text-sm text-emerald-100/60">
                  Đơn bán trực tiếp / qua điện thoại, Facebook, Zalo… Nguồn đơn:
                  Offline.
                </p>
              </div>
              <button
                type="button"
                aria-label="Đóng"
                onClick={() => setCreating(false)}
                className="flex size-11 shrink-0 items-center justify-center rounded-full border border-emerald-100/20 hover:bg-white/5"
              >
                <X className="size-5" aria-hidden />
              </button>
            </div>
            {error && (
              <div className="mt-4">
                <Notice kind="error">{error}</Notice>
              </div>
            )}
            <div className="mt-5">
              <OrderForm
                draft={createDraft}
                setDraft={setCreateDraft}
                staff={staff}
                batches={batchCodes}
                onUnauthorized={onUnauthorized}
              />
            </div>
            <div className="mt-6 flex flex-wrap justify-end gap-3">
              <button
                type="button"
                onClick={() => setCreating(false)}
                className={ghostBtnCls}
              >
                Hủy bỏ
              </button>
              <button
                type="button"
                disabled={saving}
                onClick={() => void createOrder()}
                className={primaryBtnCls}
              >
                {saving && <LoaderCircle className="size-4 animate-spin" aria-hidden />}
                Tạo đơn
              </button>
            </div>
          </div>
        </div>
      )}

      {detail && detailDraft && (
        <div className="fixed inset-0 z-50 flex items-end justify-center sm:items-center sm:p-6">
          <button
            type="button"
            aria-label="Đóng chi tiết đơn"
            onClick={() => setDetail(null)}
            className="absolute inset-0 bg-black/70"
          />
          <div
            role="dialog"
            aria-modal="true"
            aria-label={`Chi tiết đơn ${textOf(detail.order_no ?? detail.id)}`}
            className="relative max-h-[92vh] w-full max-w-4xl overflow-y-auto rounded-t-3xl border border-emerald-400/20 bg-[#0b1f13] p-5 shadow-2xl shadow-black/60 sm:rounded-3xl sm:p-6"
          >
            <div className="flex items-start gap-3">
              <div className="min-w-0 flex-1">
                <h3 className="truncate text-lg font-black tracking-tight text-white uppercase italic">
                  Đơn {textOf(detail.order_no ?? `#${textOf(detail.id)}`)}
                  <span
                    className={`ml-3 inline-flex rounded-full px-2.5 py-1 align-middle text-xs font-bold normal-case not-italic ${
                      STATUS_PILL[flowCode(detail)] ?? "bg-white/10 text-emerald-100/70"
                    }`}
                  >
                    {STATUS_LABEL[flowCode(detail)] ?? flowCode(detail)}
                  </span>
                </h3>
                <p className="mt-1 text-sm text-emerald-100/60">
                  {formatDate(pick(detail, ["order_date", "created_at"]))} · Nguồn{" "}
                  {sourceLabel(detail)}
                  {Boolean(pick(detail, ["batch_code", "batch"])) &&
                    ` · Đợt ${textOf(pick(detail, ["batch_code", "batch"]))}`}
                  {detailLoading && " · Đang tải chi tiết…"}
                </p>
                {(Boolean(detail.completed_at) || Boolean(detail.stock_deducted_at)) && (
                  <p className="mt-1 text-sm text-emerald-100/60">
                    {Boolean(detail.completed_at) &&
                      `Hoàn thành lúc ${formatDate(detail.completed_at)}`}
                    {Boolean(detail.completed_at) && Boolean(detail.stock_deducted_at) && " · "}
                    {Boolean(detail.stock_deducted_at) &&
                      `Đã trừ kho lúc ${formatDate(detail.stock_deducted_at)}`}
                  </p>
                )}
                {Boolean(detail.customer_note) && (
                  <p className="mt-1 text-sm text-emerald-100/60 italic">
                    Khách ghi: {textOf(detail.customer_note)}
                  </p>
                )}
              </div>
              <button
                type="button"
                aria-label="Đóng"
                onClick={() => setDetail(null)}
                className="flex size-11 shrink-0 items-center justify-center rounded-full border border-emerald-100/20 hover:bg-white/5"
              >
                <X className="size-5" aria-hidden />
              </button>
            </div>

            <div className="mt-6 rounded-3xl border border-emerald-400/15 bg-black/25 p-5">
              <Stepper row={detail} />
              <div className="mt-5 flex flex-wrap gap-3">
                {allowedTransitions(detail).map((to) => {
                  const isCancel = to === "CANCELLED";
                  const fromIdx = ORDER_FLOW.findIndex(
                    (s) => s.value === flowCode(detail),
                  );
                  const toIdx = ORDER_FLOW.findIndex((s) => s.value === to);
                  const isForward = toIdx > fromIdx && fromIdx >= 0;
                  return (
                    <button
                      key={to}
                      type="button"
                      disabled={transitioning !== null}
                      onClick={() => void transition(to)}
                      className={
                        isCancel
                          ? "inline-flex h-11 items-center justify-center gap-2 rounded-full border border-red-400/50 px-5 text-sm font-semibold whitespace-nowrap text-red-200 transition hover:bg-red-400/10 disabled:opacity-50"
                          : isForward
                            ? primaryBtnCls
                            : ghostBtnCls
                      }
                    >
                      {transitioning === to && (
                        <LoaderCircle className="size-4 animate-spin" aria-hidden />
                      )}
                      {transitionLabel(flowCode(detail), to)}
                    </button>
                  );
                })}
                {allowedTransitions(detail).length === 0 && (
                  <p className="text-sm text-emerald-100/55">
                    Không có bước chuyển trạng thái nào khả dụng.
                  </p>
                )}
              </div>
              <p className="mt-3 text-xs leading-relaxed text-emerald-100/50">
                Hoàn thành đơn sẽ trừ tồn kho từ kho người giao (combo/gift box trừ
                theo thành phần). Hủy/mở lại đơn đã trừ kho sẽ hoàn tồn theo máy chủ.
              </p>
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
              <OrderForm
                draft={detailDraft}
                setDraft={setDetailDraft}
                staff={staff}
                batches={batchCodes}
                onUnauthorized={onUnauthorized}
              />
            </div>

            <div className="mt-6 flex flex-wrap justify-end gap-3">
              <button
                type="button"
                onClick={() => void printInvoice()}
                className={ghostBtnCls}
              >
                <Printer className="size-4" aria-hidden /> Xuất hóa đơn
              </button>
              <button
                type="button"
                onClick={() => setDetail(null)}
                className={ghostBtnCls}
              >
                Đóng
              </button>
              <button
                type="button"
                disabled={saving}
                onClick={() => void saveDetail()}
                className={primaryBtnCls}
              >
                {saving && <LoaderCircle className="size-4 animate-spin" aria-hidden />}
                Lưu thay đổi
              </button>
            </div>
          </div>
        </div>
      )}
    </section>
  );
}
