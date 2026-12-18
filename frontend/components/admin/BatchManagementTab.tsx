"use client";
/** Lô nhập hàng / Phiếu điều chỉnh. (Đợt & Tính tiền: BatchMoneyTab.) */
import { useCallback, useEffect, useState } from "react";
import { PackagePlus, Scale } from "lucide-react";
import { apiFetch, formatVND, toNumber, unwrapEnvelope } from "@/lib/api";
import { textOf, type Row, type StaffMember } from "@/lib/adminOps";
import { EmptyRow, LoadingRow, Notice, errorText, inputCls, is401, labelCls, parseAmount, primaryBtnCls, smallBtnCls } from "./adminUi";
import { tableWrapCls, tdCls, thCls } from "./listUi";
import { OpsModal } from "./opsUi";

const rows = (v: unknown): Row[] => (Array.isArray(v) ? (v as Row[]) : []);
const date = (v: unknown) => {
  if (!v) return "-";
  const d = new Date(String(v));
  return Number.isNaN(d.getTime()) ? "-" : `${String(d.getDate()).padStart(2, "0")}/${String(d.getMonth() + 1).padStart(2, "0")}/${d.getFullYear()}`;
};

export default function BatchManagementTab({ mode, staff, onUnauthorized, refreshNonce }: {
  mode: "lots" | "adjustments";
  staff: StaffMember[]; onUnauthorized: () => void; refreshNonce: number;
}) {
  const [lots, setLots] = useState<Row[]>([]);
  const [slips, setSlips] = useState<Row[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const [pay, setPay] = useState<Record<string, string>>({});
  const [selectedLot, setSelectedLot] = useState<string | null>(null);
  const [showAdjustForm, setShowAdjustForm] = useState(false);
  const [form, setForm] = useState({ adjustment_type: "FUND", staff_id: "", warehouse_id: "", product_variant_id: "", amount: "", quantity: "", reason: "", reference_batch_code: "", reference_note: "" });

  const load = useCallback(async () => {
    setError(null);
    try {
      if (mode === "lots") {
        setLots(rows(unwrapEnvelope(await apiFetch<unknown>("/admin/restock-lots/"))));
      } else {
        setSlips(rows(unwrapEnvelope(await apiFetch<unknown>("/admin/adjustment-slips/"))));
      }
    } catch (err) {
      if (is401(err)) return onUnauthorized();
      setError(errorText(err, "Không tải được dữ liệu."));
    } finally { setLoading(false); }
  }, [mode, onUnauthorized]);

  useEffect(() => {
    let cancelled = false;
    (async () => { if (!cancelled) await load(); })();
    return () => { cancelled = true; };
  }, [load, refreshNonce]);

  const act = async (fn: () => Promise<unknown>, ok: string) => {
    setError(null); setMsg(null);
    try { await fn(); setMsg(ok); await load(); }
    catch (err) { if (is401(err)) return onUnauthorized(); setError(errorText(err, "Thao tác thất bại.")); }
  };

  const title = mode === "lots" ? "Lô nhập hàng" : "Phiếu điều chỉnh";
  const Icon = mode === "lots" ? PackagePlus : Scale;
  const hint = mode === "lots"
      ? "Quỹ nhập lô mới tách khỏi đợt bán, không cần mã NR. Thiếu quỹ thì phần ứng thêm chia đều 3 người; lời rút và vốn góp thêm hiện riêng."
      : "Sai sót/trả hàng của đợt đã chốt ghi phiếu vào đợt hiện tại: điều chỉnh quỹ, tồn kho hoặc trả hàng, kèm lý do bắt buộc.";

  return (
    <section>
      <h2 className="flex items-center gap-2.5 text-2xl font-black tracking-tight text-white uppercase italic">
        <Icon className="size-6 text-orange-500" aria-hidden />{title}
      </h2>
      <p className="mt-1 max-w-prose text-sm text-emerald-100/60">{hint}</p>
      <div className="mt-4 space-y-3">
        {error && <Notice kind="error">{error}</Notice>}
        {msg && <Notice kind="success">{msg}</Notice>}
      </div>
      {loading ? <div className="mt-5"><LoadingRow label="Đang tải…" /></div> : mode === "lots" ? (
        lots.length === 0 ? <div className="mt-5"><EmptyRow label="Chưa có lô nhập hàng. Chốt một đợt kèm số tiền dự kiến nhập để tạo lô." /></div> :
        <>
        <div className={`${tableWrapCls} mt-5`}><table className="w-full min-w-[900px] text-left text-sm">
          <thead><tr className="border-b border-emerald-400/15 text-xs tracking-widest text-orange-400 uppercase">
            <th className={thCls}>Lô nhập</th><th className={thCls}>Từ đợt</th><th className={`${thCls} text-center`}>Trạng thái</th>
            <th className={`${thCls} text-right tabular-nums`}>Dự kiến nhập</th><th className={`${thCls} text-right tabular-nums`}>Đã gom quỹ</th>
            <th className={`${thCls} text-right tabular-nums`}>Còn thiếu quỹ</th><th className={`${thCls} text-right tabular-nums`}>Gom quỹ</th>
            <th className={`${thCls} text-right tabular-nums`}>Đã mua</th><th className={`${thCls} text-right tabular-nums`}>Còn lại</th>
            <th className={`${thCls} text-right tabular-nums`}>Số phiếu</th>
            <th className={`${thCls} text-center`}>Thao tác</th></tr></thead>
          <tbody>{lots.map((lot) => { const plannedAmt = toNumber(lot.planned_amount); const pct = plannedAmt ? Math.min(100, Math.round((toNumber(lot.paid_total) / plannedAmt) * 100)) : 0;
            return <tr key={textOf(lot.id)} className="border-b border-white/5 last:border-0">
              <td className={`${tdCls} font-bold text-emerald-50`}>{textOf(lot.code)}</td><td className={tdCls}>{textOf(lot.source_batch_code)}</td>
              <td className={`${tdCls} text-center`}><span className="rounded-full bg-orange-500 px-3 py-1 text-xs font-bold text-emerald-950">{textOf(lot.status)}</span></td>
              <td className={`${tdCls} text-right tabular-nums whitespace-nowrap`}>{formatVND(lot.planned_amount ?? 0)}</td>
              <td className={`${tdCls} text-right tabular-nums whitespace-nowrap`}>{formatVND(lot.paid_total ?? 0)}</td>
              <td className={`${tdCls} text-right tabular-nums whitespace-nowrap`}>{formatVND(lot.shortfall ?? 0)}</td>
              <td className={`${tdCls} text-right tabular-nums`}>{pct}%</td>
              <td className={`${tdCls} text-right tabular-nums whitespace-nowrap`}>{formatVND(lot.purchased_amount ?? lot.spent_total ?? 0)}</td>
              <td className={`${tdCls} text-right tabular-nums whitespace-nowrap font-bold ${toNumber(lot.remaining_amount) < 0 ? "text-red-300" : "text-emerald-300"}`}>{formatVND(lot.remaining_amount ?? 0)}</td>
              <td className={`${tdCls} text-right tabular-nums`}>{toNumber(lot.purchases_count).toLocaleString("vi-VN")}</td>
              <td className={`${tdCls} text-center`}><button type="button" className={smallBtnCls} onClick={() => setSelectedLot(textOf(lot.id))}>Chi tiết</button></td></tr>; })}</tbody>
        </table></div>
        {lots.filter((lot) => textOf(lot.id) === selectedLot).map((lot) => {
          const plannedAmt = toNumber(lot.planned_amount); const paid = toNumber(lot.paid_total);
          const pct = plannedAmt ? Math.min(100, Math.round((paid / plannedAmt) * 100)) : 0;
          return <OpsModal key={textOf(lot.id)} title={`Lô ${textOf(lot.code)} · từ đợt ${textOf(lot.source_batch_code)}`} subtitle="Quỹ nhập lô mới · Bảng nộp tiền từng người" badge={<span className="rounded-full bg-orange-500 px-3 py-1 text-xs font-bold text-emerald-950">{textOf(lot.status)}</span>} onClose={() => setSelectedLot(null)} maxWidth="max-w-6xl">
            <div className="mt-4 grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
              {[["Dự kiến nhập", lot.planned_amount], ["Đã gom quỹ", lot.paid_total], ["Còn thiếu quỹ", lot.shortfall],
                ["Lời rút ra", lot.profit_withdrawal_total], ["Vốn góp thêm", lot.extra_capital_total],
                ["Đã mua (các phiếu)", lot.purchased_amount ?? lot.spent_total],
                ["Còn lại so với dự kiến", lot.remaining_amount],
                ["Ứng thêm / người", lot.advance_per_person]].map(([label, v]) => (
                <div key={String(label)} className="rounded-2xl border border-emerald-400/15 bg-black/25 p-4">
                  <p className="text-xs font-semibold tracking-widest text-orange-400 uppercase">{String(label)}</p>
                  <p className="mt-1 text-right text-xl font-black tabular-nums text-white">{formatVND(v ?? 0)}</p>
                </div>))}
            </div>
            <div className="mt-4 h-3 overflow-hidden rounded-full bg-white/10" role="progressbar" aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100}>
              <div className="h-full bg-orange-500" style={{ width: `${pct}%` }} />
            </div>
            <p className="mt-1 text-right text-xs tabular-nums text-emerald-100/60">Gom quỹ {pct}%</p>
            <div className={`${tableWrapCls} mt-4`}>
              <table className="w-full min-w-[900px] text-left text-sm">
                <thead><tr className="border-b border-emerald-400/15 text-xs tracking-widest text-orange-400 uppercase">
                  <th className={thCls}>Người</th><th className={`${thCls} text-right tabular-nums`}>Đang cầm</th>
                  <th className={`${thCls} text-right tabular-nums`}>Lời được rút</th><th className={`${thCls} text-right tabular-nums`}>Vốn góp thêm</th>
                  <th className={`${thCls} text-right tabular-nums`}>Cần nộp</th><th className={`${thCls} text-right tabular-nums`}>Đã nộp</th>
                  <th className={`${thCls} text-right tabular-nums`}>Còn lại</th><th className={`${thCls} text-right tabular-nums`}>Ứng thêm</th>
                  <th className={`${thCls} text-center`}>Ghi nộp</th>
                </tr></thead>
                <tbody>{rows(lot.contributions).map((c) => {
                  const id = textOf(c.id);
                  return <tr key={id} className="border-b border-white/5 last:border-0">
                    <td className={`${tdCls} font-semibold text-emerald-50`}>{textOf(c.staff_name)}</td>
                    {[c.money_held, c.profit_withdrawal, c.extra_capital, c.amount_due, c.amount_paid, c.remaining, c.advance_due].map((v, i) =>
                      <td key={i} className={`${tdCls} text-right tabular-nums whitespace-nowrap`}>{formatVND(v ?? 0)}</td>)}
                    <td className={`${tdCls} text-center`}><span className="flex justify-center gap-2">
                      <input aria-label={`Số tiền nộp thêm ${textOf(c.staff_name)}`} inputMode="numeric" placeholder="Số tiền"
                        value={pay[id] ?? ""} onChange={(e) => setPay({ ...pay, [id]: e.target.value })}
                        className="h-10 w-32 rounded-xl border border-emerald-100/20 bg-[#06120b] px-3 text-right tabular-nums" />
                      <button type="button" className={smallBtnCls} onClick={() => void act(
                        () => apiFetch(`/admin/restock-contributions/${id}/`, { method: "PATCH", body: JSON.stringify({ add_paid: parseAmount(pay[id] ?? "") || 0 }) }),
                        "Đã ghi nộp tiền vào quỹ lô nhập.")}>Nộp</button>
                    </span></td>
                  </tr>;
                })}</tbody>
              </table>
            </div>
            <h4 className="mt-6 text-base font-bold text-orange-50">
              Phiếu nhập của lô này ({toNumber(lot.purchases_count).toLocaleString("vi-VN")} phiếu)
            </h4>
            {rows(lot.purchases).length === 0 ? (
              <p className="mt-2 text-sm text-emerald-100/60">Chưa có phiếu nhập nào gắn lô này. Tạo ở menu Nhập hàng và chọn lô.</p>
            ) : (
              <div className={`${tableWrapCls} mt-3`}>
                <table className="w-full min-w-[760px] text-left text-sm">
                  <thead><tr className="border-b border-emerald-400/15 text-xs tracking-widest text-orange-400 uppercase">
                    <th className={thCls}>Phiếu</th><th className={thCls}>Ngày nhập</th>
                    <th className={thCls}>Nhà cung cấp</th><th className={thCls}>Kho</th>
                    <th className={`${thCls} text-center`}>Trạng thái</th>
                    <th className={`${thCls} text-right tabular-nums`}>Tổng phiếu</th>
                  </tr></thead>
                  <tbody>{rows(lot.purchases).map((p) => (
                    <tr key={textOf(p.id)} className="border-b border-white/5 last:border-0">
                      <td className={`${tdCls} font-semibold text-emerald-50`}>{textOf(p.purchase_no)}</td>
                      <td className={`${tdCls} tabular-nums whitespace-nowrap`}>{date(p.purchase_date)}</td>
                      <td className={tdCls}>{textOf(p.supplier_name)}</td>
                      <td className={tdCls}>{textOf(p.warehouse_name)}</td>
                      <td className={`${tdCls} text-center`}><span className="rounded-full bg-white/10 px-3 py-1 text-xs font-bold text-emerald-100/80">{textOf(p.status_code)}</span></td>
                      <td className={`${tdCls} text-right tabular-nums whitespace-nowrap font-semibold text-orange-200`}>{formatVND(p.total_amount ?? 0)}</td>
                    </tr>))}
                  </tbody>
                </table>
              </div>
            )}
            <p className="mt-2 text-xs text-emerald-100/50">Xem/sửa từng phiếu ở menu Nhập hàng, lọc theo lô {textOf(lot.code)}.</p>
            <div className="mt-4 flex flex-wrap justify-end gap-3">
              <button type="button" className={smallBtnCls} onClick={() => void act(
                () => apiFetch(`/admin/restock-lots/${textOf(lot.id)}/advance/`, { method: "POST", body: "{}" }),
                "Đã chia đều phần ứng thêm cho cả 3 người.")}>Chia đều phần ứng thêm</button>
            </div>
            <p className="mt-2 text-right text-xs text-emerald-100/50">Tạo phiếu ở Nhập hàng và chọn lô này để tiền nhập không tính vào đợt bán.</p>
          </OpsModal>;
        })}</>
      ) : (
        <>
          <div className="mt-5 flex justify-end"><button type="button" className={primaryBtnCls} onClick={() => setShowAdjustForm(true)}>Tạo phiếu điều chỉnh</button></div>
          {showAdjustForm && <OpsModal title="Tạo phiếu điều chỉnh" subtitle="Ghi vào đợt hiện tại · Lý do bắt buộc" onClose={() => setShowAdjustForm(false)} maxWidth="max-w-4xl">
          <form onSubmit={(e) => { e.preventDefault(); void act(
            () => apiFetch("/admin/adjustment-slips/", { method: "POST", body: JSON.stringify({
              adjustment_type: form.adjustment_type,
              staff_id: form.staff_id ? Number(form.staff_id) : null,
              warehouse_id: form.warehouse_id ? Number(form.warehouse_id) : null,
              product_variant_id: form.product_variant_id ? Number(form.product_variant_id) : null,
              amount: parseAmount(form.amount) ?? 0,
              quantity: Number(form.quantity || 0),
              reason: form.reason, reference_batch_code: form.reference_batch_code,
              reference_note: form.reference_note }) }),
            "Đã ghi phiếu điều chỉnh vào đợt hiện tại.").then(() => setShowAdjustForm(false)); }}>
            <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
              <label className={labelCls}>Loại điều chỉnh
                <select value={form.adjustment_type} onChange={(e) => setForm({ ...form, adjustment_type: e.target.value })} className={`${inputCls} mt-1.5`}>
                  <option value="FUND">Điều chỉnh quỹ</option><option value="STOCK">Điều chỉnh tồn</option><option value="RETURN">Trả hàng</option>
                </select></label>
              <label className={labelCls}>Người liên quan
                <select value={form.staff_id} onChange={(e) => setForm({ ...form, staff_id: e.target.value })} className={`${inputCls} mt-1.5`}>
                  <option value="">— Chọn người —</option>
                  {staff.filter((s) => s.id !== null).map((s) => <option key={s.id} value={s.id ?? ""}>{s.name}</option>)}
                </select></label>
              <label className={labelCls}>Số tiền (dương: quỹ bù, âm: nộp thêm)
                <input value={form.amount} onChange={(e) => setForm({ ...form, amount: e.target.value })} inputMode="numeric" placeholder="VD: -500.000" className={`${inputCls} mt-1.5 text-right tabular-nums`} /></label>
              <label className={labelCls}>Mã kho (ID, khi chỉnh tồn)
                <input value={form.warehouse_id} onChange={(e) => setForm({ ...form, warehouse_id: e.target.value })} inputMode="numeric" className={`${inputCls} mt-1.5`} /></label>
              <label className={labelCls}>Mã biến thể (ID, khi chỉnh tồn)
                <input value={form.product_variant_id} onChange={(e) => setForm({ ...form, product_variant_id: e.target.value })} inputMode="numeric" className={`${inputCls} mt-1.5`} /></label>
              <label className={labelCls}>Số lượng tồn (+/-)
                <input value={form.quantity} onChange={(e) => setForm({ ...form, quantity: e.target.value })} inputMode="numeric" placeholder="VD: 2 hoặc -1" className={`${inputCls} mt-1.5 text-right tabular-nums`} /></label>
              <label className={labelCls}>Đợt gốc (đã chốt)
                <input value={form.reference_batch_code} onChange={(e) => setForm({ ...form, reference_batch_code: e.target.value })} className={`${inputCls} mt-1.5`} /></label>
              <label className={`${labelCls} sm:col-span-2`}>Lý do *
                <input required value={form.reason} onChange={(e) => setForm({ ...form, reason: e.target.value })} placeholder="VD: Khách trả 1 chai đợt trước" className={`${inputCls} mt-1.5`} /></label>
            </div>
            <div className="mt-4 flex justify-end gap-3"><button type="button" className={smallBtnCls} onClick={() => setShowAdjustForm(false)}>Hủy</button><button type="submit" className={primaryBtnCls}>Ghi phiếu điều chỉnh</button></div>
          </form></OpsModal>}
          {slips.length === 0 ? <div className="mt-5"><EmptyRow label="Chưa có phiếu điều chỉnh." /></div> : (
            <div className={`${tableWrapCls} mt-5`}>
              <table className="w-full min-w-[900px] text-left text-sm">
                <thead><tr className="border-b border-emerald-400/15 text-xs tracking-widest text-orange-400 uppercase">
                  <th className={thCls}>Phiếu</th><th className={thCls}>Đợt ghi</th><th className={`${thCls} text-center`}>Loại</th>
                  <th className={thCls}>Người</th><th className={`${thCls} text-right tabular-nums`}>Số tiền</th>
                  <th className={`${thCls} text-right tabular-nums`}>Số lượng</th><th className={thCls}>Lý do</th><th className={thCls}>Ngày</th>
                </tr></thead>
                <tbody>{slips.map((s) => <tr key={textOf(s.id)} className="border-b border-white/5 last:border-0">
                  <td className={`${tdCls} font-semibold text-emerald-50`}>{textOf(s.code)}</td>
                  <td className={tdCls}>{textOf(s.batch_code)}</td>
                  <td className={`${tdCls} text-center`}>{textOf(s.adjustment_type)}</td>
                  <td className={tdCls}>{textOf(s.staff_name)}</td>
                  <td className={`${tdCls} text-right tabular-nums whitespace-nowrap`}>{formatVND(s.amount ?? 0)}</td>
                  <td className={`${tdCls} text-right tabular-nums`}>{toNumber(s.quantity).toLocaleString("vi-VN")}</td>
                  <td className={tdCls}>{textOf(s.reason)}</td>
                  <td className={`${tdCls} tabular-nums`}>{date(s.created_at)}</td>
                </tr>)}</tbody>
              </table>
            </div>)}
        </>
      )}
    </section>
  );
}
