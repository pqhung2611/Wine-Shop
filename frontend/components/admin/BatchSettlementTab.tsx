"use client";

/**
 * Tính tiền mỗi đợt (batch settlement):
 *   GET  /admin/orders/batches/                       batch options
 *   GET  /admin/reports/batch-settlement/?batch_code=&purchase_batch_code=
 *        data {batch_code, purchase_batch_code, totals, staff[], batches[]}
 *   POST /admin/money-bag/transactions/               record FUND_TRANSFER
 * Kept separate from Báo cáo & Money Bag.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Calculator, LoaderCircle, Send } from "lucide-react";
import { apiFetch, asList, formatVND, toNumber, unwrapEnvelope } from "@/lib/api";
import { idOf, pick, textOf, type Row, type StaffMember } from "@/lib/adminOps";
import {
  EmptyRow,
  LoadingRow,
  Notice,
  errorText,
  inputCls,
  is401,
  labelCls,
  panelCls,
  parseAmount,
  primaryBtnCls,
} from "./adminUi";
import { tableWrapCls, tdCls, thCls } from "./listUi";

function asRow(value: unknown): Row {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Row)
    : {};
}

function asRows(value: unknown): Row[] {
  return Array.isArray(value) ? (value as Row[]) : [];
}

function batchOptions(rows: Row[]): { code: string; count: number }[] {
  return rows
    .map((r) => ({
      code: String(pick(r, ["batch_code", "batch", "code"]) ?? ""),
      count: toNumber(r.orders_count ?? 0),
    }))
    .filter((b) => b.code);
}

export default function BatchSettlementTab({
  staff,
  onUnauthorized,
  refreshNonce,
  embeddedBatchCode,
}: {
  staff: StaffMember[];
  onUnauthorized: () => void;
  refreshNonce: number;
  /** Inside "Đợt & Tính tiền" detail: fixed batch, no header/selector. */
  embeddedBatchCode?: string;
}) {
  const [batches, setBatches] = useState<{ code: string; count: number }[]>([]);
  const [batchCode, setBatchCode] = useState(embeddedBatchCode ?? "");
  const [data, setData] = useState<Row | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);

  const [transferStaffId, setTransferStaffId] = useState("");
  const [transferAmount, setTransferAmount] = useState("");
  const [transferNote, setTransferNote] = useState("");
  const [transferring, setTransferring] = useState(false);

  const autoLoaded = useRef(false);

  const loadReport = useCallback(
    async (batch: string) => {
      if (!batch.trim()) {
        setError("Vui lòng chọn hoặc nhập mã đợt (batch) để tính tiền.");
        return;
      }
      setLoading(true);
      setError(null);
      try {
        const params = new URLSearchParams({ batch_code: batch.trim() });
        const report = asRow(
          unwrapEnvelope(
            await apiFetch<unknown>(`/admin/reports/batch-settlement/?${params}`),
          ),
        );
        setData(report);
        const reportBatches = batchOptions(asRows(report.batches));
        if (reportBatches.length > 0) setBatches(reportBatches);
      } catch (err) {
        if (is401(err)) return onUnauthorized();
        setError(errorText(err, "Không tải được báo cáo tính tiền mỗi đợt."));
      } finally {
        setLoading(false);
      }
    },
    [onUnauthorized],
  );

  useEffect(() => {
    if (embeddedBatchCode) {
      let cancelled = false;
      (async () => { if (!cancelled) await loadReport(embeddedBatchCode); })();
      return () => { cancelled = true; };
    }
    let cancelled = false;
    apiFetch<unknown>("/admin/orders/batches/?page_size=100")
      .then((res) => {
        if (cancelled) return;
        const options = batchOptions(asList<Row>(unwrapEnvelope(res)));
        setBatches(options);
        if (!autoLoaded.current && options.length > 0) {
          autoLoaded.current = true;
          setBatchCode(options[0].code);
          void loadReport(options[0].code);
        }
      })
      .catch((err: unknown) => {
        if (!cancelled && is401(err)) onUnauthorized();
      });
    return () => {
      cancelled = true;
    };
  }, [onUnauthorized, refreshNonce, loadReport, embeddedBatchCode]);

  const totals = asRow(data?.totals);
  const staffRows = asRows(data?.staff);
  const shownBatch = String(pick(data ?? {}, ["batch_code"]) ?? batchCode);

  // Staff choices for the fund-transfer form: report rows (with ids) first,
  // then the shared staff directory for anyone missing.
  const transferOptions = useMemo(() => {
    const options: { id: number; name: string }[] = [];
    const seen = new Set<number>();
    for (const r of staffRows) {
      const id = idOf(pick(r, ["staff_id", "id"]));
      if (id === null || seen.has(id)) continue;
      seen.add(id);
      options.push({ id, name: textOf(pick(r, ["staff_name", "name"])) });
    }
    for (const s of staff) {
      if (s.id === null || seen.has(s.id)) continue;
      seen.add(s.id);
      options.push({ id: s.id, name: s.name });
    }
    return options;
  }, [staffRows, staff]);

  const recordTransfer = async () => {
    const amount = parseAmount(transferAmount);
    const fromStaffId = Number(transferStaffId);
    if (!shownBatch.trim()) return setError("Chưa chọn đợt để ghi chuyển quỹ.");
    if (!fromStaffId) return setError("Vui lòng chọn người chuyển quỹ.");
    if (!amount || amount <= 0) return setError("Vui lòng nhập số tiền chuyển quỹ hợp lệ.");
    setTransferring(true);
    setMsg(null);
    setError(null);
    try {
      await apiFetch("/admin/money-bag/transactions/", {
        method: "POST",
        body: JSON.stringify({
          batch_code: shownBatch.trim(),
          from_staff_id: fromStaffId,
          transaction_type: "FUND_TRANSFER",
          amount,
          note: transferNote.trim(),
        }),
      });
      const who =
        transferOptions.find((o) => o.id === fromStaffId)?.name ?? `#${fromStaffId}`;
      setMsg(
        `Đã ghi chuyển quỹ ${formatVND(amount)} từ ${who} cho đợt ${shownBatch.trim()}.`,
      );
      setTransferAmount("");
      setTransferNote("");
      await loadReport(shownBatch);
    } catch (err) {
      if (is401(err)) return onUnauthorized();
      setError(errorText(err, "Ghi chuyển quỹ thất bại."));
    } finally {
      setTransferring(false);
    }
  };

  const cards = [
    {
      label: "Doanh thu đợt (tiền hàng)",
      value: formatVND(totals.revenue ?? 0),
      hint: `${toNumber(totals.orders_count).toLocaleString("vi-VN")} đơn · ${toNumber(
        totals.delivered_orders_count,
      ).toLocaleString("vi-VN")} đơn đã giao/hoàn thành`,
    },
    {
      label: "Phí ship (khách trả)",
      value: formatVND(totals.shipping_total ?? 0),
      hint: "Không tính vào doanh thu / tính tiền đợt",
    },
    {
      label: "Tiền nhập hàng",
      value: formatVND(totals.purchase_cost ?? 0),
      hint: "Đợt nhập luôn bằng đợt bán",
    },
    {
      label: "Lợi nhuận",
      value: formatVND(totals.profit ?? 0),
      hint: "Doanh thu − tiền nhập hàng",
    },
    {
      label: "Chia lợi nhuận / người",
      value: formatVND(totals.profit_share ?? 0),
      hint: "Phần lợi nhuận mỗi người được chia",
    },
  ];

  return (
    <section>
      {embeddedBatchCode ? (
        <h3 className="flex items-center gap-2 text-lg font-bold text-orange-50">
          <Calculator className="size-5 text-orange-500" aria-hidden />
          Tính tiền đợt {embeddedBatchCode}
        </h3>
      ) : (
        <>
          <h2 className="flex items-center gap-2.5 text-2xl font-black tracking-tight text-white uppercase italic">
            <Calculator className="size-6 text-orange-500" aria-hidden />
            Tính tiền mỗi đợt
          </h2>
          <p className="mt-1 text-sm text-emerald-100/60">
            Chọn đợt bán (batch) để xem doanh thu, tiền nhập, lợi nhuận, phần chia và số
            tiền mỗi người đang giữ / cần quyết toán. Ghi chuyển quỹ về Money Bag ngay tại
            đây.
          </p>
        </>
      )}

      {!embeddedBatchCode && (
      <div className={`${panelCls} mt-5`}>
        <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-[1fr_auto] xl:items-end">
          <label className={labelCls}>
            Đợt (đợt nhập = đợt bán) *
            <span className="mt-1.5 grid gap-2 sm:grid-cols-2">
              <select
                value={batches.some((b) => b.code === batchCode) ? batchCode : ""}
                onChange={(e) => setBatchCode(e.target.value)}
                className={inputCls}
                aria-label="Chọn đợt bán có sẵn"
              >
                <option value="">— Chọn đợt có sẵn —</option>
                {batches.map((b) => (
                  <option key={b.code} value={b.code}>
                    {b.code} ({b.count.toLocaleString("vi-VN")} đơn)
                  </option>
                ))}
              </select>
              <input
                value={batchCode}
                onChange={(e) => setBatchCode(e.target.value)}
                placeholder="…hoặc nhập mã đợt"
                aria-label="Nhập mã đợt bán"
                className={inputCls}
              />
            </span>
          </label>
          <button
            type="button"
            disabled={loading}
            onClick={() => void loadReport(batchCode)}
            className={primaryBtnCls}
          >
            {loading && <LoaderCircle className="size-4 animate-spin" aria-hidden />}
            Xem tính tiền
          </button>
        </div>
      </div>
      )}

      <div className="mt-4 space-y-3">
        {error && <Notice kind="error">{error}</Notice>}
        {msg && <Notice kind="success">{msg}</Notice>}
      </div>

      {loading && !data ? (
        <div className="mt-5">
          <LoadingRow label="Đang tính tiền đợt…" />
        </div>
      ) : !data ? (
        <div className="mt-5">
          <EmptyRow label="Chưa có đợt nào để tính. Tạo đơn có gắn đợt (batch) rồi quay lại đây." />
        </div>
      ) : (
        <>
          <div className="mt-5 grid gap-4 sm:grid-cols-2 xl:grid-cols-5">
            {cards.map((c) => (
              <div
                key={c.label}
                className="rounded-3xl border border-emerald-400/15 bg-[#0b1f13] p-5"
              >
                <p className="text-xs font-semibold tracking-widest text-orange-400 uppercase">
                  {c.label}
                </p>
                <p className="mt-2 truncate text-2xl font-black text-white" title={c.value}>
                  {c.value}
                </p>
                <p className="mt-1.5 text-sm text-emerald-100/60">{c.hint}</p>
              </div>
            ))}
          </div>

          <h3 className="mt-8 text-lg font-bold text-orange-50">
            Tiền theo từng người — đợt {shownBatch}

          </h3>
          {staffRows.length === 0 ? (
            <div className="mt-4">
              <EmptyRow label="Đợt này chưa có số liệu theo người." />
            </div>
          ) : (
            <div className={`${tableWrapCls} mt-4`}>
              <table className="w-full min-w-[980px] text-left text-sm">
                <thead>
                  <tr className="border-b border-emerald-400/15 text-xs tracking-widest text-orange-400 uppercase">
                    <th className={thCls}>Người</th>
                    <th className={`${thCls} text-right tabular-nums`}>Tiền đang giữ</th>
                    <th className={`${thCls} text-right tabular-nums`}>Đơn giữ tiền</th>
                    <th className={`${thCls} text-right tabular-nums`}>Đơn đã giao</th>
                    <th className={`${thCls} text-right tabular-nums`}>Tiền nhập đã chi</th>
                    <th className={`${thCls} text-right tabular-nums`}>Đã chuyển quỹ</th>
                    <th className={`${thCls} text-right tabular-nums`}>Chia lợi nhuận</th>
                    <th className={`${thCls} text-right tabular-nums`}>Cần quyết toán</th>
                  </tr>
                </thead>
                <tbody>
                  {staffRows.map((r, idx) => {
                    const due = toNumber(r.settlement_due ?? 0);
                    return (
                      <tr
                        key={String(pick(r, ["staff_id", "id"]) ?? idx)}
                        className="border-b border-white/5 last:border-0"
                      >
                        <td className={`${tdCls} font-semibold whitespace-nowrap text-emerald-50`}>
                          {textOf(pick(r, ["staff_name", "name"]))}
                        </td>
                        <td className={`${tdCls} text-right tabular-nums font-bold whitespace-nowrap text-orange-200`}>
                          {formatVND(r.money_held ?? 0)}
                        </td>
                        <td className={`${tdCls} text-right tabular-nums text-emerald-100/75`}>
                          {toNumber(r.cash_orders_count).toLocaleString("vi-VN")}
                        </td>
                        <td className={`${tdCls} text-right tabular-nums text-emerald-100/75`}>
                          {toNumber(r.delivered_orders_count).toLocaleString("vi-VN")}
                        </td>
                        <td className={`${tdCls} text-right tabular-nums whitespace-nowrap text-emerald-100/85`}>
                          {formatVND(r.purchase_amount ?? 0)}
                        </td>
                        <td className={`${tdCls} text-right tabular-nums whitespace-nowrap text-emerald-100/85`}>
                          {formatVND(r.fund_transferred ?? 0)}
                        </td>
                        <td className={`${tdCls} text-right tabular-nums whitespace-nowrap text-emerald-300`}>
                          {formatVND(r.profit_share ?? 0)}
                        </td>
                        <td
                          className={`${tdCls} text-right tabular-nums font-black whitespace-nowrap ${
                            due > 0
                              ? "text-orange-300"
                              : due < 0
                                ? "text-sky-300"
                                : "text-emerald-300"
                          }`}
                        >
                          {formatVND(due)}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
          <p className="mt-3 text-xs leading-relaxed text-emerald-100/50">
            “Cần quyết toán” dương: người đó còn phải nộp/chuyển quỹ; âm: quỹ còn phải
            bù lại cho người đó (theo tính toán máy chủ).
          </p>

          <div className={`${panelCls} mt-8`}>
            <h3 className="text-lg font-bold text-orange-50">
              Ghi chuyển quỹ cho đợt {shownBatch}
            </h3>
            <p className="mt-1 text-sm text-emerald-100/60">
              Khi một người đã chuyển tiền về Money Bag, ghi tại đây để số “Đã chuyển
              quỹ / Cần quyết toán” cập nhật.
            </p>
            <div className="mt-4 grid gap-3 sm:grid-cols-2 xl:grid-cols-[1fr_1fr_1fr_auto] xl:items-end">
              <label className={labelCls}>
                Người chuyển quỹ *
                <select
                  value={transferStaffId}
                  onChange={(e) => setTransferStaffId(e.target.value)}
                  className={`${inputCls} mt-1.5`}
                >
                  <option value="">— Chọn người —</option>
                  {transferOptions.map((o) => (
                    <option key={o.id} value={o.id}>
                      {o.name}
                    </option>
                  ))}
                </select>
                {transferOptions.length === 0 && (
                  <span className="mt-1 block text-xs font-normal text-amber-300">
                    Chưa có mã nhân viên từ máy chủ nên chưa ghi chuyển quỹ được.
                  </span>
                )}
              </label>
              <label className={labelCls}>
                Số tiền (VNĐ) *
                <input
                  value={transferAmount}
                  onChange={(e) => setTransferAmount(e.target.value)}
                  inputMode="numeric"
                  placeholder="VD: 5.000.000"
                  className={`${inputCls} mt-1.5`}
                />
              </label>
              <label className={labelCls}>
                Ghi chú
                <input
                  value={transferNote}
                  onChange={(e) => setTransferNote(e.target.value)}
                  placeholder="VD: Chuyển khoản đợt này"
                  className={`${inputCls} mt-1.5`}
                />
              </label>
              <button
                type="button"
                disabled={transferring || transferOptions.length === 0}
                onClick={() => void recordTransfer()}
                className={primaryBtnCls}
              >
                {transferring ? (
                  <LoaderCircle className="size-4 animate-spin" aria-hidden />
                ) : (
                  <Send className="size-4" aria-hidden />
                )}
                Ghi chuyển quỹ
              </button>
            </div>
          </div>
        </>
      )}
    </section>
  );
}
