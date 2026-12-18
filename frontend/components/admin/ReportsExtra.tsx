"use client";

/**
 * Reports & Money Bag from server report endpoints (no whole-table loads):
 *   GET /admin/reports/staff-money/       per-person cash/purchases/profit + money_bag
 *   GET /admin/reports/inventory-value/   totals {quantity,cost_value,expected_revenue,expected_profit}
 *   GET /admin/reports/quantity-by-month/ rows for the current year
 *   GET /admin/reports/revenue-by-year/   rows {year,revenue,purchases_total,profit}
 *   GET /admin/reports/money-bag/         {capital,withdrawals,fund_received,balance}
 */

import { useEffect, useState } from "react";
import { RefreshCw, Wallet } from "lucide-react";
import { apiFetch, formatVND, toNumber, unwrapEnvelope } from "@/lib/api";
import { pick, textOf, type Row } from "@/lib/adminOps";
import { EmptyRow, LoadingRow, Notice, errorText, ghostBtnCls, is401 } from "./adminUi";
import { tableWrapCls, tdCls, thCls } from "./listUi";

function asRow(value: unknown): Row {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Row)
    : {};
}

function asRows(value: unknown): Row[] {
  return Array.isArray(value) ? (value as Row[]) : [];
}

type ReportData = {
  staff: Row[];
  moneyBag: Row;
  inventoryTotals: Row;
  quantityRows: Row[];
  quantityYear: string;
  yearRows: Row[];
};

