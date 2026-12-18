"use client";

/** Dashboard overview cards/lists from GET /admin/overview/ (envelope data). */

import {
  ArrowRightLeft,
  Boxes,
  ClipboardList,
  Gift,
  Package,
  PackagePlus,
  RefreshCw,
  TriangleAlert,
  Wallet,
} from "lucide-react";
import { formatDate, formatVND, toNumber } from "@/lib/api";
import { pick, textOf, type Row } from "@/lib/adminOps";
import { EmptyRow, LoadingRow, Notice, ghostBtnCls, panelCls } from "./adminUi";
import { tableWrapCls, tdCls, thCls } from "./listUi";
import OverviewCharts from "./OverviewCharts";

export type AdminTabId =
  | "overview"
  | "orders"
  | "inventory"
  | "transfer"
  | "purchase"
  | "catalog"
  | "customers"
  | "bundles"
  | "masterdata"
  | "recipes"
  | "batch"
  | "batches"
  | "lots"
  | "adjustments"
  | "sales"
  | "audit";

function asRow(value: unknown): Row {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Row)
    : {};
}

function asRows(value: unknown): Row[] {
  return Array.isArray(value) ? (value as Row[]) : [];
}

export default function OverviewTab({
  data,
  loading,
  error,
  onRetry,
  onNavigate,
  onUnauthorized,
  refreshNonce = 0,
}: {
  data: Row | null;
  loading: boolean;
  error: string | null;
  onRetry: () => void;
  onNavigate: (tab: AdminTabId) => void;
  onUnauthorized?: () => void;
  refreshNonce?: number;
}) {
  if (loading && !data) return <LoadingRow label="Đang tải tổng quan…" />;
  if (!data) {
    return (
      <div className="space-y-4">
        <Notice kind="error">
          {error ?? "Không tải được dữ liệu tổng quan từ máy chủ."}
        </Notice>
        <button type="button" onClick={onRetry} className={ghostBtnCls}>
          <RefreshCw className="size-4" aria-hidden /> Thử lại
        </button>
      </div>
    );
  }

  const counts = asRow(data.counts);
  const revenue = asRow(data.revenue);
  const today = asRow(revenue.today);
  const month = asRow(revenue.this_month);
  const inventory = asRow(data.inventory);
  const moneyBag = asRow(data.money_bag);
  const byStatus = asRows(data.orders_by_status);
  const lowStock = asRows(data.low_stock);
  const warehouses = asRows(inventory.warehouses);
  const recentOrders = asRows(data.recent_orders);

  const cards: {
    label: string;
    value: string;
    hint: string;
    icon: typeof ClipboardList;
    tab: AdminTabId;
    alert?: boolean;
  }[] = [
    {
      label: "Doanh thu hôm nay",
      value: formatVND(today.revenue ?? 0),
      hint: `${toNumber(today.orders_count).toLocaleString("vi-VN")} đơn hợp lệ`,
      icon: Wallet,
      tab: "sales",
    },
    {
      label: "Doanh thu tháng này",
      value: formatVND(month.revenue ?? 0),
      hint: `${toNumber(month.orders_count).toLocaleString("vi-VN")} đơn hợp lệ`,
      icon: Wallet,
      tab: "sales",
    },
    {
      label: "Đơn mới chờ xử lý",
      value: toNumber(counts.orders_new).toLocaleString("vi-VN"),
      hint: `Tổng ${toNumber(counts.orders_total).toLocaleString("vi-VN")} đơn · hôm nay ${toNumber(counts.orders_today).toLocaleString("vi-VN")}`,
      icon: ClipboardList,
      tab: "orders",
      alert: toNumber(counts.orders_new) > 0,
    },
    {
      label: "Sắp hết hàng",
      value: toNumber(counts.low_stock_count).toLocaleString("vi-VN"),
      hint: `Hết hàng: ${toNumber(counts.out_of_stock_count).toLocaleString("vi-VN")} dòng tồn${
        toNumber(pick(counts, ["preparing_quantity", "orders_preparing"]) ?? 0) > 0
          ? ` · Chuẩn bị giao ${toNumber(pick(counts, ["preparing_quantity", "orders_preparing"]) ?? 0).toLocaleString("vi-VN")} chai`
          : ""
      }`,
      icon: TriangleAlert,
      tab: "inventory",
      alert: toNumber(counts.low_stock_count) > 0,
    },
    {
      label: "Tổng tồn kho",
      value: `${toNumber(inventory.total_quantity).toLocaleString("vi-VN")} chai/SP`,
      hint: `Giá vốn ${formatVND(inventory.total_cost_value ?? 0)} · dự kiến bán ${formatVND(inventory.total_expected_revenue ?? 0)}`,
      icon: Boxes,
      tab: "inventory",
    },
    {
      label: "Sản phẩm đang bán",
      value: toNumber(counts.products_active).toLocaleString("vi-VN"),
      hint: `Tổng ${toNumber(counts.products_total).toLocaleString("vi-VN")} sản phẩm · ${toNumber(counts.variants_total).toLocaleString("vi-VN")} biến thể`,
      icon: Package,
      tab: "catalog",
    },
    {
      label: "Combo & Gift Box",
      value: toNumber(counts.bundles_active).toLocaleString("vi-VN"),
      hint: `Tổng ${toNumber(counts.bundles_total).toLocaleString("vi-VN")} bundle`,
      icon: Gift,
      tab: "bundles",
    },
    {
      label: "Money Bag",
      value: formatVND(moneyBag.balance ?? 0),
      hint: `Vốn ${formatVND(moneyBag.capital ?? 0)} · quỹ đã chuyển về ${formatVND(moneyBag.fund_received ?? 0)}`,
      icon: Wallet,
      tab: "sales",
    },
  ];

  const shortcuts: { label: string; icon: typeof ClipboardList; tab: AdminTabId }[] = [
    { label: "Xử lý đơn hàng", icon: ClipboardList, tab: "orders" },
    { label: "Nhập hàng", icon: PackagePlus, tab: "purchase" },
    { label: "Chia hàng", icon: ArrowRightLeft, tab: "transfer" },
    { label: "Thêm combo / gift box", icon: Gift, tab: "bundles" },
    { label: "Tính tiền mỗi đợt", icon: Wallet, tab: "batch" },
  ];

  return (
    <section>
      <div className="flex flex-wrap items-center gap-3">
        <div className="min-w-56 flex-1">
          <h2 className="text-2xl font-black tracking-tight text-white uppercase italic">
            Tổng quan
          </h2>
          <p className="mt-1 text-sm text-emerald-100/60">
            Số liệu trực tiếp từ máy chủ
            {data.generated_at ? ` · cập nhật ${formatDate(data.generated_at)}` : ""}.
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          {shortcuts.map((s) => (
            <button
              key={s.tab + s.label}
              type="button"
              onClick={() => onNavigate(s.tab)}
              className={ghostBtnCls}
            >
              <s.icon className="size-4" aria-hidden /> {s.label}
            </button>
          ))}
        </div>
      </div>

      {error && (
        <div className="mt-5">
          <Notice kind="error">{error} (đang hiển thị số liệu lần tải trước)</Notice>
        </div>
      )}

      <div className="mt-6 grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        {cards.map((card) => (
          <button
            key={card.label}
            type="button"
            onClick={() => onNavigate(card.tab)}
            className={`rounded-3xl border p-5 text-left transition hover:-translate-y-0.5 ${
              card.alert
                ? "border-orange-500/50 bg-orange-500/10"
                : "border-emerald-400/15 bg-[#0b1f13] hover:border-orange-500/40"
            }`}
          >
            <p className="flex items-center justify-between gap-2 text-xs font-semibold tracking-widest text-orange-400 uppercase">
              {card.label}
              <card.icon className="size-5 shrink-0" aria-hidden />
            </p>
            <p className="mt-3 truncate text-2xl font-black text-white" title={card.value}>
              {card.value}
            </p>
            <p className="mt-1.5 text-sm leading-relaxed text-emerald-100/60">{card.hint}</p>
          </button>
        ))}
      </div>

      <OverviewCharts
        onUnauthorized={onUnauthorized ?? (() => {})}
        refreshNonce={refreshNonce}
      />

      <div className="mt-6 grid gap-4 xl:grid-cols-2">
        <div className={panelCls}>
          <h3 className="text-lg font-bold text-orange-50">Đơn hàng theo trạng thái</h3>
          {byStatus.length === 0 ? (
            <p className="mt-4 text-sm text-emerald-100/60">Chưa có đơn hàng nào.</p>
          ) : (
            <ul className="mt-4 space-y-2.5">
              {byStatus.map((row) => (
                <li
                  key={textOf(row.status_code)}
                  className="flex items-center justify-between gap-3 rounded-2xl bg-white/[0.03] px-4 py-3 text-sm"
                >
                  <span className="font-medium text-emerald-50">
                    {textOf(pick(row, ["status_name", "status_code"]))}
                    <span className="ml-2 text-xs text-emerald-100/50">
                      {textOf(row.status_code)}
                    </span>
                  </span>
                  <span className="text-emerald-100/70">
                    <strong className="text-orange-300">
                      {toNumber(row.count).toLocaleString("vi-VN")} đơn
                    </strong>{" "}
                    · {formatVND(row.order_total ?? 0)}
                  </span>
                </li>
              ))}
            </ul>
          )}

          <h3 className="mt-7 text-lg font-bold text-orange-50">Kho theo người</h3>
          {warehouses.length === 0 ? (
            <p className="mt-4 text-sm text-emerald-100/60">Chưa có dữ liệu kho.</p>
          ) : (
            <ul className="mt-4 space-y-2.5">
              {warehouses.map((w) => (
                <li
                  key={textOf(w.warehouse_id)}
                  className="flex items-center justify-between gap-3 rounded-2xl bg-white/[0.03] px-4 py-3 text-sm"
                >
                  <span className="font-medium text-emerald-50">
                    {textOf(pick(w, ["staff_name", "warehouse_name"]))}
                  </span>
                  <span className="text-emerald-100/70">
                    {toNumber(w.total_quantity).toLocaleString("vi-VN")} SP ·{" "}
                    {toNumber(w.sku_count).toLocaleString("vi-VN")} SKU
                    {toNumber(w.low_stock_count) > 0 && (
                      <span className="ml-2 font-bold text-orange-300">
                        {toNumber(w.low_stock_count).toLocaleString("vi-VN")} sắp hết
                      </span>
                    )}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </div>

        <div className={panelCls}>
          <div className="flex items-center justify-between gap-3">
            <h3 className="text-lg font-bold text-orange-50">Sắp hết hàng</h3>
            <button
              type="button"
              onClick={() => onNavigate("inventory")}
              className="text-sm font-semibold text-orange-300 underline-offset-4 hover:underline"
            >
              Xem tồn kho →
            </button>
          </div>
          {lowStock.length === 0 ? (
            <p className="mt-4 text-sm text-emerald-100/60">
              Không có dòng tồn nào dưới ngưỡng cảnh báo. Tồn chỉ trừ khi đơn Hoàn thành.
            </p>
          ) : (
            <ul className="mt-4 max-h-80 space-y-2.5 overflow-y-auto pr-1">
              {lowStock.map((row, i) => (
                <li
                  key={`${textOf(row.product_variant_id)}-${textOf(row.warehouse_id)}-${i}`}
                  className="flex items-center justify-between gap-3 rounded-2xl bg-white/[0.03] px-4 py-3 text-sm"
                >
                  <span className="min-w-0">
                    <span className="block truncate font-medium text-emerald-50">
                      {textOf(row.product_name)}
                    </span>
                    <span className="block truncate text-xs text-emerald-100/55">
                      {textOf(row.sku)} · kho {textOf(pick(row, ["staff_name", "warehouse_name"]))}
                      {toNumber(row.preparing_quantity ?? 0) > 0 &&
                        ` · Chuẩn bị giao ${toNumber(row.preparing_quantity).toLocaleString("vi-VN")} chai`}
                    </span>
                  </span>
                  <span
                    className={`shrink-0 font-black ${toNumber(row.quantity) <= 0 ? "text-red-300" : "text-orange-300"}`}
                  >
                    Còn {toNumber(row.quantity).toLocaleString("vi-VN")}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>

      <h3 className="mt-8 text-lg font-bold text-orange-50">Đơn gần đây</h3>
      {recentOrders.length === 0 ? (
        <div className="mt-4">
          <EmptyRow label="Chưa có đơn hàng nào." />
        </div>
      ) : (
        <div className={`${tableWrapCls} mt-4`}>
          <table className="w-full min-w-[720px] text-left text-sm">
            <thead>
              <tr className="border-b border-emerald-400/15 text-xs tracking-widest text-orange-400 uppercase">
                <th className={thCls}>Mã đơn</th>
                <th className={thCls}>Khách hàng</th>
                <th className={thCls}>Ngày đặt</th>
                <th className={`${thCls} text-center`}>Trạng thái</th>
                <th className={`${thCls} text-right tabular-nums`}>Tổng tiền</th>
              </tr>
            </thead>
            <tbody>
              {recentOrders.map((o) => (
                <tr key={textOf(o.id)} className="border-b border-white/5 last:border-0">
                  <td className={`${tdCls} font-semibold text-emerald-50`}>
                    {textOf(o.order_no ?? `#${textOf(o.id)}`)}
                  </td>
                  <td className={`${tdCls} text-emerald-100/75`}>
                    {textOf(o.customer_name)} · {textOf(o.customer_phone)}
                  </td>
                  <td className={`${tdCls} whitespace-nowrap text-emerald-100/75`}>
                    {formatDate(pick(o, ["order_date", "created_at"]))}
                  </td>
                  <td className={`${tdCls} text-center`}>
                    <span className="inline-flex rounded-full bg-emerald-400/15 px-2.5 py-1 text-xs font-bold text-emerald-300">
                      {textOf(pick(o, ["status_name", "status_code", "status"]))}
                    </span>
                  </td>
                  <td className={`${tdCls} text-right tabular-nums font-bold whitespace-nowrap text-orange-200`}>
                    {formatVND(pick(o, ["order_total", "total_amount", "total"]) ?? 0)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
