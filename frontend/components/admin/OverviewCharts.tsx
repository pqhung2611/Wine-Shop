"use client";

/**
 * Biểu đồ tổng quan (CSS bars, không thêm thư viện chart):
 * doanh thu tiền hàng theo ngày / theo đợt (không gồm phí ship),
 * sản phẩm bán chạy, khách VIP mới.
 *
 * Endpoint backend:
 *   GET /api/admin/overview/charts/  (mặc định 30 ngày gần nhất)
 *       -> { data: {
 *            revenue_by_day:   [{ date, revenue, product_total,
 *                                 shipping_fee, orders_count }],
 *            revenue_by_batch: [{ batch_code, label, revenue,
 *                                 orders_count }],
 *            top_products:     [{ product_name, quantity_sold, revenue,
 *                                 orders_count }],
 *            new_vip_customers:{ count, customers: [{ full_name, phone,
 *                                 tier, vip_since,
 *                                 total_product_amount }] }
 *          } }
 * Parser phòng thủ: nhiều tên khóa thay thế, envelope hoặc trần,
 * doanh thu ưu tiên trường đã loại phí ship
 * (revenue_excl_shipping / product_total / product_revenue...).
 * UIUX: text trái, tiền/số lượng phải + tabular-nums, ngày DD/MM/YYYY,
 * badge căn giữa.
 */

import { useCallback, useEffect, useMemo, useState } from "react";
import { Crown, Package, RefreshCw, TrendingUp } from "lucide-react";
import { apiFetch, formatDate, formatVND, toNumber, unwrapEnvelope } from "@/lib/api";
import { pick, textOf, type Row } from "@/lib/adminOps";
import { Notice, TableSkeleton, errorText, ghostBtnCls, is401, panelCls } from "./adminUi";

type RevenuePoint = { label: string; subLabel: string; revenue: number; orders: number };
type TopProduct = { name: string; quantity: number; revenue: number; orders: number };
type VipCustomer = { name: string; contact: string; tier: string; date: string; spent: number | null };

type ChartsData = {
  byDay: RevenuePoint[];
  byBatch: RevenuePoint[];
  topProducts: TopProduct[];
  vipCustomers: VipCustomer[];
  vipCount: number | null;
};

function asRow(value: unknown): Row {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Row)
    : {};
}

function firstArray(source: Row, keys: string[]): Row[] {
  for (const key of keys) {
    if (Array.isArray(source[key])) {
      return (source[key] as unknown[]).filter(
        (r): r is Row => Boolean(r) && typeof r === "object" && !Array.isArray(r),
      );
    }
  }
  return [];
}

/** Doanh thu tiền hàng, ưu tiên trường đã loại phí ship. */
function revenueOf(row: Row): number {
  return toNumber(
    pick(row, [
      "revenue_excl_shipping", "product_total", "product_revenue",
      "net_revenue", "revenue", "amount", "total_amount", "total",
    ]) ?? 0,
  );
}

function ordersOf(row: Row): number {
  return toNumber(pick(row, ["orders_count", "order_count", "orders", "count"]) ?? 0);
}

/** "2026-12-19" -> "19/12" (không lệch múi giờ), nhãn khác giữ nguyên. */
function dayLabel(raw: unknown): { label: string; subLabel: string } {
  const text = String(raw ?? "").trim();
  const m = text.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (m) return { label: `${m[3]}/${m[2]}`, subLabel: `${m[3]}/${m[2]}/${m[1]}` };
  return { label: text || "—", subLabel: text };
}

function batchLabel(row: Row): string {
  const named = pick(row, ["batch_name", "label", "name"]);
  if (named !== undefined) return textOf(named);
  const no = pick(row, ["batch_no", "batch_number", "batch", "batch_id", "period"]);
  if (no === undefined) return "—";
  const text = textOf(no);
  return /^\d+$/.test(text) ? `Đợt ${text}` : text;
}

