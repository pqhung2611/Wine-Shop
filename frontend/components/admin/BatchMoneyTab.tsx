"use client";

/**
 * Đợt & Tính tiền (merged Quản lý đợt + Tính tiền mỗi đợt):
 * batch list -> batch detail with settlement (BatchSettlementTab
 * embedded), planned restock amount entered BEFORE closing with a
 * live preview (profit withdrawal / extra capital / per-person
 * contribution), and a planned-by-item estimator priced at the
 * latest purchase cost that fills the planned amount (still
 * manually editable afterwards). Closing uses that amount and
 * creates the restock lot.
 * UIUX: text/date left (DD/MM/YYYY), money/qty right + tabular-nums,
 * badges/actions center, th alignment matches td, spacing 4/8.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { CalendarRange, LoaderCircle, Plus, Trash2 } from "lucide-react";
import { apiFetch, formatDate, formatVND, toNumber, unwrapEnvelope } from "@/lib/api";
import { textOf, type Row, type StaffMember } from "@/lib/adminOps";
import {
  EmptyRow, LoadingRow, Notice, errorText, ghostBtnCls, inputCls, is401,
  labelCls, panelCls, parseAmount, primaryBtnCls, smallBtnCls,
} from "./adminUi";
import { centerTdCls, centerThCls, numTdCls, numThCls, tableWrapCls, tdCls, thCls } from "./listUi";
import BatchSettlementTab from "./BatchSettlementTab";
import VariantPicker from "./VariantPicker";

const rows = (v: unknown): Row[] => (Array.isArray(v) ? (v as Row[]) : []);
const obj = (v: unknown): Row =>
  v && typeof v === "object" && !Array.isArray(v) ? (v as Row) : {};

type PlanLine = { key: string; variantId: string; label: string; quantity: string };
let lineSeq = 0;
const newLine = (): PlanLine => ({ key: `p${++lineSeq}`, variantId: "", label: "", quantity: "1" });

export default function BatchMoneyTab({ staff, onUnauthorized, refreshNonce }: {
  staff: StaffMember[]; onUnauthorized: () => void; refreshNonce: number;
}) {
  const [batches, setBatches] = useState<Row[]>([]);
  const [current, setCurrent] = useState("");
  const [selected, setSelected] = useState("");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);

  const [planned, setPlanned] = useState("");
  const [manualPlanned, setManualPlanned] = useState(false);
  const [lines, setLines] = useState<PlanLine[]>([newLine()]);
  const [preview, setPreview] = useState<Row | null>(null);
  const [previewLoading, setPreviewLoading] = useState(false);
  const [acting, setActing] = useState<string | null>(null);
  const plannedForBatch = useRef("");

  const load = useCallback(async () => {
    setError(null);
    try {
      const d = obj(unwrapEnvelope(await apiFetch<unknown>("/admin/batches/")));
      const list = rows(d.batches);
      setBatches(list);
      const cur = textOf(d.current_batch_code);
      setCurrent(cur);
      setSelected((prev) => {
        const next = prev && list.some((b) => textOf(b.code) === prev)
          ? prev
          : cur || (list[0] ? textOf(list[0].code) : "");
        if (next && plannedForBatch.current !== next) {
          plannedForBatch.current = next;
          const row = list.find((b) => textOf(b.code) === next);
          const saved = row?.planned_restock_amount;
          setPlanned(saved === null || saved === undefined
            ? "" : String(toNumber(saved)));
          setManualPlanned(saved !== null && saved !== undefined);
          setLines([newLine()]);
          setPreview(null);
        }
        return next;
      });
    } catch (err) {
      if (is401(err)) return onUnauthorized();
      setError(errorText(err, "Không tải được danh sách đợt."));
    } finally { setLoading(false); }
  }, [onUnauthorized]);

  useEffect(() => {
    let cancelled = false;
    (async () => { if (!cancelled) await load(); })();
    return () => { cancelled = true; };
  }, [load, refreshNonce]);

  const batch = useMemo(
    () => batches.find((b) => textOf(b.code) === selected) ?? null,
    [batches, selected],
  );
  const closed = batch?.status === "CLOSED";
  const pending = toNumber(batch?.pending_orders_count);

  const planItems = useMemo(
    () => lines
      .filter((l) => l.variantId && (parseAmount(l.quantity) ?? 0) > 0)
      .map((l) => ({
        product_variant_id: Number(l.variantId),
        quantity: parseAmount(l.quantity) ?? 0,
      })),
    [lines],
  );
  const plannedAmount = parseAmount(planned) ?? 0;

  // Live preview (debounced): settlement pool, withdrawal/extra and
  // per-person contributions for the amount currently typed, plus
  // latest-cost pricing for the planned item lines.
  useEffect(() => {
    if (!selected || closed) return;
    let cancelled = false;
    const t = window.setTimeout(() => {
      setPreviewLoading(true);
      apiFetch<unknown>(`/admin/batches/${selected}/restock-preview/`, {
        method: "POST",
        body: JSON.stringify({
          planned_restock_amount: plannedAmount,
          items: planItems,
        }),
      })
        .then((res) => {
          if (cancelled) return;
          const d = obj(unwrapEnvelope(res));
          setPreview(d);
          // Estimate fills the planned field until edited by hand.
          if (!manualPlanned && planItems.length > 0) {
            setPlanned(String(toNumber(d.estimate_total)));
          }
        })
        .catch((err: unknown) => {
          if (!cancelled && is401(err)) onUnauthorized();
        })
        .finally(() => { if (!cancelled) setPreviewLoading(false); });
    }, 400);
    return () => { cancelled = true; window.clearTimeout(t); };
    // plannedAmount/manualPlanned intentionally read at fire time via
    // the values captured for this selection+items+amount combo.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selected, closed, planItems, plannedAmount, onUnauthorized]);

  const estimateByVariant = useMemo(() => {
    const map = new Map<string, Row>();
    for (const item of rows(preview?.estimate_items)) {
      map.set(String(item.product_variant_id), item);
    }
    return map;
  }, [preview]);
  const estimateTotal = toNumber(preview?.estimate_total);

  const act = async (kind: string, fn: () => Promise<unknown>, ok: string) => {
    setError(null); setMsg(null); setActing(kind);
    try { await fn(); setMsg(ok); plannedForBatch.current = ""; await load(); }
    catch (err) {
      if (is401(err)) return onUnauthorized();
      setError(errorText(err, "Thao tác thất bại."));
    } finally { setActing(null); }
  };

  const savePlanned = () => void act("save",
    () => apiFetch(`/admin/batches/${selected}/planned/`, {
      method: "PATCH",
      body: JSON.stringify({ planned_restock_amount: plannedAmount }),
    }),
    `Đã lưu dự kiến nhập lô mới cho đợt ${selected}. Chốt sổ sẽ dùng số này.`);

  const closeBatch = () => {
    if (!window.confirm(
      `Chốt sổ đợt ${selected} với dự kiến nhập lô mới ${formatVND(plannedAmount)}? ` +
      "Đợt cũ sẽ khóa, hệ thống mở đợt mới và tạo lô nhập hàng."))
      return;
    void act("close",
      () => apiFetch(`/admin/batches/${selected}/close/`, {
        method: "POST",
        body: JSON.stringify({ planned_restock_amount: plannedAmount }),
      }),
      `Đã chốt đợt ${selected}, mở đợt mới. Xem quỹ lô ở menu Lô nhập hàng.`);
  };

  const previewCards: [string, unknown][] = preview ? [
    ["Quỹ đợt (lợi nhuận)", preview.pool_amount],
    ["Dự kiến nhập lô mới", preview.planned_restock_amount],
    ["Lời rút ra", preview.profit_withdrawal_total],
    ["Vốn góp thêm", preview.extra_capital_total],
  ] : [];

  return (
    <section>
      <h2 className="flex items-center gap-2.5 text-2xl font-black tracking-tight text-white uppercase italic">
        <CalendarRange className="size-6 text-orange-500" aria-hidden />
        Đợt &amp; Tính tiền
      </h2>
      <p className="mt-1 max-w-prose text-sm text-emerald-100/60">
        Chọn một đợt để xem tính tiền, nhập dự kiến nhập lô mới (theo món hoặc
        số tiền) và xem trước lời rút / vốn góp thêm / tiền nộp từng người
        trước khi chốt sổ. Chỉ chốt khi không còn đơn dở; chốt xong tự mở đợt
        mới, đợt cũ khóa không sửa được.
      </p>
      <div className="mt-4 space-y-3">
        {error && <Notice kind="error">{error}</Notice>}
        {msg && <Notice kind="success">{msg}</Notice>}
      </div>

      {loading ? (
        <div className="mt-5"><LoadingRow label="Đang tải danh sách đợt…" /></div>
      ) : batches.length === 0 ? (
        <div className="mt-5"><EmptyRow label="Chưa có đợt nào." /></div>
      ) : (
        <>
          <p className="mt-5 text-sm">
            Đợt hiện tại: <strong className="text-orange-300">{current || "-"}</strong>
          </p>
          <div className={`${tableWrapCls} mt-4`}>
            <table className="w-full min-w-[900px] text-left text-sm">
              <thead><tr className="border-b border-emerald-400/15 text-xs tracking-widest text-orange-400 uppercase">
                <th className={thCls}>Đợt</th>
                <th className={centerThCls}>Trạng thái</th>
                <th className={numThCls}>Đơn</th>
                <th className={numThCls}>Hoàn thành</th>
                <th className={numThCls}>Đơn dở</th>
                <th className={thCls}>Ngày chốt</th>
                <th className={numThCls}>Dự kiến nhập lô mới</th>
                <th className={centerThCls}>Thao tác</th>
              </tr></thead>
              <tbody>{batches.map((b) => {
                const code = textOf(b.code);
                const isClosed = b.status === "CLOSED";
                return (
                  <tr key={code}
                    className={`border-b border-white/5 last:border-0 ${code === selected ? "bg-orange-500/5" : ""}`}>
                    <td className={`${tdCls} font-bold text-emerald-50`}>
                      {code}{b.is_current ? " (hiện tại)" : ""}
                    </td>
                    <td className={centerTdCls}>
                      <span className={`rounded-full px-3 py-1 text-xs font-bold ${isClosed ? "bg-white/10 text-emerald-100/60" : "bg-orange-500 text-emerald-950"}`}>
                        {isClosed ? "Đã chốt sổ" : "Đang mở"}
                      </span>
                    </td>
                    <td className={numTdCls}>{toNumber(b.orders_count).toLocaleString("vi-VN")}</td>
                    <td className={numTdCls}>{toNumber(b.completed_orders_count).toLocaleString("vi-VN")}</td>
                    <td className={`${numTdCls} font-bold ${toNumber(b.pending_orders_count) ? "text-amber-300" : "text-emerald-300"}`}>
                      {toNumber(b.pending_orders_count).toLocaleString("vi-VN")}
                    </td>
                    <td className={`${tdCls} tabular-nums whitespace-nowrap`}>
                      {b.closed_at ? formatDate(b.closed_at).slice(0, 10) : "-"}
                    </td>
                    <td className={`${numTdCls} whitespace-nowrap`}>
                      {b.planned_restock_amount === null || b.planned_restock_amount === undefined
                        ? "-" : formatVND(b.planned_restock_amount)}
                    </td>
                    <td className={centerTdCls}>
                      <button type="button" className={smallBtnCls}
                        onClick={() => {
                          if (code !== selected) {
                            plannedForBatch.current = code;
                            const saved = b.planned_restock_amount;
                            setPlanned(saved === null || saved === undefined
                              ? "" : String(toNumber(saved)));
                            setManualPlanned(
                              saved !== null && saved !== undefined);
                            setLines([newLine()]);
                            setPreview(null);
                          }
                          setSelected(code);
                        }}>
                        {code === selected ? "Đang xem" : "Chi tiết"}
                      </button>
                    </td>
                  </tr>
                );
              })}</tbody>
            </table>
          </div>

          {batch && (
            <div className="mt-8 space-y-8">
              <BatchSettlementTab
                key={selected}
                staff={staff}
                onUnauthorized={onUnauthorized}
                refreshNonce={refreshNonce}
                embeddedBatchCode={selected}
              />

              {closed ? (
                <div className={panelCls}>
                  <h3 className="text-lg font-bold text-orange-50">
                    Đợt {selected} đã chốt sổ
                  </h3>
                  <p className="mt-1 max-w-prose text-sm text-emerald-100/60">
                    Dự kiến nhập lô mới khi chốt:{" "}
                    <strong className="tabular-nums text-orange-300">
                      {formatVND(batch.planned_restock_amount ?? 0)}
                    </strong>
                    . Quỹ và các phiếu nhập của lô xem ở menu Lô nhập hàng /
                    Nhập hàng (lọc theo lô).
                  </p>
                </div>
              ) : (
                <div className={panelCls}>
                  <h3 className="text-lg font-bold text-orange-50">
                    Dự kiến nhập lô mới — trước khi chốt đợt {selected}
                  </h3>
                  <p className="mt-1 max-w-prose text-sm text-emerald-100/60">
                    Chọn món + số lượng để ước tính theo giá vốn nhập gần
                    nhất, tổng dự toán tự điền vào ô số tiền; vẫn sửa tay số
                    tiền được sau đó. Lưu dự kiến để giữ lại, hoặc chốt sổ
                    luôn với số đang nhập.
                  </p>

                  <div className="mt-5 space-y-3">
                    {lines.map((line) => {
                      const est = line.variantId ? estimateByVariant.get(line.variantId) : undefined;
                      return (
                        <div key={line.key}
                          className="grid gap-3 sm:grid-cols-[1fr_110px_170px_170px_auto] sm:items-end">
                          <div className={labelCls}>
                            Sản phẩm dự kiến nhập
                            <div className="mt-1.5">
                              <VariantPicker
                                value={line.variantId}
                                label={line.label}
                                onUnauthorized={onUnauthorized}
                                onChange={(variantId, label) =>
                                  setLines(lines.map((l) =>
                                    l.key === line.key ? { ...l, variantId, label } : l))}
                              />
                            </div>
                          </div>
                          <label className={labelCls}>
                            Số lượng
                            <input value={line.quantity} inputMode="numeric"
                              onChange={(e) => setLines(lines.map((l) =>
                                l.key === line.key ? { ...l, quantity: e.target.value } : l))}
                              className={`${inputCls} mt-1.5 text-right tabular-nums`} />
                          </label>
                          <div className={labelCls}>
                            Giá vốn gần nhất
                            <p className="mt-1.5 flex h-11 items-center justify-end rounded-xl border border-emerald-100/10 bg-black/25 px-3.5 tabular-nums whitespace-nowrap text-emerald-100/85">
                              {est ? formatVND(est.unit_cost ?? 0) : "-"}
                            </p>
                          </div>
                          <div className={labelCls}>
                            Thành tiền dự toán
                            <p className="mt-1.5 flex h-11 items-center justify-end rounded-xl border border-emerald-100/10 bg-black/25 px-3.5 font-semibold tabular-nums whitespace-nowrap text-orange-200">
                              {est ? formatVND(est.line_total ?? 0) : "-"}
                            </p>
                          </div>
                          <button type="button" aria-label="Xóa dòng dự toán"
                            disabled={lines.length === 1}
                            onClick={() => setLines(lines.filter((l) => l.key !== line.key))}
                            className="flex h-11 items-center justify-center rounded-full border border-emerald-100/20 px-3 text-emerald-100/70 transition hover:bg-white/5 hover:text-red-300 disabled:opacity-30">
                            <Trash2 className="size-4" aria-hidden />
                          </button>
                        </div>
                      );
                    })}
                    <div className="flex flex-wrap items-center gap-3">
                      <button type="button" className={smallBtnCls}
                        onClick={() => setLines([...lines, newLine()])}>
                        <Plus className="size-4" aria-hidden /> Thêm món
                      </button>
                      <p className="text-sm text-emerald-100/70">
                        Tổng dự toán theo món:{" "}
                        <strong className="tabular-nums text-orange-300">
                          {formatVND(estimateTotal)}
                        </strong>
                        {previewLoading && (
                          <LoaderCircle className="ml-2 inline size-4 animate-spin" aria-hidden />
                        )}
                      </p>
                      {manualPlanned && planItems.length > 0 && (
                        <button type="button" className={smallBtnCls}
                          onClick={() => {
                            setManualPlanned(false);
                            setPlanned(String(estimateTotal));
                          }}>
                          Dùng tổng dự toán
                        </button>
                      )}
                    </div>
                  </div>

                  <div className="mt-5 grid gap-4 sm:grid-cols-2">
                    <label className={labelCls}>
                      Dự kiến nhập lô mới (VNĐ, sửa tay được)
                      <input value={planned} inputMode="numeric"
                        placeholder="VD: 7.000.000"
                        onChange={(e) => { setPlanned(e.target.value); setManualPlanned(true); }}
                        className={`${inputCls} mt-1.5 text-right tabular-nums`} />
                    </label>
                    <p className="self-end text-sm text-emerald-100/60">
                      {pending > 0
                        ? `Còn ${pending.toLocaleString("vi-VN")} đơn dở — chưa chốt được, nhưng lưu dự kiến trước được.`
                        : "Không còn đơn dở — chốt sổ được ngay với số dự kiến này."}
                    </p>
                  </div>

                  {preview && (
                    <>
                      <div className="mt-5 grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
                        {previewCards.map(([label, v]) => (
                          <div key={label}
                            className="rounded-2xl border border-emerald-400/15 bg-black/25 p-4">
                            <p className="text-xs font-semibold tracking-widest text-orange-400 uppercase">
                              {label}
                            </p>
                            <p className="mt-1 text-right text-xl font-black tabular-nums text-white">
                              {formatVND(v ?? 0)}
                            </p>
                          </div>
                        ))}
                      </div>
                      <div className={`${tableWrapCls} mt-4`}>
                        <table className="w-full min-w-[760px] text-left text-sm">
                          <thead><tr className="border-b border-emerald-400/15 text-xs tracking-widest text-orange-400 uppercase">
                            <th className={thCls}>Người</th>
                            <th className={numThCls}>Đang cầm</th>
                            <th className={numThCls}>Lời được rút</th>
                            <th className={numThCls}>Vốn góp thêm</th>
                            <th className={numThCls}>Cần nộp vào quỹ lô</th>
                          </tr></thead>
                          <tbody>{rows(preview.contributions).map((c) => (
                            <tr key={textOf(c.staff_id)}
                              className="border-b border-white/5 last:border-0">
                              <td className={`${tdCls} font-semibold text-emerald-50`}>
                                {textOf(c.staff_name)}
                              </td>
                              {[c.money_held, c.profit_withdrawal, c.extra_capital, c.amount_due].map((v, i) => (
                                <td key={i} className={`${numTdCls} whitespace-nowrap`}>
                                  {formatVND(v ?? 0)}
                                </td>
                              ))}
                            </tr>
                          ))}</tbody>
                        </table>
                      </div>
                      <p className="mt-2 text-xs text-emerald-100/50">
                        Xem trước trực tiếp theo số dự kiến đang nhập — bảng
                        nộp tiền thật của lô được tạo khi chốt sổ.
                      </p>
                    </>
                  )}

                  <div className="mt-5 flex flex-wrap justify-end gap-3">
                    <button type="button" className={ghostBtnCls}
                      disabled={acting !== null} onClick={savePlanned}>
                      {acting === "save" && <LoaderCircle className="size-4 animate-spin" aria-hidden />}
                      Lưu dự kiến
                    </button>
                    <button type="button" className={primaryBtnCls}
                      disabled={acting !== null || pending > 0}
                      title={pending > 0 ? "Còn đơn dở, chưa chốt được" : "Chốt sổ đợt này"}
                      onClick={closeBatch}>
                      {acting === "close" && <LoaderCircle className="size-4 animate-spin" aria-hidden />}
                      Chốt sổ đợt {selected}
                    </button>
                  </div>
                </div>
              )}
            </div>
          )}
        </>
      )}
    </section>
  );
}
