"use client";

/**
 * Inventory matrix: product variant × warehouse/person, with total and
 * "Chuẩn bị giao" (preparing) quantities. No cost/sale price here.
 *   GET /admin/inventory/matrix/   paginated, search/filter/sort server-side
 *   GET /admin/inventory/history/?warehouse_id=&product_variant_id=
 * Clicking a warehouse cell opens that cell's movement history.
 * Stock only moves on goods receipt (+), order completion (−, from the
 * delivery staff's warehouse) and stock splitting (±).
 */

import { useEffect, useMemo, useState } from "react";
import { History, TriangleAlert, X } from "lucide-react";
import { apiFetch, formatDate, parsePaginated, toNumber } from "@/lib/api";
import { idOf, pick, textOf, type Row, type StaffMember } from "@/lib/adminOps";
import {
  EmptyRow,
  LoadingRow,
  Notice,
  ghostBtnCls,
  inputCls,
  is401,
  labelCls,
} from "./adminUi";
import { FilterBar, Pager, tableWrapCls, tdCls, thCls, useServerList } from "./listUi";

type WarehouseCol = { id: number; name: string };

function warehouseCells(row: Row): Row[] {
  return Array.isArray(row.warehouses) ? (row.warehouses as Row[]) : [];
}

function cellName(cell: Row): string {
  return textOf(pick(cell, ["staff_name", "warehouse_name", "warehouse_code"]));
}