export default function ReportsExtra({
  onUnauthorized,
  refreshNonce,
}: {
  onUnauthorized: () => void;
  refreshNonce: number;
}) {
  const [data, setData] = useState<ReportData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [localNonce, setLocalNonce] = useState(0);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      const [staffRes, inventoryRes, quantityRes, yearRes, moneyBagRes] =
        await Promise.allSettled([
          apiFetch<unknown>("/admin/reports/staff-money/"),
          apiFetch<unknown>("/admin/reports/inventory-value/"),
          apiFetch<unknown>("/admin/reports/quantity-by-month/"),
          apiFetch<unknown>("/admin/reports/revenue-by-year/"),
          apiFetch<unknown>("/admin/reports/money-bag/"),
        ]);
      if (cancelled) return;
      const results = [staffRes, inventoryRes, quantityRes, yearRes, moneyBagRes];
      if (results.some((r) => r.status === "rejected" && is401(r.reason))) {
        return onUnauthorized();
      }
      const value = (r: PromiseSettledResult<unknown>): Row =>
        r.status === "fulfilled" ? asRow(unwrapEnvelope(r.value)) : {};
      const staffMoney = value(staffRes);
      const quantity = value(quantityRes);
      const problems = results
        .filter((r): r is PromiseRejectedResult => r.status === "rejected")
        .map((r) => errorText(r.reason, "lỗi máy chủ"));
      setData({
        staff: asRows(staffMoney.staff),
        moneyBag:
          moneyBagRes.status === "fulfilled"
            ? value(moneyBagRes)
            : asRow(staffMoney.money_bag),
        inventoryTotals: asRow(value(inventoryRes).totals),
        quantityRows: asRows(quantity.rows),
        quantityYear: textOf(quantity.year),
        yearRows: asRows(value(yearRes).rows),
      });
      setError(problems.length ? `Một phần báo cáo chưa tải được: ${problems.join(" · ")}` : null);
      setLoading(false);
    })();
    return () => {
      cancelled = true;
    };
  }, [onUnauthorized, refreshNonce, localNonce]);

  if (loading && !data) return <LoadingRow label="Đang tải báo cáo…" />;

  const totals = data?.inventoryTotals ?? {};
  const moneyBag = data?.moneyBag ?? {};
  const inventoryCards = [
    { label: "Tổng tồn", value: `${toNumber(totals.quantity).toLocaleString("vi-VN")} SP` },
    { label: "Giá trị vốn tồn", value: formatVND(totals.cost_value ?? 0) },
    { label: "Doanh thu dự kiến từ tồn", value: formatVND(totals.expected_revenue ?? 0) },
    { label: "Lời dự kiến từ tồn", value: formatVND(totals.expected_profit ?? 0) },
  ];
  const moneyBagCards = [
    { label: "Vốn Money Bag", value: formatVND(moneyBag.capital ?? 0) },
    { label: "Quỹ đã chuyển về", value: formatVND(moneyBag.fund_received ?? 0) },
    { label: "Đã rút", value: formatVND(moneyBag.withdrawals ?? 0) },
    { label: "Số dư Money Bag", value: formatVND(moneyBag.balance ?? 0) },
  ];

  return (
    <div>
      <div className="flex flex-wrap items-center gap-3">
        <h3 className="flex flex-1 items-center gap-2.5 text-2xl font-black tracking-tight text-white uppercase italic">
          <Wallet className="size-6 text-orange-500" aria-hidden /> Tiền theo người &amp; Money Bag
        </h3>
        <button
          type="button"
          onClick={() => {
            setLoading(true);
            setLocalNonce((n) => n + 1);
          }}
          className={ghostBtnCls}
        >
          <RefreshCw className="size-4" aria-hidden /> Làm mới báo cáo
        </button>
      </div>
      <p className="mt-1 text-sm text-emerald-100/60">
        Số liệu tính trên máy chủ theo từng nhân viên — không tải toàn bộ đơn/tồn về trình duyệt.
      </p>

      {error && (
        <div className="mt-4">
          <Notice kind="error">{error}</Notice>
        </div>
      )}

      <div className="mt-6 grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        {moneyBagCards.map((c) => (
          <div key={c.label} className="rounded-3xl border border-orange-500/30 bg-orange-500/[0.07] p-5">
            <p className="text-xs font-semibold tracking-widest text-orange-400 uppercase">{c.label}</p>
            <p className="mt-2 truncate text-2xl font-black text-white" title={c.value}>{c.value}</p>
          </div>
        ))}
      </div>

      <h4 className="mt-8 text-lg font-bold text-orange-50">Tiền theo từng người</h4>
      {!data || data.staff.length === 0 ? (
        <div className="mt-4">
          <EmptyRow label="Chưa có dữ liệu tiền theo người từ máy chủ." />
        </div>
      ) : (
        <div className={`${tableWrapCls} mt-4`}>
          <table className="w-full min-w-[980px] text-left text-sm">
            <thead>
              <tr className="border-b border-emerald-400/15 text-xs tracking-widest text-orange-400 uppercase">
                <th className={thCls}>Nhân viên</th>
                <th className={`${thCls} text-right tabular-nums`}>Đơn bán / Đã giao</th>
                <th className={`${thCls} text-right tabular-nums`}>Tiền đang giữ</th>
                <th className={`${thCls} text-right tabular-nums`}>Đã chuyển quỹ</th>
                <th className={`${thCls} text-right tabular-nums`}>Tiền nhập hàng</th>
                <th className={`${thCls} text-right tabular-nums`}>Doanh thu bán</th>
                <th className={`${thCls} text-right tabular-nums`}>Lời gộp ước tính</th>
              </tr>
            </thead>
            <tbody>
              {data.staff.map((r) => (
                <tr key={textOf(pick(r, ["staff_id", "staff_code", "full_name"]))} className="border-b border-white/5 last:border-0">
                  <td className={`${tdCls} font-semibold text-emerald-50`}>
                    {textOf(pick(r, ["full_name", "name"]))}
                  </td>
                  <td className={`${tdCls} text-right tabular-nums text-emerald-100/75`}>
                    {toNumber(r.orders_count).toLocaleString("vi-VN")} /{" "}
                    {toNumber(r.delivered_count).toLocaleString("vi-VN")}
                  </td>
                  <td className={`${tdCls} text-right tabular-nums font-bold whitespace-nowrap text-orange-200`}>
                    {formatVND(r.cash_held ?? 0)}
                    <span className="block text-xs font-normal text-emerald-100/55">
                      {toNumber(r.cash_held_orders_count).toLocaleString("vi-VN")} đơn
                    </span>
                  </td>
                  <td className={`${tdCls} text-right tabular-nums whitespace-nowrap text-emerald-100/80`}>
                    {formatVND(r.cash_remitted ?? 0)}
                  </td>
                  <td className={`${tdCls} text-right tabular-nums whitespace-nowrap text-emerald-100/80`}>
                    {formatVND(r.purchases_total ?? 0)}
                  </td>
                  <td className={`${tdCls} text-right tabular-nums whitespace-nowrap text-emerald-100/80`}>
                    {formatVND(r.sales_revenue ?? 0)}
                  </td>
                  <td className={`${tdCls} text-right tabular-nums font-bold whitespace-nowrap text-emerald-300`}>
                    {formatVND(r.estimated_gross_profit ?? 0)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <h4 className="mt-8 text-lg font-bold text-orange-50">Giá trị tồn kho</h4>
      <div className="mt-4 grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        {inventoryCards.map((c) => (
          <div key={c.label} className="rounded-3xl border border-emerald-400/15 bg-[#0b1f13] p-5">
            <p className="text-xs font-semibold tracking-widest text-orange-400 uppercase">{c.label}</p>
            <p className="mt-2 truncate text-2xl font-black text-white" title={c.value}>{c.value}</p>
          </div>
        ))}
      </div>

      <div className="mt-8 grid gap-6 xl:grid-cols-2">
        <div>
          <h4 className="text-lg font-bold text-orange-50">
            Số lượng bán theo tháng{data?.quantityYear && data.quantityYear !== "—" ? ` (${data.quantityYear})` : ""}
          </h4>
          {!data || data.quantityRows.length === 0 ? (
            <div className="mt-4">
              <EmptyRow label="Chưa có dữ liệu bán theo tháng." />
            </div>
          ) : (
            <div className={`${tableWrapCls} mt-4 max-h-96 overflow-y-auto`}>
              <table className="w-full min-w-[520px] text-left text-sm">
                <thead>
                  <tr className="border-b border-emerald-400/15 text-xs tracking-widest text-orange-400 uppercase">
                    <th className={thCls}>Tháng</th>
                    <th className={thCls}>Sản phẩm</th>
                    <th className={`${thCls} text-right tabular-nums`}>Số lượng</th>
                    <th className={`${thCls} text-right tabular-nums`}>Doanh thu</th>
                  </tr>
                </thead>
                <tbody>
                  {data.quantityRows.map((r, i) => (
                    <tr key={`${textOf(r.month)}-${textOf(r.product_variant_id)}-${i}`} className="border-b border-white/5 last:border-0">
                      <td className={`${tdCls} whitespace-nowrap text-emerald-100/75`}>
                        Tháng {textOf(r.month)}
                      </td>
                      <td className={`${tdCls} text-emerald-50`}>
                        {textOf(pick(r, ["product_name", "sku"]))}
                      </td>
                      <td className={`${tdCls} text-right tabular-nums font-bold text-orange-200`}>
                        {toNumber(r.quantity_sold).toLocaleString("vi-VN")}
                      </td>
                      <td className={`${tdCls} text-right tabular-nums whitespace-nowrap text-emerald-100/80`}>
                        {formatVND(r.revenue ?? 0)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>

        <div>
          <h4 className="text-lg font-bold text-orange-50">Doanh thu theo năm</h4>
          {!data || data.yearRows.length === 0 ? (
            <div className="mt-4">
              <EmptyRow label="Chưa có dữ liệu doanh thu theo năm." />
            </div>
          ) : (
            <div className={`${tableWrapCls} mt-4`}>
              <table className="w-full min-w-[520px] text-left text-sm">
                <thead>
                  <tr className="border-b border-emerald-400/15 text-xs tracking-widest text-orange-400 uppercase">
                    <th className={thCls}>Năm</th>
                    <th className={`${thCls} text-right tabular-nums`}>Đơn</th>
                    <th className={`${thCls} text-right tabular-nums`}>Doanh thu</th>
                    <th className={`${thCls} text-right tabular-nums`}>Nhập hàng</th>
                    <th className={`${thCls} text-right tabular-nums`}>Tiền lời</th>
                  </tr>
                </thead>
                <tbody>
                  {data.yearRows.map((r) => (
                    <tr key={textOf(r.year)} className="border-b border-white/5 last:border-0">
                      <td className={`${tdCls} font-semibold text-emerald-50`}>{textOf(r.year)}</td>
                      <td className={`${tdCls} text-right tabular-nums text-emerald-100/75`}>
                        {toNumber(r.orders_count).toLocaleString("vi-VN")}
                      </td>
                      <td className={`${tdCls} text-right tabular-nums whitespace-nowrap text-emerald-100/80`}>
                        {formatVND(r.revenue ?? 0)}
                      </td>
                      <td className={`${tdCls} text-right tabular-nums whitespace-nowrap text-emerald-100/80`}>
                        {formatVND(r.purchases_total ?? 0)}
                      </td>
                      <td className={`${tdCls} text-right tabular-nums font-bold whitespace-nowrap text-emerald-300`}>
                        {formatVND(r.profit ?? 0)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
