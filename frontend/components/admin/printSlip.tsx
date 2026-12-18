"use client";

/**
 * In phiếu dùng chung: hóa đơn bán hàng, phiếu nhập hàng, phiếu chia
 * hàng — khổ A5/A4 chọn được, nhớ lựa chọn (localStorage).
 *
 * openPrintSlip mở cửa sổ xem trước với thanh công cụ chọn khổ giấy
 * (A5/A4, đổi @page ngay trong cửa sổ in và lưu lại) + nút In/Lưu PDF.
 * Nội dung phiếu: tiêu đề shop, thông tin phiếu/khách, bảng dòng hàng
 * (text trái, SL/tiền phải), tổng tiền, ghi chú, chữ ký hai bên.
 * PrintPaperSelect là ô chọn khổ đặt cạnh nút in trong admin.
 */

import { useEffect, useState } from "react";
import { Printer } from "lucide-react";

export type PrintPaper = "A5" | "A4";

const PAPER_KEY = "hole-admin-print-paper";

export function getPrintPaper(): PrintPaper {
  try {
    return window.localStorage.getItem(PAPER_KEY) === "A4" ? "A4" : "A5";
  } catch {
    return "A5";
  }
}

export function setPrintPaper(paper: PrintPaper): void {
  try {
    window.localStorage.setItem(PAPER_KEY, paper);
  } catch {
    /* storage bị chặn: bỏ qua, vẫn in được */
  }
}

export function usePrintPaper(): [PrintPaper, (p: PrintPaper) => void] {
  const [paper, setPaper] = useState<PrintPaper>("A5");
  useEffect(() => {
    const t = window.setTimeout(() => setPaper(getPrintPaper()), 0);
    return () => window.clearTimeout(t);
  }, []);
  const update = (p: PrintPaper) => {
    setPaper(p);
    setPrintPaper(p);
  };
  return [paper, update];
}

/** Ô chọn khổ giấy cạnh nút in; đồng bộ với cửa sổ xem trước in. */
export function PrintPaperSelect({
  paper,
  onChange,
}: {
  paper: PrintPaper;
  onChange: (p: PrintPaper) => void;
}) {
  return (
    <label className="inline-flex h-11 items-center gap-2 rounded-full border border-emerald-100/25 px-4 text-sm font-semibold whitespace-nowrap text-emerald-50">
      <Printer className="size-4" aria-hidden />
      Khổ
      <select
        value={paper}
        onChange={(e) => onChange(e.target.value as PrintPaper)}
        aria-label="Khổ giấy in"
        className="bg-transparent font-bold text-orange-300 focus:outline-none [&>option]:bg-[#0b1f13] [&>option]:text-emerald-50"
      >
        <option value="A5">A5</option>
        <option value="A4">A4</option>
      </select>
    </label>
  );
}