function parseCharts(payload: unknown): ChartsData {
  const data = asRow(unwrapEnvelope<unknown>(payload));
  // Một số backend lồng thêm một cấp {charts: {...}}.
  const source = Object.keys(asRow(data.charts)).length > 0 ? asRow(data.charts) : data;

  const byDay = firstArray(source, [
    "revenue_by_day", "daily_revenue", "revenue_daily", "revenue_by_date",
    "by_day", "days",
  ]).map((r) => {
    const { label, subLabel } = dayLabel(pick(r, ["date", "day", "label", "period"]));
    return { label, subLabel, revenue: revenueOf(r), orders: ordersOf(r) };
  });

  const byBatch = firstArray(source, [
    "revenue_by_batch", "batch_revenue", "revenue_batches", "by_batch", "batches",
  ]).map((r) => ({
    label: batchLabel(r),
    subLabel: batchLabel(r),
    revenue: revenueOf(r),
    orders: ordersOf(r),
  }));

  const topProducts = firstArray(source, [
    "top_products", "top_selling_products", "best_sellers", "best_selling",
    "products",
  ]).map((r) => ({
    name: textOf(pick(r, ["product_name", "name", "variant_name", "sku", "title"])),
    quantity: toNumber(
      pick(r, ["quantity_sold", "quantity", "qty", "sold_quantity", "total_quantity"]) ?? 0,
    ),
    revenue: revenueOf(r),
    orders: ordersOf(r),
  }));

  // Backend trả {count, customers:[...]}; vẫn chấp nhận mảng trần.
  const vipContainer = asRow(
    pick(source, ["new_vip_customers", "new_vips", "vip_customers", "new_vip", "vips"]),
  );
  const vipRows =
    firstArray(source, [
      "new_vip_customers", "new_vips", "vip_customers", "new_vip", "vips",
    ]).length > 0
      ? firstArray(source, [
          "new_vip_customers", "new_vips", "vip_customers", "new_vip", "vips",
        ])
      : firstArray(vipContainer, ["customers", "items", "rows", "list"]);
  const vipCustomers = vipRows.map((r) => ({
    name: textOf(pick(r, ["full_name", "name", "customer_name", "display_name"])),
    contact: (() => {
      const v = pick(r, ["phone", "customer_phone", "contact", "handle"]);
      return v === undefined ? "" : textOf(v);
    })(),
    tier: textOf(pick(r, ["tier_label", "tier", "level"]) ?? "VIP"),
    date: String(
      pick(r, ["became_vip_at", "vip_since", "created_at", "joined_at", "date"]) ?? "",
    ),
    spent: (() => {
      const v = pick(r, [
        "total_product_amount", "total_spent", "spent", "revenue", "total_amount",
      ]);
      return v === undefined ? null : toNumber(v);
    })(),
  }));
  const vipCountRaw =
    pick(vipContainer, ["count", "total"]) ??
    pick(source, ["new_vip_count", "vip_count", "new_vips_count"]);
  const vipCount =
    vipCountRaw !== undefined
      ? toNumber(vipCountRaw)
      : vipCustomers.length > 0
        ? vipCustomers.length
        : null;

  return { byDay, byBatch, topProducts, vipCustomers, vipCount };
}

/** Tiền rút gọn cho nhãn cột: 850k, 1,2tr, 3,4 tỷ. */
function compactVND(value: number): string {
  const abs = Math.abs(value);
  const trim = (n: number) =>
    n.toLocaleString("vi-VN", { maximumFractionDigits: 1 });
  if (abs >= 1_000_000_000) return `${trim(value / 1_000_000_000)} tỷ`;
  if (abs >= 1_000_000) return `${trim(value / 1_000_000)}tr`;
  if (abs >= 1_000) return `${trim(value / 1_000)}k`;
  return trim(value);
}

function EmptyChart({ label }: { label: string }) {
  return (
    <p className="flex min-h-40 items-center justify-center rounded-2xl border border-dashed border-emerald-100/15 px-4 text-center text-sm text-emerald-100/55">
      {label}
    </p>
  );
}

