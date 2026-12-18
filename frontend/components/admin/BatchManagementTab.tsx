"use client";
/** Quản lý đợt / Lô nhập hàng / Phiếu điều chỉnh. */
import { useCallback, useEffect, useState } from "react";
import { CalendarRange, PackagePlus, Scale } from "lucide-react";
import { apiFetch, formatVND, toNumber, unwrapEnvelope } from "@/lib/api";
import { textOf, type Row, type StaffMember } from "@/lib/adminOps";
import { EmptyRow, LoadingRow, Notice, errorText, inputCls, is401, labelCls, parseAmount, primaryBtnCls, smallBtnCls } from "./adminUi";
import { tableWrapCls, tdCls, thCls } from "./listUi";
import { OpsModal } from "./opsUi";

const rows = (v: unknown): Row[] => (Array.isArray(v) ? (v as Row[]) : []);
const obj = (v: unknown): Row => (v && typeof v === "object" && !Array.isArray(v) ? (v as Row) : {});
const date = (v: unknown) => {
  if (!v) return "-";
  const d = new Date(String(v));
  return Number.isNaN(d.getTime()) ? "-" : d.toLocaleDateString("vi-VN");
};

export default function BatchManagementTab({ mode, staff, onUnauthorized, refreshNonce }: {
  mode: "batches" | "lots" | "adjustments";
  staff: StaffMember[]; onUnauthorized: () => void; refreshNonce: number;
}) {
  const [batches, setBatches] = useState<Row[]>([]);
  const [current, setCurrent] = useState("");
  const [lots, setLots] = useState<Row[]>([]);
  const [slips, setSlips] = useState<Row[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const [planned, setPlanned] = useState<Record<string, string>>({});
  const [pay, setPay] = useState<Record<string, string>>({});
  const [selectedLot, setSelectedLot] = useState<string | null>(null);
  const [showAdjustForm, setShowAdjustForm] = useState(false);
  const [form, setForm] = useState({ adjustment_type: "FUND", staff_id: "", warehouse_id: "", product_variant_id: "", amount: "", quantity: "", reason: "", reference_batch_code: "", reference_note: "" });

  const load = useCallback(async () => {
    setError(null);
    try {
      if (mode === "batches") {
        const d = obj(unwrapEnvelope(await apiFetch<unknown>("/admin/batches/")));
        setBatches(rows(d.batches)); setCurrent(textOf(d.current_batch_code));
      } else if (mode === "lots") {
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

  const title = mode === "batches" ? "Quản lý đợt" : mode === "lots" ? "Lô nhập hàng" : "Phiếu điều chỉnh";
  const Icon = mode === "batches" ? CalendarRange : mode === "lots" ? PackagePlus : Scale;
  const hint = mode === "batches"
    ? "Đợt đang mở là đợt hiện tại cho đơn online/đơn tay/nhập hàng. Chỉ chốt khi không còn đơn dở; chốt xong tự mở đợt mới, đợt cũ khóa không sửa được."
    : mode === "lots"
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
      {loading ? <div className="mt-5"><LoadingRow label="Đang tải…" /></div> : mode === "batches" ? (
        <>
          <p className="mt-5 text-sm">Đợt hiện tại: <strong className="text-orange-300">{current || "-"}</strong></p>
          <div className={`${tableWrapCls} mt-4`}>
            <table className="w-full min-w-[900px] text-left text-sm">
              <thead><tr className="border-b border-emerald-400/15 text-xs tracking-widest text-orange-400 uppercase">
                <th className={thCls}>Đợt</th><th className={`${thCls} text-center`}>Trạng thái</th>
                <th className={`${thCls} text-right tabular-nums`}>Đơn</th>
                <th className={`${thCls} text-right tabular-nums`}>Hoàn thành</th>
                <th className={`${thCls} text-right tabular-nums`}>Đơn dở</th>
                <th className={thCls}>Ngày chốt</th>
                <th className={`${thCls} text-right tabular-nums`}>Dự kiến nhập lô mới</th>
                <th className={`${thCls} text-center`}>Thao tác</th>
              </tr></thead>
              <tbody>{batches.map((b) => {
                const code = textOf(b.code); const closed = b.status === "CLOSED";
                return <tr key={code} className="border-b border-white/5 last:border-0">
                  <td className={`${tdCls} font-bold text-emerald-50`}>{code}{b.is_current ? " (hiện tại)" : ""}</td>
                  <td className={`${tdCls} text-center`}><span className={`rounded-full px-3 py-1 text-xs font-bold ${closed ? "bg-white/10 text-emerald-100/60" : "bg-orange-500 text-emerald-950"}`}>{closed ? "Đã chốt sổ" : "Đang mở"}</span></td>
                  <td className={`${tdCls} text-right tabular-nums`}>{toNumber(b.orders_count).toLocaleString("vi-VN")}</td>
                  <td className={`${tdCls} text-right tabular-nums`}>{toNumber(b.completed_orders_count).toLocaleString("vi-VN")}</td>
                  <td className={`${tdCls} text-right tabular-nums font-bold ${toNumber(b.pending_orders_count) ? "text-amber-300" : "text-emerald-300"}`}>{toNumber(b.pending_orders_count).toLocaleString("vi-VN")}</td>
                  <td className={`${tdCls} tabular-nums`}>{date(b.closed_at)}</td>
                  <td className={`${tdCls} text-right tabular-nums`}>
                    {closed ? formatVND(b.planned_restock_amount ?? 0) :
                      <input aria-label={`Dự kiến nhập lô mới đợt ${code}`} inputMode="numeric" placeholder="VD: 7.000.000"
                        value={planned[code] ?? ""} onChange={(e) => setPlanned({ ...planned, [code]: e.target.value })}
                        className="h-10 w-40 rounded-xl border border-emerald-100/20 bg-[#06120b] px-3 text-right tabular-nums" />}
                  </td>
                  <td className={`${tdCls} text-center`}>
                    {!closed && <button type="button" className={smallBtnCls} disabled={toNumber(b.pending_orders_count) > 0}
                      title={toNumber(b.pending_orders_count) > 0 ? "Còn đơn dở, chưa chốt được" : "Chốt sổ đợt này"}
                      onClick={() => void act(() => apiFetch(`/admin/batches/${code}/close/`, { method: "POST", body: JSON.stringify({ planned_restock_amount: parseAmount(planned[code] ?? "") || 0 }) }), `Đã chốt đợt ${code} và mở đợt mới.`)}>Chốt sổ</button>}
                  </td>
                </tr>;
              })}</tbody>
            </table>
          </div>
          <p className="mt-3 text-xs text-emerald-100/50">Nhập số tiền dự kiến nhập lô mới trước khi chốt để hệ thống tạo Lô nhập hàng và bảng nộp tiền từng người. Để 0 nếu chưa nhập lô mới.</p>
        </>
      ) : mode === "lots" ? (
        lots.length === 0 ? <div className="mt-5"><EmptyRow label="Chưa có lô nhập hàng. Chốt một đợt kèm số tiền dự kiến nhập để tạo lô." /></div> :
        <>
        <div className={`${tableWrapCls} mt-5`}><table className="w-full min-w-[900px] text-left text-sm">
          <thead><tr className="border-b border-emerald-400/15 text-xs tracking-widest text-orange-400 uppercase">
            <th className={thCls}>Lô nhập</th><th className={thCls}>Từ đợt</th><th className={`${thCls} text-center`}>Trạng thái</th>
            <th className={`${thCls} text-right tabular-nums`}>Dự kiến nhập</th><th className={`${thCls} text-right tabular-nums`}>Đã gom quỹ</th>
            <th className={`${thCls} text-right tabular-nums`}>Còn thiếu</th><th className={`${thCls} text-right tabular-nums`}>Gom quỹ</th>
            <th className={`${thCls} text-right`}>Thao tác</th></tr></thead>
          <tbody>{lots.map((lot) => { const plannedAmt = toNumber(lot.planned_amount); const pct = plannedAmt ? Math.min(100, Math.round((toNumber(lot.paid_total) / plannedAmt) * 100)) : 0;
            return <tr key={textOf(lot.id)} className="border-b border-white/5 last:border-0">
              <td className={`${tdCls} font-bold text-emerald-50`}>{textOf(lot.code)}</td><td className={tdCls}>{textOf(lot.source_batch_code)}</td>
              <td className={`${tdCls} text-center`}><span className="rounded-full bg-orange-500 px-3 py-1 text-xs font-bold text-emerald-950">{textOf(lot.status)}</span></td>
              <td className={`${tdCls} text-right tabular-nums whitespace-nowrap`}>{formatVND(lot.planned_amount ?? 0)}</td>
              <td className={`${tdCls} text-right tabular-nums whitespace-nowrap`}>{formatVND(lot.paid_total ?? 0)}</td>
              <td className={`${tdCls} text-right tabular-nums whitespace-nowrap`}>{formatVND(lot.shortfall ?? 0)}</td>
              <td className={`${tdCls} text-right tabular-nums`}>{pct}%</td>
              <td className={`${tdCls} text-right`}><button type="button" className={smallBtnCls} onClick={() => setSelectedLot(textOf(lot.id))}>Chi tiết</button></td></tr>; })}</tbody>
        </table></div>
        {lots.filter((lot) => textOf(lot.id) === selectedLot).map((lot) => {
          const plannedAmt = toNumber(lot.planned_amount); const paid = toNumber(lot.paid_total);
          const pct = plannedAmt ? Math.min(100, Math.round((paid / plannedAmt) * 100)) : 0;
          return <OpsModal key={textOf(lot.id)} title={`Lô ${textOf(lot.code)} · từ đợt ${textOf(lot.source_batch_code)}`} subtitle="Quỹ nhập lô mới · Bảng nộp tiền từng người" badge={<span className="rounded-full bg-orange-500 px-3 py-1 text-xs font-bold text-emerald-950">{textOf(lot.status)}</span>} onClose={() => setSelectedLot(null)} maxWidth="max-w-6xl">
            <div className="mt-4 grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
              {[["Dự kiến nhập", lot.planned_amount], ["Đã gom quỹ", lot.paid_total], ["Còn thiếu", lot.shortfall],
                ["Lời rút ra", lot.profit_withdrawal_total], ["Vốn góp thêm", lot.extra_capital_total],
                ["Đã chi nhập hàng", lot.spent_total], ["Ứng thêm / người", lot.advance_per_person]].map(([label, v]) => (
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
