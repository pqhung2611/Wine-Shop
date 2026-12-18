"use client";

/**
 * Purchases (create form + server-paginated history) and Transfers
 * (chia hàng form + server-paginated history). Lists filter by
 * q/status/date_from/date_to/staff/product/sort on the API.
 */

import { useEffect, useState, type FormEvent } from "react";
import { CircleAlert, LoaderCircle, PackagePlus, Plus, Trash2 } from "lucide-react";
import { apiFetch, formatDate, formatVND, toNumber } from "@/lib/api";
import { pick, textOf, type Row, type StaffMember } from "@/lib/adminOps";
import {
  EmptyRow,
  LoadingRow,
  Notice,
  errorText,
  inputCls,
  is401,
  labelCls,
  panelCls,
  smallBtnCls,
} from "./adminUi";
import { FilterBar, Pager, tableWrapCls, tdCls, thCls, useServerList } from "./listUi";
import TransferTab from "./TransferTab";
import VariantPicker from "./VariantPicker";
import { fetchCurrentBatch } from "@/lib/batch";

const PURCHASE_STATUS = [
  { value: "DRAFT", label: "Nháp" },
  { value: "ORDERED", label: "Đã đặt hàng" },
  { value: "RECEIVED", label: "Đã nhận hàng" },
  { value: "COMPLETED", label: "Hoàn thành" },
  { value: "CANCELLED", label: "Đã hủy" },
];

const TRANSFER_STATUS = [
  { value: "DRAFT", label: "Nháp" },
  { value: "IN_TRANSIT", label: "Đang chuyển" },
  { value: "COMPLETED", label: "Hoàn thành" },
  { value: "CANCELLED", label: "Đã hủy" },
];

function statusLabel(options: { value: string; label: string }[], row: Row): string {
  const code = textOf(pick(row, ["status_code", "status"]));
  return options.find((o) => o.value === code)?.label ?? code;
}

function itemsSummary(row: Row): string {
  const items = Array.isArray(row.items) ? (row.items as Row[]) : [];
  if (items.length === 0) return "—";
  return items
    .map(
      (i) =>
        `${textOf(pick(i, ["product_name_snapshot", "product_name", "sku_snapshot", "sku"]))} × ${toNumber(i.quantity ?? 1).toLocaleString("vi-VN")}`,
    )
    .join(" · ");
}

