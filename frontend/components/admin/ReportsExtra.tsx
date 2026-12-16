"use client";

import { useEffect, useMemo, useState } from "react";
import { Wallet } from "lucide-react";
import { apiFetch, formatVND } from "@/lib/api";
import {
  inventoryCost,
  inventoryQty,
  inventorySalePrice,
  orderFlags,
  perPersonMoney,
  qtyByMonthProduct,
  revenueByYear,
  textOf,
  type Row,
  type StaffMember,
} from "@/lib/adminOps";

const cardCls = "rounded-3xl border border-emerald-400/15 bg-[#0b1f13] p-5";
const headCls =
  "border-b border-emerald-400/15 text-xs tracking-widest text-orange-400 uppercase";

export default function ReportsExtra({
  staff,
  orders,
  inventory,
  purchases,
}: {
  staff: StaffMember[];
  orders: Row[];
  inventory: Row[];
  purchases: Row[] | null;
}) {
  const [apiMoneyBag, setApiMoneyBag] = useState<Row | null>(null);

  // Optional backend Money Bag report; silently absent when not implemented.
  useEffect(() => {
    let cancelled = false;
    const candidates = [
      "/admin/reports/money-bag/",
      "/admin/reports/money_bag/",
      "/admin/money-bag/",
    ];
    (async () => {
      for (const path of candidates) {
        try {
          const data = await apiFetch<Row>(path);
          if (!cancelled && data && typeof data === "object" && !Array.isArray(data)) {
            setApiMoneyBag(data);
          }
          return;
        } catch {
          /* try next candidate / fall back to derived numbers */
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  const people = useMemo(
    () => perPersonMoney(staff, orders, purchases),
    [staff, orders, purchases],
  );
  const moneyBag = useMemo(
    () => ({
      cashHeld: people.reduce((s, p) => s + p.cashHeld, 0),
      fundTransferred: people.reduce((s, p) => s + p.fundTransferred, 0),
      confirmed: orders.filter((o) => orderFlags(o).confirmed).length,
      delivered: orders.filter((o) => orderFlags(o).delivered).length,
    }),
    [people, orders],
  );

  const expected = useMemo(() => {
    let qty = 0;
    let revenue = 0;
    let profit = 0;
    let costValue = 0;
    let pricedRows = 0;
    let profitRows = 0;
    for (const r of inventory) {
      const q = inventoryQty(r);
      qty += q;
      const price = inventorySalePrice(r);
      const cost = inventoryCost(r);
      if (price !== null) {
        pricedRows += 1;
        revenue += q * price;
        if (cost !== null) {
          profitRows += 1;
          profit += q * (price - cost);
          costValue += q * cost;
        }
      }
    }
    return { qty, revenue, profit, costValue, pricedRows, profitRows, rows: inventory.length };
  }, [inventory]);

  const qtyRows = useMemo(() => qtyByMonthProduct(orders).slice(0, 30), [orders]);
  const yearRows = useMemo(() => revenueByYear(orders), [orders]);

  return (
    <div className="mt-10 space-y-10">
      <section aria-label="Money Bag">
        <h3 className="flex items-center gap-2.5 text-2xl font-black tracking-tight text-white uppercase italic">
          <Wallet className="size-6 text-orange-500" aria-hidden /> Money Bag
        </h3>
        <p className="mt-1.5 text-sm text-emerald-100/60">
          {apiMoneyBag
            ? "Số liệu Money Bag từ backend, kèm số tính từ đơn hàng hiện có bên dưới."
            : "Tính từ đơn hàng hiện có: tiền người giữ tiền đang cầm (đã chốt/giao, chưa chuyển quỹ) và tiền đã chuyển quỹ."}
        </p>
        {apiMoneyBag && (
          <div className="mt-4 grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
            {Object.entries(apiMoneyBag)
              .filter(([, v]) => typeof v === "number" || typeof v === "string")
              .slice(0, 8)
              .map(([k, v]) => (
                <div key={k} className={cardCls}>
                  <p className="text-xs font-semibold tracking-widest text-orange-400 uppercase">
                    {k.replaceAll("_", " ")}
                  </p>
                  <p className="mt-2 text-2xl font-black text-white">
                    {typeof v === "number" ? formatVND(v) : textOf(v)}
                  </p>
                </div>
              ))}
          </div>
        )}
        <div className="mt-4 grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          {[
            { label: "Tiền đang giữ (chưa chuyển quỹ)", value: formatVND(moneyBag.cashHeld) },
            { label: "Đã chuyển quỹ", value: formatVND(moneyBag.fundTransferred) },
            { label: "Đơn đã chốt", value: moneyBag.confirmed.toLocaleString("vi-VN") },
            { label: "Đơn đã giao", value: moneyBag.delivered.toLocaleString("vi-VN") },
          ].map((c) => (
            <div key={c.label} className={cardCls}>
              <p className="text-xs font-semibold tracking-widest text-orange-400 uppercase">
                {c.label}
              </p>
              <p className="mt-2 text-2xl font-black text-white">{c.value}</p>
            </div>
          ))}
        </div>
      </section>

      <section aria-label="Tiền theo từng người">
        <h3 className="text-2xl font-black tracking-tight text-white uppercase italic">
          Tiền theo từng người
        </h3>
        <div className="mt-4 overflow-x-auto rounded-3xl border border-emerald-400/15 bg-[#0b1f13]">
          <table className="w-full min-w-[820px] text-left text-sm">
            <thead>
              <tr className={headCls}>
                <th className="px-5 py-4 font-semibold">Nhân viên</th>
                <th className="px-5 py-4 text-right font-semibold">Tiền đang giữ</th>
                <th className="px-5 py-4 text-right font-semibold">Đã chuyển quỹ</th>
                <th className="px-5 py-4 text-right font-semibold">Tiền nhập hàng</th>
                <th className="px-5 py-4 text-right font-semibold">Lợi nhuận</th>
                <th className="px-5 py-4 text-right font-semibold">Đơn giữ tiền</th>
                <th className="px-5 py-4 text-right font-semibold">Đơn đã giao</th>
              </tr>
            </thead>
            <tbody>
              {people.map((p) => (
                <tr key={p.name} className="border-b border-white/5 last:border-0">
                  <td className="px-5 py-4 font-bold text-emerald-50">{p.name}</td>
                  <td className="px-5 py-4 text-right font-bold text-orange-300">
                    {formatVND(p.cashHeld)}
                  </td>
                  <td className="px-5 py-4 text-right text-emerald-100/80">
                    {formatVND(p.fundTransferred)}
                  </td>
                  <td className="px-5 py-4 text-right text-emerald-100/80">
                    {p.purchases === null ? "—" : formatVND(p.purchases)}
                  </td>
                  <td className="px-5 py-4 text-right text-emerald-100/80">
                    {p.profit === null ? "—" : formatVND(p.profit)}
                  </td>
                  <td className="px-5 py-4 text-right text-emerald-100/80">{p.ordersHeld}</td>
                  <td className="px-5 py-4 text-right text-emerald-100/80">{p.ordersDelivered}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <p className="mt-2 text-xs text-emerald-100/45">
          “—” nghĩa là API chưa cung cấp dữ liệu đó (phiếu nhập / lợi nhuận theo đơn), không phải 0.
        </p>
      </section>

      <section aria-label="Doanh thu và lợi nhuận tồn kho dự kiến">
        <h3 className="text-2xl font-black tracking-tight text-white uppercase italic">
          Tồn kho dự kiến bán hết
        </h3>
        <div className="mt-4 grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          {[
            { label: "Tổng tồn (chai/sản phẩm)", value: expected.qty.toLocaleString("vi-VN") },
            {
              label: "Doanh thu dự kiến",
              value: expected.pricedRows ? formatVND(expected.revenue) : "—",
            },
            {
              label: "Lợi nhuận dự kiến",
              value: expected.profitRows ? formatVND(expected.profit) : "—",
            },
            {
              label: "Giá trị vốn tồn",
              value: expected.profitRows ? formatVND(expected.costValue) : "—",
            },
          ].map((c) => (
            <div key={c.label} className={cardCls}>
              <p className="text-xs font-semibold tracking-widest text-orange-400 uppercase">
                {c.label}
              </p>
              <p className="mt-2 text-2xl font-black text-white">{c.value}</p>
            </div>
          ))}
        </div>
        <p className="mt-2 text-xs text-emerald-100/45">
          Tính từ {expected.pricedRows}/{expected.rows} dòng tồn có giá bán
          {expected.profitRows
            ? `, ${expected.profitRows} dòng có cả giá vốn`
            : " (chưa có giá vốn nên chưa tính lợi nhuận)"}
          .
        </p>
      </section>

      <div className="grid gap-10 lg:grid-cols-2">
        <section aria-label="Số lượng bán theo tháng và sản phẩm">
          <h3 className="text-2xl font-black tracking-tight text-white uppercase italic">
            SL bán theo tháng / sản phẩm
          </h3>
          <div className="mt-4 overflow-x-auto rounded-3xl border border-emerald-400/15 bg-[#0b1f13]">
            <table className="w-full min-w-[420px] text-left text-sm">
              <thead>
                <tr className={headCls}>
                  <th className="px-5 py-4 font-semibold">Tháng</th>
                  <th className="px-5 py-4 font-semibold">Sản phẩm</th>
                  <th className="px-5 py-4 text-right font-semibold">Số lượng</th>
                </tr>
              </thead>
              <tbody>
                {qtyRows.length === 0 ? (
                  <tr>
                    <td colSpan={3} className="px-5 py-10 text-center text-emerald-100/55">
                      Chưa có chi tiết sản phẩm trong đơn đã chốt/giao.
                    </td>
                  </tr>
                ) : (
                  qtyRows.map((r) => (
                    <tr key={`${r.month}-${r.product}`} className="border-b border-white/5 last:border-0">
                      <td className="px-5 py-3.5 text-emerald-100/80">{r.month}</td>
                      <td className="px-5 py-3.5 text-emerald-50">{r.product}</td>
                      <td className="px-5 py-3.5 text-right font-bold text-orange-300">
                        {r.qty.toLocaleString("vi-VN")}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </section>

        <section aria-label="Doanh thu theo năm">
          <h3 className="text-2xl font-black tracking-tight text-white uppercase italic">
            Doanh thu theo năm
          </h3>
          <div className="mt-4 overflow-x-auto rounded-3xl border border-emerald-400/15 bg-[#0b1f13]">
            <table className="w-full min-w-[360px] text-left text-sm">
              <thead>
                <tr className={headCls}>
                  <th className="px-5 py-4 font-semibold">Năm</th>
                  <th className="px-5 py-4 text-right font-semibold">Số đơn chốt/giao</th>
                  <th className="px-5 py-4 text-right font-semibold">Doanh thu</th>
                </tr>
              </thead>
              <tbody>
                {yearRows.length === 0 ? (
                  <tr>
                    <td colSpan={3} className="px-5 py-10 text-center text-emerald-100/55">
                      Chưa có đơn đã chốt/giao.
                    </td>
                  </tr>
                ) : (
                  yearRows.map((r) => (
                    <tr key={r.year} className="border-b border-white/5 last:border-0">
                      <td className="px-5 py-3.5 font-bold text-emerald-50">{r.year}</td>
                      <td className="px-5 py-3.5 text-right text-emerald-100/80">{r.orders}</td>
                      <td className="px-5 py-3.5 text-right font-bold text-orange-300">
                        {formatVND(r.revenue)}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </section>
      </div>
    </div>
  );
}