/** Cột dọc doanh thu theo ngày (cuộn ngang khi nhiều ngày). */
function DayBars({ points }: { points: RevenuePoint[] }) {
  const max = Math.max(1, ...points.map((p) => p.revenue));
  return (
    <div className="overflow-x-auto pb-1">
      <div
        role="img"
        aria-label={`Doanh thu tiền hàng ${points.length} ngày, cao nhất ${formatVND(max)}`}
        className="flex min-w-full items-end gap-2"
        style={{ minWidth: `${Math.max(points.length * 52, 320)}px` }}
      >
        {points.map((p, i) => (
          <div
            key={`${p.subLabel}-${i}`}
            className="flex min-w-11 flex-1 flex-col items-center gap-1.5"
            title={`${p.subLabel}: ${formatVND(p.revenue)}${p.orders > 0 ? ` · ${p.orders.toLocaleString("vi-VN")} đơn` : ""} (không gồm phí ship)`}
          >
            <span className="text-[11px] font-bold whitespace-nowrap text-orange-200 tabular-nums">
              {p.revenue > 0 ? compactVND(p.revenue) : "0"}
            </span>
            <div className="flex h-44 w-full items-end rounded-t-xl bg-white/[0.03]">
              <div
                className="w-full rounded-t-xl bg-gradient-to-t from-orange-600 to-orange-400 transition-[height] duration-500"
                style={{
                  height: `${Math.max(p.revenue > 0 ? 3 : 0, (p.revenue / max) * 100)}%`,
                }}
              />
            </div>
            <span className="text-[11px] whitespace-nowrap text-emerald-100/55 tabular-nums">
              {p.label}
            </span>
          </div>
        ))}
      </div>
    </div>
  );
}

/** Thanh ngang: nhãn trái, thanh giữa, tiền/số lượng phải tabular-nums. */
function HorizontalBars({
  rows,
}: {
  rows: { label: string; sub?: string; value: number; valueText: string; title: string }[];
}) {
  const max = Math.max(1, ...rows.map((r) => r.value));
  return (
    <ul className="space-y-3">
      {rows.map((r, i) => (
        <li key={`${r.label}-${i}`} title={r.title}>
          <div className="flex items-baseline gap-3">
            <span className="min-w-0 flex-1 truncate text-left text-sm font-medium text-emerald-50">
              {r.label}
              {r.sub && (
                <span className="ml-2 text-xs font-normal text-emerald-100/50">{r.sub}</span>
              )}
            </span>
            <span className="shrink-0 text-right text-sm font-bold whitespace-nowrap text-orange-200 tabular-nums">
              {r.valueText}
            </span>
          </div>
          <div className="mt-1.5 h-3 overflow-hidden rounded-full bg-white/[0.05]">
            <div
              className="h-full rounded-full bg-gradient-to-r from-orange-600 to-orange-400 transition-[width] duration-500"
              style={{ width: `${Math.max(r.value > 0 ? 2 : 0, (r.value / max) * 100)}%` }}
            />
          </div>
        </li>
      ))}
    </ul>
  );
}

