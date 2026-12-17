"use client";

/** Inventory: per-person warehouse cards (from overview) + server-paginated table. */

import { formatVND, toNumber } from "@/lib/api";
import { inventoryQty, pick, textOf, type Row, type StaffMember } from "@/lib/adminOps";
import { EmptyRow, LoadingRow, Notice, inputCls, labelCls } from "./adminUi";
import { FilterBar, Pager, tableWrapCls, tdCls, thCls, useServerList } from "./listUi";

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
  const list = useServerList("/admin/inventory/", { onUnauthorized, refreshNonce });
  const owner = list.filters.staff;

  return (
    <section>
      <h2 className="text-2xl font-black tracking-tight text-white uppercase italic">
        Tồn kho theo người
      </h2>
      <p className="mt-1 text-sm text-emerald-100/60">
        Mỗi người giữ một kho. Bấm vào thẻ kho để lọc, bảng bên dưới lọc/phân trang trên
        máy chủ.
      </p>

      {warehouses.length > 0 && (
        <div className="mt-5 grid gap-4 sm:grid-cols-3">
          {warehouses.map((w) => {
            const name = textOf(pick(w, ["staff_name", "warehouse_name"]));
            const selected = owner === name;
            return (
              <button
                key={textOf(w.warehouse_id)}
                type="button"
                aria-pressed={selected}
                onClick={() => list.patch({ staff: selected ? "" : name })}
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
          searchPlaceholder="Tên sản phẩm, SKU, kho, người giữ…"
          staff={staff}
          sortOptions={[
            { value: "", label: "Mặc định (kho, SKU)" },
            { value: "quantity", label: "Tồn ít → nhiều" },
            { value: "-quantity", label: "Tồn nhiều → ít" },
            { value: "product_name", label: "Tên sản phẩm A–Z" },
            { value: "-updated_at", label: "Mới cập nhật nhất" },
          ]}
        >
          <label className={labelCls}>
            Tình trạng tồn
            <select
              value={list.filters.extra.low_stock ?? ""}
              onChange={(e) =>
                list.patch({
                  extra: { ...list.filters.extra, low_stock: e.target.value },
                })
              }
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
              onChange={(e) =>
                list.patch({
                  extra: { ...list.filters.extra, in_stock: e.target.value },
                })
              }
              className={`${inputCls} mt-1.5`}
            >
              <option value="">Tất cả</option>
              <option value="true">Còn hàng (&gt; 0)</option>
              <option value="false">Hết hàng (≤ 0)</option>
            </select>
          </label>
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
                  <th className={thCls}>SKU</th>
                  <th className={thCls}>Kho / Người giữ</th>
                  <th className={`${thCls} text-right`}>Tồn</th>
                  <th className={`${thCls} text-right`}>Ngưỡng cảnh báo</th>
                  <th className={`${thCls} text-right`}>Giá vốn</th>
                  <th className={`${thCls} text-right`}>Giá bán</th>
                </tr>
              </thead>
              <tbody>
                {list.rows.map((r, idx) => {
                  const qty = inventoryQty(r);
                  const alert = toNumber(r.stock_alert);
                  const low = r.is_low_stock === true || qty <= alert;
                  return (
                    <tr key={String(r.id ?? idx)} className="border-b border-white/5 last:border-0">
                      <td className={`${tdCls} font-medium text-emerald-50`}>
                        {textOf(pick(r, ["product_name", "product", "name"]))}
                        {r.volume_ml ? (
                          <span className="text-emerald-100/55"> {textOf(r.volume_ml)}ml</span>
                        ) : null}
                      </td>
                      <td className={`${tdCls} text-emerald-100/70`}>{textOf(r.sku)}</td>
                      <td className={`${tdCls} text-emerald-100/75`}>
                        {textOf(pick(r, ["staff_name", "person_name", "warehouse_name"]))}
                      </td>
                      <td
                        className={`${tdCls} text-right font-black ${qty <= 0 ? "text-red-300" : low ? "text-orange-300" : "text-emerald-300"}`}
                      >
                        {qty.toLocaleString("vi-VN")}
                      </td>
                      <td className={`${tdCls} text-right text-emerald-100/60`}>
                        {alert.toLocaleString("vi-VN")}
                      </td>
                      <td className={`${tdCls} text-right whitespace-nowrap text-emerald-100/70`}>
                        {r.cost_price !== undefined && r.cost_price !== null
                          ? formatVND(r.cost_price)
                          : "—"}
                      </td>
                      <td className={`${tdCls} text-right whitespace-nowrap text-emerald-100/80`}>
                        {r.sale_price !== undefined && r.sale_price !== null
                          ? formatVND(r.sale_price)
                          : "—"}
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
    </section>
  );
}