export function PurchasesSection({
  staff,
  onUnauthorized,
  refreshNonce,
  onPurchased,
}: {
  staff: StaffMember[];
  onUnauthorized: () => void;
  refreshNonce: number;
  onPurchased: () => void;
}) {
  const list = useServerList("/admin/purchases/", { onUnauthorized, refreshNonce });
  const [supplier, setSupplier] = useState("");
  const [warehouseId, setWarehouseId] = useState("");
  const [batch, setBatch] = useState("");
  const [discount, setDiscount] = useState("");
  const [importer, setImporter] = useState("");
  const [rows, setRows] = useState<
    { variantId: string; label: string; quantity: string; unitCost: string }[]
  >([{ variantId: "", label: "", quantity: "1", unitCost: "" }]);
  const [msg, setMsg] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  // Đợt nhập = đợt bán hiện tại: tự load đợt lớn nhất, vẫn sửa được.
  useEffect(() => {
    let cancelled = false;
    fetchCurrentBatch()
      .then((code) => {
        if (!cancelled && code) setBatch((b) => b || code);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [refreshNonce]);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setMsg(null);
    setError(null);
    const items = rows
      .filter((r) => r.variantId.trim() !== "")
      .map((r) => ({
        product_variant_id: Number(r.variantId),
        quantity: Number(r.quantity),
        unit_cost: Number(r.unitCost),
      }));
    if (
      items.length === 0 ||
      items.some(
        (i) =>
          !Number.isInteger(i.product_variant_id) ||
          i.product_variant_id <= 0 ||
          !Number.isInteger(i.quantity) ||
          i.quantity <= 0 ||
          Number.isNaN(i.unit_cost) ||
          i.unit_cost < 0,
      )
    ) {
      setError("Mỗi dòng nhập cần: biến thể hợp lệ, số lượng nguyên dương và giá vốn ≥ 0.");
      return;
    }
    setSubmitting(true);
    try {
      const importerStaff = staff.find((s) => s.name === importer);
      const warehouseStaff = staff.find(
        (s) => s.warehouseId !== null && String(s.warehouseId) === warehouseId,
      );
      await apiFetch("/admin/purchases/", {
        method: "POST",
        body: JSON.stringify({
          ...(supplier.trim() ? { supplier_name: supplier.trim() } : {}),
          ...(warehouseId.trim() ? { warehouse_id: Number(warehouseId) } : {}),
          ...(warehouseStaff ? { warehouse_name: warehouseStaff.name } : {}),
          ...(batch.trim()
            ? { batch_code: batch.trim(), purchase_batch: batch.trim() }
            : {}),
          ...(discount.trim() !== "" ? { discount_amount: Number(discount) } : {}),
          ...(importer
            ? {
                imported_by_name: importer,
                ...(importerStaff?.id ? { imported_by_id: importerStaff.id } : {}),
              }
            : {}),
          items,
        }),
      });
      setMsg("Đã ghi nhận phiếu nhập hàng. Lịch sử và tồn kho đã được làm mới.");
      setRows([{ variantId: "", label: "", quantity: "1", unitCost: "" }]);
      setDiscount("");
      list.reload();
      onPurchased();
    } catch (err) {
      if (is401(err)) return onUnauthorized();
      setError(errorText(err, "Nhập hàng thất bại."));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <section>
      <h2 className="text-2xl font-black tracking-tight text-white uppercase italic">
        Nhập hàng
      </h2>
      <p className="mt-1 text-sm text-emerald-100/60">
        Tạo phiếu nhập theo đợt, rồi tra cứu lịch sử nhập với lọc/phân trang trên máy chủ.
      </p>

      <div className={`${panelCls} mt-5 max-w-4xl`}>
        <h3 className="flex items-center gap-2.5 text-lg font-bold text-orange-50">
          <PackagePlus className="size-5 text-orange-500" aria-hidden /> Phiếu nhập hàng mới
        </h3>
        <form onSubmit={submit} noValidate className="mt-5 space-y-5">
          <div className="grid gap-4 sm:grid-cols-2">
            <label className={labelCls}>
              Nhà cung cấp (không bắt buộc)
              <input
                value={supplier}
                onChange={(e) => setSupplier(e.target.value)}
                placeholder="Tên nhà cung cấp"
                className={`${inputCls} mt-1.5`}
              />
            </label>
            <label className={labelCls}>
              Nhập vào kho của
              <select
                value={warehouseId}
                onChange={(e) => setWarehouseId(e.target.value)}
                className={`${inputCls} mt-1.5`}
              >
                <option value="">— Chưa chọn kho —</option>
                {staff
                  .filter((s) => s.warehouseId !== null)
                  .map((s) => (
                    <option key={s.name} value={String(s.warehouseId)}>
                      Kho {s.name} (#{s.warehouseId})
                    </option>
                  ))}
              </select>
              {staff.every((s) => s.warehouseId === null) && (
                <span className="mt-1.5 block text-xs text-orange-300">
                  Chưa có warehouse_id theo nhân viên từ máy chủ — phiếu nhập sẽ không gắn kho.
                </span>
              )}
            </label>
            <label className={labelCls}>
              Đợt (tự load đợt hiện tại, sửa được)
              <input
                value={batch}
                onChange={(e) => setBatch(e.target.value)}
                placeholder="Đợt hiện tại"
                className={`${inputCls} mt-1.5`}
              />
            </label>
            <label className={labelCls}>
              Chiết khấu (VNĐ)
              <input
                value={discount}
                onChange={(e) => setDiscount(e.target.value)}
                placeholder="0"
                inputMode="numeric"
                className={`${inputCls} mt-1.5`}
              />
            </label>
            <label className={labelCls}>
              Người nhập hàng
              <select
                value={importer}
                onChange={(e) => setImporter(e.target.value)}
                className={`${inputCls} mt-1.5`}
              >
                <option value="">— Chưa chọn —</option>
                {staff.map((s) => (
                  <option key={s.name} value={s.name}>
                    {s.name}
                  </option>
                ))}
              </select>
            </label>
          </div>

          <div className="space-y-3">
            <p className="text-sm font-medium text-emerald-100/80">Chi tiết nhập</p>
            {rows.map((row, idx) => (
              <div
                key={idx}
                className="grid gap-3 sm:grid-cols-[1fr_120px_170px_auto] sm:items-end"
              >
                <div className={labelCls}>
                  Biến thể sản phẩm *
                  <div className="mt-1.5">
                    <VariantPicker
                      value={row.variantId}
                      label={row.label}
                      onUnauthorized={onUnauthorized}
                      onChange={(variantId, label) =>
                        setRows((prev) =>
                          prev.map((r, i) => (i === idx ? { ...r, variantId, label } : r)),
                        )
                      }
                    />
                  </div>
                </div>
                <label className={labelCls}>
                  Số lượng *
                  <input
                    value={row.quantity}
                    onChange={(e) =>
                      setRows((prev) =>
                        prev.map((r, i) => (i === idx ? { ...r, quantity: e.target.value } : r)),
                      )
                    }
                    inputMode="numeric"
                    className={`${inputCls} mt-1.5`}
                  />
                </label>
                <label className={labelCls}>
                  Giá vốn / đơn vị *
                  <input
                    value={row.unitCost}
                    onChange={(e) =>
                      setRows((prev) =>
                        prev.map((r, i) => (i === idx ? { ...r, unitCost: e.target.value } : r)),
                      )
                    }
                    placeholder="VD: 350000"
                    inputMode="numeric"
                    className={`${inputCls} mt-1.5`}
                  />
                </label>
                <button
                  type="button"
                  aria-label="Xóa dòng nhập"
                  disabled={rows.length === 1}
                  onClick={() => setRows((prev) => prev.filter((_, i) => i !== idx))}
                  className="flex h-11 items-center justify-center rounded-full border border-emerald-100/20 px-3 text-emerald-100/70 transition hover:bg-white/5 hover:text-red-300 disabled:opacity-30"
                >
                  <Trash2 className="size-4" aria-hidden />
                </button>
              </div>
            ))}
            <button
              type="button"
              onClick={() =>
                setRows((prev) => [
                  ...prev,
                  { variantId: "", label: "", quantity: "1", unitCost: "" },
                ])
              }
              className={smallBtnCls}
            >
              <Plus className="size-4" aria-hidden /> Thêm dòng
            </button>
          </div>

          {error && (
            <p
              role="alert"
              className="flex gap-2 rounded-xl border border-red-400/40 bg-red-400/10 px-3.5 py-3 text-sm text-red-200"
            >
              <CircleAlert className="mt-0.5 size-4 shrink-0" aria-hidden /> {error}
            </p>
          )}
          {msg && <Notice kind="success">{msg}</Notice>}

          <button
            type="submit"
            disabled={submitting}
            className="flex h-12 w-full items-center justify-center gap-2 rounded-full bg-orange-500 font-semibold text-emerald-950 transition hover:bg-orange-400 disabled:opacity-50"
          >
            {submitting && <LoaderCircle className="size-5 animate-spin" aria-hidden />}
            {submitting ? "Đang ghi phiếu…" : "Ghi nhận nhập hàng"}
          </button>
        </form>
      </div>

      <h3 className="mt-10 text-xl font-black tracking-tight text-white uppercase italic">
        Lịch sử nhập hàng
      </h3>
      <div className="mt-4">
        <FilterBar
          list={list}
          searchPlaceholder="Mã phiếu, nhà cung cấp, kho, đợt, sản phẩm…"
          statusOptions={PURCHASE_STATUS}
          staff={staff}
          sortOptions={[
            { value: "", label: "Mới nhất trước" },
            { value: "purchase_date", label: "Ngày nhập cũ → mới" },
            { value: "-total_amount", label: "Tổng tiền cao → thấp" },
            { value: "total_amount", label: "Tổng tiền thấp → cao" },
          ]}
        />
      </div>
      <div className="mt-4">{list.error && <Notice kind="error">{list.error}</Notice>}</div>
      <div className="mt-5">
        {list.loading && list.rows.length === 0 ? (
          <LoadingRow label="Đang tải lịch sử nhập hàng…" />
        ) : list.rows.length === 0 ? (
          <EmptyRow label="Không có phiếu nhập nào khớp bộ lọc." />
        ) : (
          <div className={tableWrapCls}>
            <table className="w-full min-w-[940px] text-left text-sm">
              <thead>
                <tr className="border-b border-emerald-400/15 text-xs tracking-widest text-orange-400 uppercase">
                  <th className={thCls}>Phiếu / Ngày</th>
                  <th className={thCls}>Nhà cung cấp · Kho · Đợt</th>
                  <th className={thCls}>Chi tiết</th>
                  <th className={`${thCls} text-center`}>Trạng thái</th>
                  <th className={`${thCls} text-right tabular-nums`}>Tổng tiền</th>
                </tr>
              </thead>
              <tbody>
                {list.rows.map((r) => (
                  <tr key={String(r.id)} className="border-b border-white/5 last:border-0">
                    <td className={tdCls}>
                      <p className="font-semibold whitespace-nowrap text-emerald-50">
                        {textOf(r.purchase_no ?? `#${textOf(r.id)}`)}
                      </p>
                      <p className="mt-0.5 text-xs whitespace-nowrap text-emerald-100/55">
                        {formatDate(pick(r, ["purchase_date", "created_at"]))}
                      </p>
                    </td>
                    <td className={`${tdCls} text-emerald-100/75`}>
                      {[
                        textOf(r.supplier_name_snapshot),
                        textOf(r.warehouse_name_snapshot),
                        textOf(r.batch_code),
                      ]
                        .filter((v) => v !== "—")
                        .join(" · ") || "—"}
                    </td>
                    <td className={`${tdCls} max-w-80 text-emerald-100/75`}>
                      <span className="line-clamp-2">{itemsSummary(r)}</span>
                    </td>
                    <td className={`${tdCls} text-center`}>
                      <span className="inline-flex rounded-full bg-emerald-400/15 px-2.5 py-1 text-xs font-bold whitespace-nowrap text-emerald-300">
                        {statusLabel(PURCHASE_STATUS, r)}
                      </span>
                      {r.is_cash_returned === true && (
                        <span className="ml-1.5 inline-flex rounded-full bg-orange-500/15 px-2.5 py-1 text-xs font-bold whitespace-nowrap text-orange-300">
                          Đã chuyển lại tiền
                        </span>
                      )}
                    </td>
                    <td className={`${tdCls} text-right tabular-nums font-bold whitespace-nowrap text-orange-200`}>
                      {formatVND(pick(r, ["total_amount", "total"]) ?? 0)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        <Pager list={list} />
      </div>
    </section>
  );
}

export function TransfersSection({
  staff,
  onUnauthorized,
  refreshNonce,
  onTransferred,
}: {
  staff: StaffMember[];
  onUnauthorized: () => void;
  refreshNonce: number;
  onTransferred: () => void;
}) {
  const list = useServerList("/admin/transfers/", { onUnauthorized, refreshNonce });

  return (
    <section>
      <TransferTab
        staff={staff}
        onUnauthorized={onUnauthorized}
        onTransferred={() => {
          list.reload();
          onTransferred();
        }}
      />

      <h3 className="mt-10 text-xl font-black tracking-tight text-white uppercase italic">
        Lịch sử chia hàng
      </h3>
      <div className="mt-4">
        <FilterBar
          list={list}
          searchPlaceholder="Mã phiếu, kho nguồn/đích, sản phẩm, ghi chú…"
          statusOptions={TRANSFER_STATUS}
          staff={staff}
          sortOptions={[
            { value: "", label: "Mới nhất trước" },
            { value: "transfer_date", label: "Ngày chia cũ → mới" },
            { value: "transfer_no", label: "Mã phiếu A–Z" },
          ]}
        />
      </div>
      <div className="mt-4">{list.error && <Notice kind="error">{list.error}</Notice>}</div>
      <div className="mt-5">
        {list.loading && list.rows.length === 0 ? (
          <LoadingRow label="Đang tải lịch sử chia hàng…" />
        ) : list.rows.length === 0 ? (
          <EmptyRow label="Không có phiếu chia hàng nào khớp bộ lọc." />
        ) : (
          <div className={tableWrapCls}>
            <table className="w-full min-w-[900px] text-left text-sm">
              <thead>
                <tr className="border-b border-emerald-400/15 text-xs tracking-widest text-orange-400 uppercase">
                  <th className={thCls}>Phiếu / Ngày</th>
                  <th className={thCls}>Từ kho → Sang kho</th>
                  <th className={thCls}>Chi tiết</th>
                  <th className={`${thCls} text-center`}>Trạng thái</th>
                  <th className={thCls}>Ghi chú</th>
                </tr>
              </thead>
              <tbody>
                {list.rows.map((r) => (
                  <tr key={String(r.id)} className="border-b border-white/5 last:border-0">
                    <td className={tdCls}>
                      <p className="font-semibold whitespace-nowrap text-emerald-50">
                        {textOf(r.transfer_no ?? `#${textOf(r.id)}`)}
                      </p>
                      <p className="mt-0.5 text-xs whitespace-nowrap text-emerald-100/55">
                        {formatDate(pick(r, ["transfer_date", "created_at"]))}
                      </p>
                    </td>
                    <td className={`${tdCls} whitespace-nowrap text-emerald-100/80`}>
                      {textOf(r.source_warehouse_snapshot)}{" "}
                      <span className="text-orange-400">→</span>{" "}
                      {textOf(r.destination_warehouse_snapshot)}
                    </td>
                    <td className={`${tdCls} max-w-80 text-emerald-100/75`}>
                      <span className="line-clamp-2">{itemsSummary(r)}</span>
                    </td>
                    <td className={`${tdCls} text-center`}>
                      <span className="inline-flex rounded-full bg-emerald-400/15 px-2.5 py-1 text-xs font-bold whitespace-nowrap text-emerald-300">
                        {statusLabel(TRANSFER_STATUS, r)}
                      </span>
                    </td>
                    <td className={`${tdCls} max-w-56 text-emerald-100/65`}>
                      <span className="line-clamp-2">{textOf(r.note)}</span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        <Pager list={list} />
      </div>
    </section>
  );
}
