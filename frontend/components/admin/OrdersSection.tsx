"use client";

/**
 * Orders: compact server-paginated table (q/status/date/staff/product/sort
 * all filtered by the API) with an expandable edit panel per order keeping
 * the old workflow: CHỐT ĐƠN / ĐÃ GIAO / ĐÃ CHUYỂN QUỸ flags, cash holder,
 * delivery staff, shipping fee, customer points, status, internal note.
 */

import { useState } from "react";
import { ChevronDown, LoaderCircle } from "lucide-react";
import { apiFetch, formatDate, formatVND, unwrapEnvelope } from "@/lib/api";
import {
  cashHolderName,
  deliveryStaffName,
  flagPatchBody,
  orderFlags,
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
  inputCls,
  is401,
  labelCls,
  primaryBtnCls,
  smallBtnCls,
} from "./adminUi";
import { FilterBar, Pager, tableWrapCls, tdCls, thCls, useServerList } from "./listUi";

export const ORDER_STATUS_OPTIONS = [
  { value: "NEW", label: "Đơn mới" },
  { value: "CONFIRMED", label: "Đã xác nhận (chốt đơn)" },
  { value: "PREPARING", label: "Đang chuẩn bị" },
  { value: "SHIPPING", label: "Đang giao" },
  { value: "DELIVERED", label: "Đã giao" },
  { value: "COMPLETED", label: "Hoàn thành" },
  { value: "CANCELLED", label: "Đã hủy" },
  { value: "RETURNED", label: "Đã trả hàng" },
];

type OrderDraft = {
  status: string;
  note: string;
  cashHolder: string;
  deliveryStaff: string;
  shippingFee: string;
  customerPoints: string;
};

function draftFromOrder(o: Row): OrderDraft {
  const fee = pick(o, ["shipping_fee", "ship_fee", "delivery_fee"]);
  const points = pick(o, ["customer_points", "points", "loyalty_points", "points_earned"]);
  return {
    status: orderStatusCode(o),
    note: String(o.internal_note ?? ""),
    cashHolder: cashHolderName(o),
    deliveryStaff: deliveryStaffName(o),
    shippingFee: fee === undefined ? "" : String(Math.round(Number(fee)) || 0),
    customerPoints: points === undefined ? "" : String(points),
  };
}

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