export default function OverviewCharts({
  onUnauthorized,
  refreshNonce = 0,
}: {
  onUnauthorized: () => void;
  refreshNonce?: number;
}) {
  const [data, setData] = useState<ChartsData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [mode, setMode] = useState<"day" | "batch">("day");
  const [localNonce, setLocalNonce] = useState(0);

  const fetchCharts = useCallback(async () => {
    try {
      const payload = await apiFetch<unknown>("/admin/overview/charts/");
      return { data: parseCharts(payload), error: null as string | null, unauthorized: false };
    } catch (err) {
      return {
        data: null,
        error: errorText(err, "Không tải được biểu đồ tổng quan."),
        unauthorized: is401(err),
      };
    }
  }, []);

  const applyCharts = useCallback(
    (r: Awaited<ReturnType<typeof fetchCharts>>) => {
      if (r.unauthorized) return onUnauthorized();
      if (r.data) setData(r.data);
      setError(r.error);
      setLoading(false);
    },
    [onUnauthorized],
  );

  useEffect(() => {
    let cancelled = false;
    fetchCharts().then((r) => {
      if (!cancelled) applyCharts(r);
    });
    return () => {
      cancelled = true;
    };
  }, [fetchCharts, applyCharts, refreshNonce, localNonce]);

  const hasDay = (data?.byDay.length ?? 0) > 0;
  const hasBatch = (data?.byBatch.length ?? 0) > 0;
  const effectiveMode = mode === "batch" && hasBatch ? "batch" : hasDay ? "day" : "batch";
  const revenuePoints = useMemo(
    () => (effectiveMode === "day" ? (data?.byDay ?? []) : (data?.byBatch ?? [])),
    [effectiveMode, data],
  );
  const revenueTotal = useMemo(
    () => revenuePoints.reduce((sum, p) => sum + p.revenue, 0),
    [revenuePoints],
  );
  const ordersTotal = useMemo(
    () => revenuePoints.reduce((sum, p) => sum + p.orders, 0),
    [revenuePoints],
  );

  if (loading && !data) {
    return (
      <div className="mt-6">
        <TableSkeleton label="Đang tải biểu đồ tổng quan…" rows={5} />
      </div>
    );
  }

  if (!data) {
    return (
      <div className="mt-6 space-y-4">
        <Notice kind="error">
          {error ?? "Không tải được biểu đồ tổng quan từ máy chủ."}
        </Notice>
        <button
          type="button"
          onClick={() => { setLoading(true); setLocalNonce((n) => n + 1); }}
          className={ghostBtnCls}
        >
          <RefreshCw className="size-4" aria-hidden /> Thử lại
        </button>
      </div>
    );
  }

  return (
    <div className="mt-6 space-y-4">
      {error && (
        <Notice kind="error">{error} (đang hiển thị biểu đồ lần tải trước)</Notice>
      )}

      {/* Doanh thu theo ngày / theo đợt, không gồm phí ship */}
      <div className={panelCls}>
        <div className="flex flex-wrap items-center gap-3">
          <div className="min-w-56 flex-1">
            <h3 className="flex items-center gap-2 text-lg font-bold text-orange-50">
              <TrendingUp className="size-5 text-orange-400" aria-hidden />
              Doanh thu {effectiveMode === "day" ? "theo ngày" : "theo đợt"}
            </h3>
            <p className="mt-1 text-left text-sm text-emerald-100/60">
              Tiền hàng, không gồm phí ship
              {revenuePoints.length > 0 && (
                <>
                  {" · tổng "}
                  <strong className="text-orange-300 tabular-nums">
                    {formatVND(revenueTotal)}
                  </strong>
                  {ordersTotal > 0 && (
                    <span className="tabular-nums">
                      {" · "}
                      {ordersTotal.toLocaleString("vi-VN")} đơn
                    </span>
                  )}
                </>
              )}
              .
            </p>
          </div>
          {hasDay && hasBatch && (
            <div className="flex gap-2" role="group" aria-label="Xem doanh thu theo ngày hoặc theo đợt">
              {(
                [
                  { id: "day", label: "Theo ngày" },
                  { id: "batch", label: "Theo đợt" },
                ] as const
              ).map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  aria-pressed={effectiveMode === opt.id}
                  onClick={() => setMode(opt.id)}
                  className={`h-11 rounded-full px-5 text-sm font-semibold whitespace-nowrap transition ${
                    effectiveMode === opt.id
                      ? "bg-orange-500 text-emerald-950"
                      : "border border-emerald-100/20 text-emerald-50 hover:bg-white/5"
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          )}
        </div>

        <div className="mt-5">
          {revenuePoints.length === 0 ? (
            <EmptyChart label="Chưa có dữ liệu doanh thu để vẽ biểu đồ." />
          ) : effectiveMode === "day" ? (
            <DayBars points={revenuePoints} />
          ) : (
            <HorizontalBars
              rows={revenuePoints.map((p) => ({
                label: p.label,
                sub: p.orders > 0 ? `${p.orders.toLocaleString("vi-VN")} đơn` : undefined,
                value: p.revenue,
                valueText: formatVND(p.revenue),
                title: `${p.label}: ${formatVND(p.revenue)} (không gồm phí ship)`,
              }))}
            />
          )}
        </div>
      </div>

      <div className="grid gap-4 xl:grid-cols-2">
        {/* Sản phẩm bán chạy */}
        <div className={panelCls}>
          <h3 className="flex items-center gap-2 text-lg font-bold text-orange-50">
            <Package className="size-5 text-orange-400" aria-hidden />
            Sản phẩm bán chạy
          </h3>
          <p className="mt-1 text-left text-sm text-emerald-100/60">
            Xếp theo số lượng bán, kèm doanh thu tiền hàng (không gồm phí ship).
          </p>
          <div className="mt-5">
            {data.topProducts.length === 0 ? (
              <EmptyChart label="Chưa có dữ liệu bán hàng để xếp hạng sản phẩm." />
            ) : (
              <HorizontalBars
                rows={data.topProducts.slice(0, 10).map((p) => ({
                  label: p.name,
                  sub:
                    p.orders > 0
                      ? `${p.orders.toLocaleString("vi-VN")} đơn`
                      : undefined,
                  value: p.quantity > 0 ? p.quantity : p.revenue,
                  valueText: `${p.quantity.toLocaleString("vi-VN")} SP · ${formatVND(p.revenue)}`,
                  title: `${p.name}: ${p.quantity.toLocaleString("vi-VN")} sản phẩm · ${formatVND(p.revenue)}`,
                }))}
              />
            )}
          </div>
        </div>

        {/* Khách VIP mới */}
        <div className={panelCls}>
          <h3 className="flex items-center gap-2 text-lg font-bold text-orange-50">
            <Crown className="size-5 text-orange-400" aria-hidden />
            Khách VIP mới
            {data.vipCount !== null && (
              <span className="ml-1 rounded-full bg-orange-500 px-2.5 py-0.5 text-xs font-black text-emerald-950 tabular-nums">
                {data.vipCount.toLocaleString("vi-VN")}
              </span>
            )}
          </h3>
          <p className="mt-1 text-left text-sm text-emerald-100/60">
            Khách vừa lên hạng VIP theo tích điểm/chi tiêu tiền hàng.
          </p>
          <div className="mt-5">
            {data.vipCustomers.length === 0 ? (
              <EmptyChart
                label={
                  data.vipCount !== null && data.vipCount > 0
                    ? `Có ${data.vipCount.toLocaleString("vi-VN")} khách VIP mới (máy chủ chưa trả danh sách chi tiết).`
                    : "Chưa có khách nào vừa lên hạng VIP."
                }
              />
            ) : (
              <ul className="space-y-2.5">
                {data.vipCustomers.slice(0, 10).map((vip, i) => (
                  <li
                    key={`${vip.name}-${vip.contact}-${i}`}
                    className="flex items-center gap-3 rounded-2xl bg-white/[0.03] px-4 py-3 text-sm"
                  >
                    <span className="min-w-0 flex-1 text-left">
                      <span className="block truncate font-semibold text-emerald-50">
                        {vip.name}
                      </span>
                      <span className="block truncate text-xs text-emerald-100/55 tabular-nums">
                        {[vip.contact, vip.date ? formatDate(vip.date) : ""]
                          .filter(Boolean)
                          .join(" · ") || "—"}
                      </span>
                    </span>
                    <span className="inline-flex shrink-0 items-center justify-center rounded-full bg-orange-500/15 px-2.5 py-1 text-xs font-bold text-orange-300">
                      {vip.tier === "—" ? "VIP" : vip.tier}
                    </span>
                    {vip.spent !== null && (
                      <span className="shrink-0 text-right font-bold whitespace-nowrap text-orange-200 tabular-nums">
                        {formatVND(vip.spent)}
                      </span>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