export function escHtml(value: unknown): string {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

export type SlipColumn = { label: string; align?: "left" | "right" | "center" };

export type SlipData = {
  /** Tiêu đề phiếu, ví dụ "HÓA ĐƠN BÁN HÀNG HĐ-123". */
  title: string;
  shopName?: string;
  shopLines?: string[];
  /** Dòng thông tin phiếu/khách (đã gồm nhãn), in trái. */
  metaLines: string[];
  columns: SlipColumn[];
  /** Mỗi dòng là mảng ô text theo đúng thứ tự cột. */
  rows: string[][];
  /** Tổng kết bên phải: nhãn + giá trị, dòng cuối đậm nếu strong. */
  totals?: { label: string; value: string; strong?: boolean }[];
  note?: string;
  /** Hai ô ký tên cuối phiếu, ví dụ ["Người giao hàng", "Khách hàng"]. */
  signatures?: [string, string];
};

/**
 * Mở cửa sổ xem trước in. Trả false nếu trình duyệt chặn popup
 * (caller tự báo lỗi). Cửa sổ tự chứa thanh chọn khổ A5/A4.
 */
export function openPrintSlip(
  slip: SlipData,
  paper?: PrintPaper,
  existingWin?: Window | null,
): boolean {
  const win =
    existingWin ?? window.open("", "_blank", "width=820,height=1000");
  if (!win) return false;
  const initialPaper = paper ?? getPrintPaper();

  const headCells = slip.columns
    .map(
      (c) =>
        `<th class="${c.align === "right" ? "r" : c.align === "center" ? "c" : ""}">${escHtml(c.label)}</th>`,
    )
    .join("");
  const bodyRows = slip.rows
    .map(
      (row) =>
        `<tr>${row
          .map((cell, i) => {
            const align = slip.columns[i]?.align;
            return `<td class="${align === "right" ? "r" : align === "center" ? "c" : ""}">${escHtml(cell)}</td>`;
          })
          .join("")}</tr>`,
    )
    .join("");
  const totalsRows = (slip.totals ?? [])
    .map(
      (t) =>
        `<tr class="${t.strong ? "grand" : ""}"><td>${escHtml(t.label)}</td><td class="r">${escHtml(t.value)}</td></tr>`,
    )
    .join("");
  const signatures = slip.signatures
    ? `<div class="signatures">${slip.signatures
        .map(
          (label) =>
            `<div class="sig"><p class="sig-label">${escHtml(label)}</p><p class="sig-hint">(Ký, ghi rõ họ tên)</p><div class="sig-space"></div></div>`,
        )
        .join("")}</div>`
    : "";

  win.document.open();
  win.document.write(`<!doctype html>
<html lang="vi"><head><meta charset="utf-8">
<title>${escHtml(slip.title)}</title>
<style id="page-style">@page { size: ${initialPaper}; margin: 12mm; }</style>
<style>
  * { box-sizing: border-box; }
  body { font-family: Arial, Helvetica, sans-serif; color: #111; margin: 0; padding: 24px; font-variant-numeric: tabular-nums; }
  .toolbar { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; margin-bottom: 20px; padding: 12px 16px; border: 1px solid #ddd; border-radius: 12px; background: #fafafa; }
  .toolbar .spacer { flex: 1; }
  .toolbar button { height: 40px; padding: 0 18px; border-radius: 999px; border: 1px solid #bbb; background: #fff; font-size: 14px; font-weight: 600; cursor: pointer; }
  .toolbar button.active { background: #f97316; border-color: #f97316; color: #111; }
  .toolbar button.print { background: #111; border-color: #111; color: #fff; }
  h1 { margin: 0; font-size: 24px; }
  h2 { margin: 18px 0 8px; font-size: 19px; }
  .muted { color: #555; line-height: 1.55; }
  .meta { line-height: 1.65; }
  table.items { width: 100%; border-collapse: collapse; margin-top: 14px; }
  table.items th, table.items td { border: 1px solid #ccc; padding: 8px; text-align: left; vertical-align: top; }
  table.items th { background: #f3f3f3; }
  .r { text-align: right !important; }
  .c { text-align: center !important; }
  table.totals { margin: 12px 0 0 auto; width: min(340px, 100%); border-collapse: collapse; }
  table.totals td { padding: 5px 8px; text-align: left; }
  table.totals .grand td { font-size: 17px; font-weight: 800; border-top: 2px solid #111; }
  .note { margin-top: 18px; color: #444; line-height: 1.6; }
  .signatures { display: flex; gap: 24px; margin-top: 28px; }
  .sig { flex: 1; text-align: center; }
  .sig-label { margin: 0; font-weight: 700; }
  .sig-hint { margin: 4px 0 0; color: #666; font-size: 12px; }
  .sig-space { height: 72px; }
  body.paper-A5 { font-size: 13px; }
  body.paper-A5 h1 { font-size: 20px; }
  body.paper-A5 h2 { font-size: 16px; }
  body.paper-A5 table.items th, body.paper-A5 table.items td { padding: 6px; }
  @media print {
    body { padding: 0; }
    .toolbar { display: none !important; }
    table.items thead { display: table-header-group; }
    table.items tr { break-inside: avoid; }
  }
</style></head>
<body class="paper-${initialPaper}">
  <div class="toolbar">
    <strong>Khổ giấy:</strong>
    <button type="button" id="paper-A5">A5</button>
    <button type="button" id="paper-A4">A4</button>
    <span class="spacer"></span>
    <button type="button" class="print" onclick="window.print()">In / Lưu PDF</button>
  </div>
  <h1>${escHtml(slip.shopName ?? "HoLe The Spirits")}</h1>
  ${(slip.shopLines ?? []).length ? `<p class="muted">${(slip.shopLines ?? []).map(escHtml).join("<br>")}</p>` : ""}
  <h2>${escHtml(slip.title)}</h2>
  <p class="meta">${slip.metaLines.map(escHtml).join("<br>")}</p>
  <table class="items"><thead><tr>${headCells}</tr></thead><tbody>${bodyRows}</tbody></table>
  ${totalsRows ? `<table class="totals">${totalsRows}</table>` : ""}
  ${slip.note ? `<p class="note">${escHtml(slip.note)}</p>` : ""}
  ${signatures}
  <script>
    var KEY = ${JSON.stringify(PAPER_KEY)};
    function setPaper(paper) {
      document.getElementById('page-style').textContent =
        '@page { size: ' + paper + '; margin: 12mm; }';
      document.body.className = 'paper-' + paper;
      document.getElementById('paper-A5').className = paper === 'A5' ? 'active' : '';
      document.getElementById('paper-A4').className = paper === 'A4' ? 'active' : '';
      try { localStorage.setItem(KEY, paper); } catch (e) {}
    }
    document.getElementById('paper-A5').onclick = function () { setPaper('A5'); };
    document.getElementById('paper-A4').onclick = function () { setPaper('A4'); };
    setPaper(${JSON.stringify(initialPaper)});
  </script>
</body></html>`);
  win.document.close();
  return true;
}