export default function OrdersSection({
  staff,
  onUnauthorized,
  refreshNonce,
  querySeed,
}: {
  staff: StaffMember[];
  onUnauthorized: () => void;
  refreshNonce: number;
  querySeed: { value: string; nonce: number };
}) {
  const list = useServerList("/admin/orders/", {
    onUnauthorized,
    refreshNonce,
    querySeed,
  });
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [drafts, setDrafts] = useState<Record<string, OrderDraft>>({});
  const [savingId, setSavingId] = useState<string | null>(null);
  const [togglingId, setTogglingId] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const staffByName = (name: string) => staff.find((s) => s.name === name);

  const mergeOrder = (id: string, patch: Row) =>
    list.setRows((rows) =>
      rows.map((o) => (String(o.id) === id ? { ...o, ...patch } : o)),
    );

  const saveOrder = async (order: Row) => {
    const id = String(order.id);
    const draft = drafts[id] ?? draftFromOrder(order);
    setSavingId(id);
    setMsg(null);
    setError(null);
    const cashHolder = staffByName(draft.cashHolder);
    const delivery = staffByName(draft.deliveryStaff);
    try {
      const updated = unwrapEnvelope<Row>(
        await apiFetch<unknown>(`/admin/orders/${order.id}/`, {
          method: "PATCH",
          body: JSON.stringify({
            ...(draft.status ? { status_code: draft.status } : {}),
            internal_note: draft.note,
            ...(draft.cashHolder
              ? {
                  cash_holder_name: draft.cashHolder,
                  ...(cashHolder?.id ? { cash_holder_id: cashHolder.id } : {}),
                }
              : {}),
            ...(draft.deliveryStaff
              ? {
                  delivery_staff_name: draft.deliveryStaff,
                  ...(delivery?.id ? { delivery_staff_id: delivery.id } : {}),
                }
              : {}),
            ...(draft.shippingFee.trim() !== ""
              ? { shipping_fee: Number(draft.shippingFee) }
              : {}),
            ...(draft.customerPoints.trim() !== ""
              ? { customer_points: Number(draft.customerPoints) }
              : {}),
          }),
        }),
      );
      mergeOrder(id, {
        ...(updated && typeof updated === "object" ? updated : {}),
        status_code: draft.status || orderStatusCode(order),
        internal_note: draft.note,
        cash_holder_name: draft.cashHolder || cashHolderName(order),
        delivery_staff_name: draft.deliveryStaff || deliveryStaffName(order),
        ...(draft.shippingFee.trim() !== ""
          ? { shipping_fee: Number(draft.shippingFee) }
          : {}),
      });
      setMsg(`Đã cập nhật đơn ${textOf(order.order_no ?? order.id)}.`);
    } catch (err) {
      if (is401(err)) return onUnauthorized();
      setError(errorText(err, "Cập nhật đơn thất bại."));
    } finally {
      setSavingId(null);
    }
  };

  const toggleFlag = async (
    order: Row,
    flag: "confirmed" | "delivered" | "fundTransferred",
    label: string,
  ) => {
    const id = String(order.id);
    const current = orderFlags(order)[flag];
    const body = flagPatchBody(order, flag, !current);
    setTogglingId(`${id}-${flag}`);
    setMsg(null);
    setError(null);
    try {
      const updated = unwrapEnvelope<Row>(
        await apiFetch<unknown>(`/admin/orders/${order.id}/`, {
          method: "PATCH",
          body: JSON.stringify(body),
        }),
      );
      mergeOrder(id, {
        ...(updated && typeof updated === "object" ? updated : {}),
        ...body,
      });
      setDrafts((d) => {
        const draft = d[id];
        if (!draft || typeof body.status_code !== "string") return d;
        return { ...d, [id]: { ...draft, status: body.status_code } };
      });
      setMsg(`Đơn ${textOf(order.order_no ?? order.id)}: ${label} → ${!current ? "BẬT" : "TẮT"}.`);
    } catch (err) {
      if (is401(err)) return onUnauthorized();
      setError(`Không cập nhật được ${label}: ${errorText(err, "lỗi máy chủ")}`);
    } finally {
      setTogglingId(null);
    }
  };

  return (
    <section>
      <h2 className="text-2xl font-black tracking-tight text-white uppercase italic">
        Đơn hàng
      </h2>
      <p className="mt-1 text-sm text-emerald-100/60">
        Lọc và phân trang trên máy chủ — chỉ tải một trang mỗi lần. Bấm “Chi tiết” để
        chốt đơn, giao hàng, chuyển quỹ và sửa thông tin.
      </p>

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
          ]}
        />
      </div>

      <div className="mt-4 space-y-3">
        {error && <Notice kind="error">{error}</Notice>}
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
            <table className="w-full min-w-[980px] text-left text-sm">
              <thead>
                <tr className="border-b border-emerald-400/15 text-xs tracking-widest text-orange-400 uppercase">
                  <th className={thCls}>Đơn / Ngày</th>
                  <th className={thCls}>Khách hàng</th>
                  <th className={thCls}>Sản phẩm</th>
                  <th className={`${thCls} text-right`}>Tổng tiền</th>
                  <th className={thCls}>Trạng thái</th>
                  <th className={thCls}>Cờ xử lý</th>
                  <th className={`${thCls} text-right`}>Thao tác</th>
                </tr>
              </thead>
              <tbody>
                {list.rows.map((o) => {
                  const id = String(o.id);
                  const flags = orderFlags(o);
                  const expanded = expandedId === id;
                  const draft = drafts[id] ?? draftFromOrder(o);
                  const statusKnown = ORDER_STATUS_OPTIONS.some(
                    (s) => s.value === draft.status,
                  );
                  return [
                    <tr
                      key={id}
                      className={`border-b border-white/5 ${expanded ? "bg-orange-500/[0.04]" : ""}`}
                    >
                      <td className={tdCls}>
                        <p className="font-semibold whitespace-nowrap text-emerald-50">
                          {textOf(o.order_no ?? `#${id}`)}
                        </p>
                        <p className="mt-0.5 text-xs whitespace-nowrap text-emerald-100/55">
                          {formatDate(pick(o, ["order_date", "created_at"]))}
                        </p>
                      </td>
                      <td className={tdCls}>
                        <p className="font-medium text-emerald-50">{textOf(o.customer_name)}</p>
                        <p className="mt-0.5 text-xs text-emerald-100/55">
                          {textOf(o.customer_phone)}
                        </p>
                      </td>
                      <td className={`${tdCls} max-w-72 text-emerald-100/75`}>
                        <span className="line-clamp-2">{itemsSummary(o)}</span>
                      </td>
                      <td className={`${tdCls} text-right font-bold whitespace-nowrap text-orange-200`}>
                        {formatVND(orderTotal(o))}
                      </td>
                      <td className={tdCls}>
                        <span className="inline-flex rounded-full bg-emerald-400/15 px-2.5 py-1 text-xs font-bold whitespace-nowrap text-emerald-300">
                          {textOf(pick(o, ["status_name"])) !== "—"
                            ? textOf(o.status_name)
                            : (ORDER_STATUS_OPTIONS.find(
                                (s) => s.value === orderStatusCode(o),
                              )?.label ?? orderStatusCode(o) ?? "—")}
                        </span>
                      </td>
                      <td className={tdCls}>
                        <span className="flex flex-wrap gap-1.5 text-[11px] font-black tracking-wide uppercase">
                          {(
                            [
                              ["CHỐT", flags.confirmed],
                              ["GIAO", flags.delivered],
                              ["QUỸ", flags.fundTransferred],
                            ] as const
                          ).map(([label, on]) => (
                            <span
                              key={label}
                              className={`rounded-full px-2 py-1 ${on ? "bg-orange-500 text-black" : "bg-white/5 text-emerald-100/45"}`}
                            >
                              {label}
                            </span>
                          ))}
                        </span>
                      </td>
                      <td className={tdCls}>
                        <div className="flex justify-end">
                          <button
                            type="button"
                            aria-expanded={expanded}
                            onClick={() => setExpandedId(expanded ? null : id)}
                            className={smallBtnCls}
                          >
                            Chi tiết
                            <ChevronDown
                              className={`size-4 transition ${expanded ? "rotate-180" : ""}`}
                              aria-hidden
                            />
                          </button>
                        </div>
                      </td>
                    </tr>,
                    expanded ? (
                      <tr key={`${id}-detail`} className="border-b border-white/5 bg-black/25">
                        <td colSpan={7} className="px-5 py-5">
                          <div className="grid gap-2 text-sm text-emerald-100/70 sm:grid-cols-2">
                            <p>
                              <strong className="text-emerald-50">Địa chỉ:</strong>{" "}
                              {textOf(o.shipping_address)}
                            </p>
                            <p>
                              <strong className="text-emerald-50">Sản phẩm:</strong>{" "}
                              {itemsSummary(o)}
                            </p>
                            {Boolean(o.customer_note) && (
                              <p className="italic sm:col-span-2">
                                Khách ghi: {textOf(o.customer_note)}
                              </p>
                            )}
                          </div>

                          <div
                            className="mt-4 flex flex-wrap gap-2"
                            aria-label="Cờ trạng thái đơn"
                          >
                            {(
                              [
                                { key: "confirmed", label: "CHỐT ĐƠN", value: flags.confirmed },
                                { key: "delivered", label: "ĐÃ GIAO", value: flags.delivered },
                                {
                                  key: "fundTransferred",
                                  label: "ĐÃ CHUYỂN QUỸ",
                                  value: flags.fundTransferred,
                                },
                              ] as const
                            ).map((f) => (
                              <button
                                key={f.key}
                                type="button"
                                role="switch"
                                aria-checked={f.value}
                                disabled={togglingId === `${id}-${f.key}`}
                                onClick={() => void toggleFlag(o, f.key, f.label)}
                                className={`inline-flex h-10 items-center gap-2 rounded-full border-2 px-4 text-xs font-black tracking-wider uppercase italic transition disabled:opacity-50 ${
                                  f.value
                                    ? "border-orange-500 bg-orange-500 text-black"
                                    : "border-emerald-100/25 text-emerald-100/60 hover:border-orange-500/60 hover:text-orange-300"
                                }`}
                              >
                                {togglingId === `${id}-${f.key}` ? (
                                  <LoaderCircle className="size-4 animate-spin" aria-hidden />
                                ) : (
                                  <span
                                    aria-hidden
                                    className={`size-2.5 rounded-full ${f.value ? "bg-black" : "bg-emerald-100/40"}`}
                                  />
                                )}
                                {f.label}
                              </button>
                            ))}
                          </div>

                          <div className="mt-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
                            <label className={labelCls}>
                              Người giữ tiền
                              <select
                                value={draft.cashHolder}
                                onChange={(e) =>
                                  setDrafts((d) => ({
                                    ...d,
                                    [id]: { ...draft, cashHolder: e.target.value },
                                  }))
                                }
                                className={`${inputCls} mt-1.5`}
                              >
                                <option value="">— Chưa chọn —</option>
                                {staff.map((s) => (
                                  <option key={s.name} value={s.name}>
                                    {s.name}
                                  </option>
                                ))}
                              </select>
                            </label>
                            <label className={labelCls}>
                              Nhân viên giao hàng
                              <select
                                value={draft.deliveryStaff}
                                onChange={(e) =>
                                  setDrafts((d) => ({
                                    ...d,
                                    [id]: { ...draft, deliveryStaff: e.target.value },
                                  }))
                                }
                                className={`${inputCls} mt-1.5`}
                              >
                                <option value="">— Chưa chọn —</option>
                                {staff.map((s) => (
                                  <option key={s.name} value={s.name}>
                                    {s.name}
                                  </option>
                                ))}
                              </select>
                            </label>
                            <label className={labelCls}>
                              Phí ship (VNĐ)
                              <input
                                value={draft.shippingFee}
                                onChange={(e) =>
                                  setDrafts((d) => ({
                                    ...d,
                                    [id]: { ...draft, shippingFee: e.target.value },
                                  }))
                                }
                                placeholder="0 = free ship 3km"
                                inputMode="numeric"
                                className={`${inputCls} mt-1.5`}
                              />
                            </label>
                            <label className={labelCls}>
                              Điểm khách (theo SĐT)
                              <input
                                value={draft.customerPoints}
                                onChange={(e) =>
                                  setDrafts((d) => ({
                                    ...d,
                                    [id]: { ...draft, customerPoints: e.target.value },
                                  }))
                                }
                                placeholder="Điểm tích lũy"
                                inputMode="numeric"
                                className={`${inputCls} mt-1.5`}
                              />
                            </label>
                          </div>

                          <div className="mt-4 grid gap-3 md:grid-cols-[240px_1fr_auto] md:items-end">
                            <label className={labelCls}>
                              Trạng thái
                              <select
                                value={draft.status}
                                onChange={(e) =>
                                  setDrafts((d) => ({
                                    ...d,
                                    [id]: { ...draft, status: e.target.value },
                                  }))
                                }
                                className={`${inputCls} mt-1.5`}
                              >
                                {!statusKnown && draft.status && (
                                  <option value={draft.status}>{draft.status}</option>
                                )}
                                {ORDER_STATUS_OPTIONS.map((s) => (
                                  <option key={s.value} value={s.value}>
                                    {s.label} ({s.value})
                                  </option>
                                ))}
                              </select>
                            </label>
                            <label className={labelCls}>
                              Ghi chú nội bộ
                              <input
                                value={draft.note}
                                onChange={(e) =>
                                  setDrafts((d) => ({
                                    ...d,
                                    [id]: { ...draft, note: e.target.value },
                                  }))
                                }
                                placeholder="Ghi chú cho nhân viên…"
                                className={`${inputCls} mt-1.5`}
                              />
                            </label>
                            <button
                              type="button"
                              disabled={savingId === id}
                              onClick={() => void saveOrder(o)}
                              className={primaryBtnCls}
                            >
                              {savingId === id && (
                                <LoaderCircle className="size-4 animate-spin" aria-hidden />
                              )}
                              Lưu đơn
                            </button>
                          </div>
                        </td>
                      </tr>
                    ) : null,
                  ];
                })}
              </tbody>
            </table>
          </div>
        )}
        <Pager list={list} />
      </div>
    </section>
  );
}