function HistoryModal({
  variantId,
  warehouseId,
  title,
  onClose,
  onUnauthorized,
}: {
  variantId: number;
  warehouseId: number;
  title: string;
  onClose: () => void;
  onUnauthorized: () => void;
}) {
  const list = useServerList("/admin/inventory/history/", {
    onUnauthorized,
    initial: {
      pageSize: 20,
      extra: {
        warehouse_id: String(warehouseId),
        product_variant_id: String(variantId),
      },
    },
  });

  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center p-0 sm:items-center sm:p-6">
      <button
        type="button"
        aria-label="Đóng lịch sử tồn kho"
        onClick={onClose}
        className="absolute inset-0 bg-black/70"
      />
      <div
        role="dialog"
        aria-modal="true"
        aria-label={`Lịch sử tồn kho: ${title}`}
        className="relative max-h-[92vh] w-full max-w-3xl overflow-y-auto rounded-t-3xl border border-emerald-400/20 bg-[#0b1f13] p-5 shadow-2xl shadow-black/60 sm:rounded-3xl sm:p-6"
      >
        <div className="flex items-start gap-3">
          <div className="min-w-0 flex-1">
            <h3 className="flex items-center gap-2 text-lg font-black tracking-tight text-white uppercase italic">
              <History className="size-5 shrink-0 text-orange-500" aria-hidden />
              Lịch sử tồn kho
            </h3>
            <p className="mt-1 truncate text-sm text-emerald-100/65" title={title}>
              {title}
            </p>
          </div>
          <button
            type="button"
            aria-label="Đóng"
            onClick={onClose}
            className="flex size-11 shrink-0 items-center justify-center rounded-full border border-emerald-100/20 hover:bg-white/5"
          >
            <X className="size-5" aria-hidden />
          </button>
        </div>

        <div className="mt-5">
          {list.error && <Notice kind="error">{list.error}</Notice>}
          {list.loading && list.rows.length === 0 ? (
            <LoadingRow label="Đang tải lịch sử tồn kho…" />
          ) : list.rows.length === 0 ? (
            <EmptyRow label="Chưa có biến động tồn nào cho ô này." />
          ) : (
            <div className={tableWrapCls}>
              <table className="w-full min-w-[620px] text-left text-sm">
                <thead>
                  <tr className="border-b border-emerald-400/15 text-xs tracking-widest text-orange-400 uppercase">
                    <th className={thCls}>Ngày / Mã phiếu</th>
                    <th className={thCls}>Loại biến động</th>
                    <th className={thCls}>Kho / Nhân sự</th>
                    <th className={`${thCls} text-right tabular-nums`}>Thay đổi</th>
                    <th className={thCls}>Tham chiếu / Ghi chú</th>
                  </tr>
                </thead>
                <tbody>
                  {list.rows.map((r, idx) => {
                    const delta = toNumber(pick(r, ["delta", "quantity_change", "quantity"]));
                    const ref = pick(r, ["reference_type", "movement_code"]);
                    const refId = pick(r, ["reference_id"]);
                    return (
                      <tr
                        key={String(r.id ?? idx)}
                        className="border-b border-white/5 last:border-0"
                      >
                        <td className={`${tdCls} whitespace-nowrap text-emerald-100/75`}>
                          {formatDate(pick(r, ["transaction_date", "created_at", "date"]))}
                          {Boolean(r.transaction_no) && (
                            <span className="block text-xs text-emerald-100/50">
                              {textOf(r.transaction_no)}
                            </span>
                          )}
                        </td>
                        <td className={`${tdCls} font-medium text-emerald-50`}>
                          {textOf(pick(r, ["type_name", "type_code", "movement_code"]))}
                        </td>
                        <td className={`${tdCls} text-emerald-100/70`}>
                          {textOf(pick(r, ["warehouse_name", "warehouse_code"]))}
                          {Boolean(r.staff_name) && (
                            <span className="block text-xs text-emerald-100/50">
                              {textOf(r.staff_name)}
                            </span>
                          )}
                        </td>
                        <td
                          className={`${tdCls} text-right tabular-nums font-black whitespace-nowrap ${
                            delta > 0
                              ? "text-emerald-300"
                              : delta < 0
                                ? "text-red-300"
                                : "text-emerald-100/60"
                          }`}
                        >
                          {delta > 0 ? "+" : ""}
                          {delta.toLocaleString("vi-VN")}
                        </td>
                        <td className={`${tdCls} text-emerald-100/70`}>
                          {ref ? `${textOf(ref)}${refId ? ` #${textOf(refId)}` : ""}` : "—"}
                          {Boolean(r.note) && (
                            <span className="block text-xs text-emerald-100/55">
                              {textOf(r.note)}
                            </span>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
          <Pager list={list} />
        </div>

        <div className="mt-5 flex justify-end">
          <button type="button" onClick={onClose} className={ghostBtnCls}>
            Đóng
          </button>
        </div>
      </div>
    </div>
  );
}

export default function InventorySection({
  staff,
  warehouses,
  onUnauthorized,
  refreshNonce,
}: {
  staff: StaffMember[];
  warehouses: Row[];
  onUnauthorized: () => void;
  refreshNonce: number;
}) {
  const list = useServerList("/admin/inventory/matrix/", {
    onUnauthorized,
    refreshNonce,
  });
  const [categories, setCategories] = useState<Row[]>([]);
  const [history, setHistory] = useState<{
    variantId: number;
    warehouseId: number;
    title: string;
  } | null>(null);

  useEffect(() => {
    let cancelled = false;
    apiFetch<unknown>("/admin/masterdata/categories/?page_size=100")
      .then((data) => {
        if (!cancelled) setCategories(parsePaginated<Row>(data).rows);
      })
      .catch((err: unknown) => {
        if (!cancelled && is401(err)) onUnauthorized();
        // Category filter is optional; search/low-stock still work.
      });
    return () => {
      cancelled = true;
    };
  }, [onUnauthorized]);

  // Warehouse columns: overview warehouses first (stable order), then any
  // extra warehouse appearing in the matrix rows.
  const columns = useMemo<WarehouseCol[]>(() => {
    const cols: WarehouseCol[] = [];
    const seen = new Set<number>();
    const add = (id: number | null, name: string) => {
      if (id === null || seen.has(id)) return;
      seen.add(id);
      cols.push({ id, name });
    };
    for (const w of warehouses) {
      add(
        idOf(pick(w, ["warehouse_id", "id"])),
        textOf(pick(w, ["staff_name", "warehouse_name", "warehouse_code"])),
      );
    }
    for (const row of list.rows) {
      for (const cell of warehouseCells(row)) {
        add(idOf(pick(cell, ["warehouse_id", "id"])), cellName(cell));
      }
    }
    return cols;
  }, [warehouses, list.rows]);

  const selectedWarehouse = list.filters.extra.warehouse_id ?? "";
  const patchExtra = (partial: Record<string, string>) =>
    list.patch({ extra: { ...list.filters.extra, ...partial } });

  return (
    <section>
      <h2 className="text-2xl font-black tracking-tight text-white uppercase italic">
        Tồn kho theo người
      </h2>
      <p className="mt-1 text-sm text-emerald-100/60">
        Ma trận sản phẩm × kho từng người. “Chuẩn bị giao” là số chai đang giữ cho đơn
        chưa hoàn thành — tồn chỉ trừ khi đơn Hoàn thành, từ kho người giao. Bấm vào ô
        kho để xem lịch sử biến động.
      </p>

      {warehouses.length > 0 && (
        <div className="mt-5 grid gap-4 sm:grid-cols-3">
          {warehouses.map((w) => {
            const name = textOf(pick(w, ["staff_name", "warehouse_name"]));
            const wid = idOf(pick(w, ["warehouse_id", "id"]));
            const selected = wid !== null && selectedWarehouse === String(wid);
            const preparing = toNumber(
              pick(w, ["preparing_quantity", "reserved_quantity"]) ?? 0,
            );
            return (
              <button
                key={String(wid ?? name)}
                type="button"
                aria-pressed={selected}
                onClick={() =>
                  patchExtra({ warehouse_id: selected || wid === null ? "" : String(wid) })
                }
                className={`rounded-3xl border-2 p-5 text-left transition ${
                  selected
                    ? "border-orange-500 bg-orange-500/10"
                    : "border-emerald-400/15 bg-[#0b1f13] hover:border-orange-500/50"
                }`}
              >
                <p className="text-lg font-black tracking-tight text-white uppercase italic">
                  Kho {name}
                </p>
                <p className="mt-1 text-sm text-emerald-100/65">
                  {toNumber(w.sku_count).toLocaleString("vi-VN")} dòng tồn ·{" "}
                  {toNumber(w.total_quantity).toLocaleString("vi-VN")} sản phẩm
                  {preparing > 0 && (
                    <span className="text-sky-300">
                      {" "}
                      · Chuẩn bị giao {preparing.toLocaleString("vi-VN")} chai
                    </span>
                  )}
                  {toNumber(w.low_stock_count) > 0 && (
                    <span className="font-bold text-orange-300">
                      {" "}
                      · {toNumber(w.low_stock_count).toLocaleString("vi-VN")} sắp hết
                    </span>
                  )}
                </p>
              </button>
            );
          })}
        </div>
      )}

      <div className="mt-5">
        <FilterBar
          list={list}
          searchPlaceholder="Tên sản phẩm, SKU, danh mục…"
          staff={staff}
          showStaff={false}
          showProduct={false}
          showDates={false}
          sortOptions={[
            { value: "", label: "Mặc định (danh mục, tên)" },
            { value: "product_name", label: "Tên sản phẩm A–Z" },
            { value: "-product_name", label: "Tên sản phẩm Z–A" },
            { value: "total_quantity", label: "Tổng tồn ít → nhiều" },
            { value: "-total_quantity", label: "Tổng tồn nhiều → ít" },
            { value: "category_name", label: "Danh mục A–Z" },
          ]}
        >
          <label className={labelCls}>
            Tình trạng tồn
            <select
              value={list.filters.extra.low_stock ?? ""}
              onChange={(e) => patchExtra({ low_stock: e.target.value })}
              className={`${inputCls} mt-1.5`}
            >
              <option value="">Tất cả</option>
              <option value="true">Chỉ sắp hết hàng</option>
            </select>
          </label>
          <label className={labelCls}>
            Còn hàng
            <select
              value={list.filters.extra.in_stock ?? ""}
              onChange={(e) => patchExtra({ in_stock: e.target.value })}
              className={`${inputCls} mt-1.5`}
            >
              <option value="">Tất cả</option>
              <option value="true">Còn hàng (&gt; 0)</option>
              <option value="false">Hết hàng (≤ 0)</option>
            </select>
          </label>
          {categories.length > 0 && (
            <label className={labelCls}>
              Danh mục
              <select
                value={list.filters.extra.category_id ?? ""}
                onChange={(e) =>
                  patchExtra({ category_id: e.target.value, category: e.target.value })
                }
                className={`${inputCls} mt-1.5`}
              >
                <option value="">Tất cả danh mục</option>
                {categories.map((c) => (
                  <option key={String(c.id)} value={String(c.id)}>
                    {textOf(pick(c, ["name", "code"]))}
                  </option>
                ))}
              </select>
            </label>
          )}
          <label className={labelCls}>
            Kho / Nhân sự phụ trách
            <select
              value={list.filters.extra.staff_id ?? ""}
              onChange={(e) => {
                const member = staff.find(
                  (m) => m.id !== null && String(m.id) === e.target.value,
                );
                patchExtra({
                  staff_id: e.target.value,
                  warehouse_id: member?.warehouseId
                    ? String(member.warehouseId)
                    : "",
                });
              }}
              className={`${inputCls} mt-1.5`}
            >
              <option value="">Tất cả kho</option>
              {staff
                .filter((m) => m.id !== null)
                .map((m) => (
                  <option key={m.id} value={String(m.id)}>
                    Kho {m.name}
                  </option>
                ))}
            </select>
          </label>
          {selectedWarehouse && (
            <label className={labelCls}>
              Kho đang lọc
              <span className="mt-1.5 flex h-11 items-center gap-2 rounded-xl border border-orange-500/40 bg-orange-500/10 px-3.5 text-sm text-emerald-50">
                <span className="min-w-0 flex-1 truncate">
                  {columns.find((c) => String(c.id) === selectedWarehouse)?.name ??
                    `Kho #${selectedWarehouse}`}
                </span>
                <button
                  type="button"
                  aria-label="Bỏ lọc kho"
                  onClick={() => patchExtra({ warehouse_id: "", staff_id: "" })}
                  className="flex size-8 shrink-0 items-center justify-center rounded-full hover:bg-white/10 hover:text-red-300"
                >
                  <X className="size-4" aria-hidden />
                </button>
              </span>
            </label>
          )}
        </FilterBar>
      </div>

      <div className="mt-4">
        {list.error && <Notice kind="error">{list.error}</Notice>}
      </div>

      <div className="mt-5">
        {list.loading && list.rows.length === 0 ? (
          <LoadingRow label="Đang tải tồn kho…" />
        ) : list.rows.length === 0 ? (
          <EmptyRow label="Không có dòng tồn nào khớp bộ lọc." />
        ) : (
          <div className={tableWrapCls}>
            <table className="w-full min-w-[860px] text-left text-sm">
              <thead>
                <tr className="border-b border-emerald-400/15 text-xs tracking-widest text-orange-400 uppercase">
                  <th className={thCls}>Sản phẩm</th>
                  {columns.map((col) => (
                    <th key={col.id} className={`${thCls} text-right tabular-nums`}>
                      Kho {col.name}
                    </th>
                  ))}
                  <th className={`${thCls} text-right tabular-nums`}>Tổng tồn</th>
                  <th className={`${thCls} text-right tabular-nums`}>Chuẩn bị giao</th>
                  <th className={`${thCls} text-right tabular-nums`}>Ngưỡng cảnh báo</th>
                </tr>
              </thead>
              <tbody>
                {list.rows.map((r, idx) => {
                  const variantId = idOf(
                    pick(r, ["product_variant_id", "variant_id", "id"]),
                  );
                  const total = toNumber(
                    pick(r, ["total_quantity", "quantity", "quantity_on_hand"]) ?? 0,
                  );
                  const preparing = toNumber(r.preparing_quantity ?? 0);
                  const unassigned = toNumber(r.unassigned_preparing_quantity ?? 0);
                  const alert = toNumber(r.stock_alert ?? 0);
                  const low = r.is_low_stock === true || (alert > 0 && total <= alert);
                  const cells = warehouseCells(r);
                  const productLabel = `${textOf(pick(r, ["product_name", "name"]))}${
                    r.volume_ml ? ` ${textOf(r.volume_ml)}ml` : ""
                  }`;
                  return (
                    <tr
                      key={String(variantId ?? idx)}
                      className={`border-b border-white/5 last:border-0 ${
                        low ? "bg-orange-500/[0.05]" : ""
                      }`}
                    >
                      <td className={tdCls}>
                        <p className="font-medium text-emerald-50">
                          {productLabel}
                          {low && (
                            <span className="ml-2 inline-flex items-center gap-1 rounded-full bg-orange-500/15 px-2 py-0.5 align-middle text-[11px] font-bold text-orange-300">
                              <TriangleAlert className="size-3" aria-hidden /> Sắp hết
                            </span>
                          )}
                        </p>
                        <p className="mt-0.5 text-xs text-emerald-100/55">
                          {textOf(r.sku)}
                          {Boolean(r.category_name) && ` · ${textOf(r.category_name)}`}
                        </p>
                      </td>
                      {columns.map((col) => {
                        const cell = cells.find(
                          (c) => idOf(pick(c, ["warehouse_id", "id"])) === col.id,
                        );
                        if (!cell) {
                          return (
                            <td
                              key={col.id}
                              className={`${tdCls} text-right tabular-nums text-emerald-100/35`}
                            >
                              —
                            </td>
                          );
                        }
                        const qty = toNumber(cell.quantity ?? 0);
                        const cellPreparing = toNumber(cell.preparing_quantity ?? 0);
                        const cellLow =
                          cell.is_low_stock === true || (alert > 0 && qty <= alert);
                        return (
                          <td key={col.id} className={`${tdCls} text-right tabular-nums`}>
                            <button
                              type="button"
                              disabled={variantId === null}
                              onClick={() =>
                                variantId !== null &&
                                setHistory({
                                  variantId,
                                  warehouseId: col.id,
                                  title: `${productLabel} · Kho ${col.name}`,
                                })
                              }
                              title="Xem lịch sử biến động tồn"
                              className={`inline-flex min-h-11 min-w-16 flex-col items-end justify-center rounded-xl px-3 py-1.5 transition hover:bg-white/5 disabled:opacity-50 ${
                                cellLow ? "bg-orange-500/10" : ""
                              }`}
                            >
                              <span
                                className={`font-black ${
                                  qty <= 0
                                    ? "text-red-300"
                                    : cellLow
                                      ? "text-orange-300"
                                      : "text-emerald-300"
                                }`}
                              >
                                {qty.toLocaleString("vi-VN")}
                              </span>
                              {cellPreparing > 0 && (
                                <span className="text-[11px] font-semibold whitespace-nowrap text-sky-300">
                                  Chuẩn bị giao {cellPreparing.toLocaleString("vi-VN")} chai
                                </span>
                              )}
                            </button>
                          </td>
                        );
                      })}
                      <td
                        className={`${tdCls} text-right tabular-nums font-black ${
                          total <= 0
                            ? "text-red-300"
                            : low
                              ? "text-orange-300"
                              : "text-emerald-50"
                        }`}
                      >
                        {total.toLocaleString("vi-VN")}
                      </td>
                      <td className={`${tdCls} text-right tabular-nums`}>
                        {preparing > 0 ? (
                          <>
                            <span className="font-bold text-sky-300">
                              {preparing.toLocaleString("vi-VN")} chai
                            </span>
                            {unassigned > 0 && (
                              <span className="block text-[11px] whitespace-nowrap text-amber-300">
                                {unassigned.toLocaleString("vi-VN")} chưa gán người giao
                              </span>
                            )}
                          </>
                        ) : (
                          <span className="text-emerald-100/40">0</span>
                        )}
                      </td>
                      <td className={`${tdCls} text-right tabular-nums text-emerald-100/60`}>
                        {alert.toLocaleString("vi-VN")}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
        <Pager list={list} />
      </div>

      {history && (
        <HistoryModal
          variantId={history.variantId}
          warehouseId={history.warehouseId}
          title={history.title}
          onClose={() => setHistory(null)}
          onUnauthorized={onUnauthorized}
        />
      )}
    </section>
  );
}
