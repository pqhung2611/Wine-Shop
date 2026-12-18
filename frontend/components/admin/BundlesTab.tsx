"use client";

/**
 * Combo & Gift Box admin against the bundle contract:
 *   GET|POST        /admin/bundles/            (?q=&category=&is_active=&page=&page_size=&sort=)
 *   GET|PATCH|DELETE /admin/bundles/<id>/      (PATCH components[] = full replace)
 *   POST multipart  /admin/bundles/<id>/images/ (field "image")
 * Fields: name, slug, category combo|gift-box, description,
 * short_description, image_url, price, is_active, is_featured, sort_order,
 * components[{variant_id, quantity}].
 */

import { useRef, useState, type FormEvent } from "react";
import {
  Gift,
  LoaderCircle,
  Package,
  Pencil,
  Plus,
  Save,
  Star,
  Trash2,
  Upload,
  X,
} from "lucide-react";
import {
  apiFetch,
  formatVND,
  resolveMediaUrl,
  toNumber,
  unwrapEnvelope,
} from "@/lib/api";
import { idOf, pick, textOf, type Row } from "@/lib/adminOps";
import {
  ActiveBadge,
  EmptyRow,
  LoadingRow,
  Notice,
  Toggle,
  boolOf,
  errorText,
  ghostBtnCls,
  inputCls,
  is401,
  labelCls,
  parseAmount,
  primaryBtnCls,
  slugify,
  smallBtnCls,
  str,
  textareaCls,
} from "./adminUi";
import { OpsModal } from "./opsUi";
import { deleteWithUndo, toastError, toastSuccess } from "./adminToast";
import { FilterBar, Pager, tableWrapCls, tdCls, thCls, useServerList } from "./listUi";
import VariantPicker from "./VariantPicker";

type ComponentRow = { key: string; variantId: string; label: string; quantity: string };

type BundleForm = {
  id?: number;
  name: string;
  slug: string;
  slugDirty: boolean;
  category: "combo" | "gift-box";
  short_description: string;
  description: string;
  price: string;
  image_url: string;
  is_active: boolean;
  is_featured: boolean;
  sort_order: string;
  components: ComponentRow[];
};

let uidSeq = 0;
const uid = () => `bundle-row-${++uidSeq}-${Date.now()}`;

const blankComponent = (): ComponentRow => ({
  key: uid(),
  variantId: "",
  label: "",
  quantity: "1",
});

const blankForm = (): BundleForm => ({
  name: "",
  slug: "",
  slugDirty: false,
  category: "combo",
  short_description: "",
  description: "",
  price: "",
  image_url: "",
  is_active: true,
  is_featured: false,
  sort_order: "0",
  components: [blankComponent()],
});

function categoryOf(row: Row): "combo" | "gift-box" {
  const raw = str(row.category).toLowerCase();
  if (raw.includes("gift")) return "gift-box";
  const detail = row.category_detail as Row | undefined;
  const code = str(pick(detail ?? {}, ["code", "slug"])).toLowerCase();
  return code.includes("gift") ? "gift-box" : "combo";
}

function componentsOf(row: Row): Row[] {
  if (Array.isArray(row.components)) return row.components as Row[];
  const variants = Array.isArray(row.variants) ? (row.variants as Row[]) : [];
  const withComponents = variants.find((v) => Array.isArray(v.components));
  return withComponents ? (withComponents.components as Row[]) : [];
}

function componentLabel(c: Row): string {
  const name = textOf(pick(c, ["product_name", "name", "sku"]));
  const volume = c.volume_ml ? ` ${textOf(c.volume_ml)}ml` : "";
  return `${name}${volume}`;
}

function componentSummary(row: Row): string {
  const components = componentsOf(row);
  if (components.length === 0) return "Chưa có thành phần";
  return components
    .map((c) => `${componentLabel(c)} × ${toNumber(c.quantity ?? 1).toLocaleString("vi-VN")}`)
    .join(" · ");
}

function thumbOf(row: Row): string {
  const direct = str(pick(row, ["image_url", "image"]));
  if (direct) return resolveMediaUrl(direct);
  const images = Array.isArray(row.images) ? (row.images as Row[]) : [];
  const first =
    images.find((i) => boolOf(i.is_thumbnail, false)) ?? images[0];
  return first ? resolveMediaUrl(str(pick(first, ["image_url", "url", "image"]))) : "";
}

function priceOf(row: Row): number {
  const direct = pick(row, ["price", "sale_price", "min_price"]);
  if (direct !== undefined) return toNumber(direct);
  const variants = Array.isArray(row.variants) ? (row.variants as Row[]) : [];
  return variants.length ? toNumber(variants[0].sale_price) : 0;
}

function formFromBundle(row: Row): BundleForm {
  const components = componentsOf(row).map((c) => ({
    key: uid(),
    variantId: String(idOf(pick(c, ["variant_id", "component_variant_id"])) ?? ""),
    label: componentLabel(c),
    quantity: String(toNumber(c.quantity ?? 1) || 1),
  }));
  return {
    id: idOf(row.id) ?? undefined,
    name: str(row.name),
    slug: str(row.slug),
    slugDirty: true,
    category: categoryOf(row),
    short_description: str(row.short_description),
    description: str(row.description),
    price: String(Math.round(priceOf(row)) || ""),
    image_url: str(pick(row, ["image_url"])),
    is_active: boolOf(row.is_active, true),
    is_featured: boolOf(row.is_featured, false),
    sort_order: str(row.sort_order ?? 0),
    components: components.length ? components : [blankComponent()],
  };
}

export default function BundlesTab({
  onUnauthorized,
  refreshNonce,
}: {
  onUnauthorized: () => void;
  refreshNonce: number;
}) {
  const list = useServerList("/admin/bundles/", { onUnauthorized, refreshNonce });
  const [form, setForm] = useState<BundleForm | null>(null);
  const [pendingFile, setPendingFile] = useState<File | null>(null);
  const [saving, setSaving] = useState(false);
  const [openingId, setOpeningId] = useState<number | null>(null);
  const [togglingId, setTogglingId] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  const patchForm = (partial: Partial<BundleForm>) =>
    setForm((f) => (f ? { ...f, ...partial } : f));

  const openCreate = () => {
    setForm(blankForm());
    setPendingFile(null);
    setError(null);
    setSuccess(null);
  };

  const openEdit = async (row: Row) => {
    const id = idOf(row.id);
    if (id === null) return;
    setOpeningId(id);
    setError(null);
    try {
      const detail = unwrapEnvelope<Row>(
        await apiFetch<unknown>(`/admin/bundles/${id}/`),
      );
      setForm(formFromBundle(detail?.id ? detail : row));
      setPendingFile(null);
    } catch (err) {
      if (is401(err)) return onUnauthorized();
      setError(errorText(err, "Không tải được chi tiết combo/gift box."));
    } finally {
      setOpeningId(null);
    }
  };

  const uploadImage = async (bundleId: number, file: File) => {
    const body = new FormData();
    body.append("image", file);
    await apiFetch<unknown>(`/admin/bundles/${bundleId}/images/`, {
      method: "POST",
      body,
    });
  };

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!form) return;
    setError(null);
    setSuccess(null);
    const components = form.components
      .filter((c) => c.variantId)
      .map((c) => ({
        variant_id: Number(c.variantId),
        quantity: Number(c.quantity),
      }));
    const price = parseAmount(form.price);
    if (!form.name.trim()) return setError("Nhập tên combo / gift box.");
    if (components.length === 0)
      return setError("Chọn ít nhất một thành phần (biến thể sản phẩm).");
    if (components.some((c) => !Number.isInteger(c.quantity) || c.quantity <= 0))
      return setError("Số lượng mỗi thành phần phải là số nguyên dương.");
    if (new Set(components.map((c) => c.variant_id)).size !== components.length)
      return setError("Một biến thể đang bị chọn trùng ở hai dòng thành phần.");
    if (price === null || price < 0) return setError("Nhập giá bán hợp lệ (≥ 0).");

    const payload = {
      name: form.name.trim(),
      slug: (form.slug.trim() || slugify(form.name)).toLowerCase(),
      category: form.category,
      short_description: form.short_description.trim(),
      description: form.description.trim(),
      image_url: form.image_url.trim(),
      price,
      is_active: form.is_active,
      is_featured: form.is_featured,
      sort_order: Number(form.sort_order) || 0,
      components,
    };
    setSaving(true);
    try {
      const saved = unwrapEnvelope<Row>(
        await apiFetch<unknown>(
          form.id ? `/admin/bundles/${form.id}/` : "/admin/bundles/",
          {
            method: form.id ? "PATCH" : "POST",
            body: JSON.stringify(payload),
          },
        ),
      );
      const savedId = idOf(saved?.id) ?? form.id;
      if (pendingFile && savedId) await uploadImage(savedId, pendingFile);
      setSuccess(
        form.id
          ? `Đã cập nhật “${payload.name}”.`
          : `Đã tạo “${payload.name}” (${form.category === "combo" ? "Combo" : "Gift Box"}).`,
      );
      toastSuccess(
        form.id
          ? `Đã cập nhật “${payload.name}”.`
          : `Đã tạo “${payload.name}” (${form.category === "combo" ? "Combo" : "Gift Box"}).`,
      );
      setForm(null);
      setPendingFile(null);
      list.reload();
    } catch (err) {
      if (is401(err)) return onUnauthorized();
      setError(errorText(err, "Lưu combo / gift box thất bại."));
      toastError(errorText(err, "Lưu combo / gift box thất bại."));
    } finally {
      setSaving(false);
    }
  };

  const remove = (row: Row) => {
    const id = idOf(row.id);
    if (id === null) return;
    setError(null);
    setSuccess(null);
    const index = list.rows.findIndex((r) => idOf(r.id) === id);
    const restoreRow = () =>
      list.setRows((prev) => {
        if (prev.some((r) => idOf(r.id) === id)) return prev;
        const next = [...prev];
        next.splice(Math.min(Math.max(index, 0), next.length), 0, row);
        return next;
      });
    list.setRows((prev) => prev.filter((r) => idOf(r.id) !== id));
    if (form?.id === id) setForm(null);
    deleteWithUndo({
      message: `Đã xóa “${textOf(row.name)}”. Sản phẩm sẽ ẩn khỏi trang bán hàng.`,
      perform: () => apiFetch(`/admin/bundles/${id}/`, { method: "DELETE" }),
      onUndone: restoreRow,
      onDone: () => list.reload(),
      onError: (err) => {
        restoreRow();
        if (is401(err)) onUnauthorized();
      },
    });
  };

  const toggleActive = async (row: Row) => {
    const id = idOf(row.id);
    if (id === null) return;
    const next = !boolOf(row.is_active, true);
    setTogglingId(id);
    setError(null);
    try {
      await apiFetch(`/admin/bundles/${id}/`, {
        method: "PATCH",
        body: JSON.stringify({ is_active: next }),
      });
      list.setRows((rows) =>
        rows.map((r) => (idOf(r.id) === id ? { ...r, is_active: next } : r)),
      );
      toastSuccess(
        `“${textOf(row.name)}” đã ${next ? "hiển thị" : "ẩn"} trên trang bán hàng.`,
      );
    } catch (err) {
      if (is401(err)) return onUnauthorized();
      setError(errorText(err, "Không đổi được trạng thái hiển thị."));
      toastError(errorText(err, "Không đổi được trạng thái hiển thị."));
    } finally {
      setTogglingId(null);
    }
  };

  return (
    <section>
      <div className="flex flex-wrap items-center gap-3">
        <div className="min-w-56 flex-1">
          <h2 className="flex items-center gap-2.5 text-2xl font-black tracking-tight text-white uppercase italic">
            <Gift className="size-6 text-orange-500" aria-hidden /> Combo &amp; Gift Box
          </h2>
          <p className="mt-1 text-sm text-emerald-100/60">
            Bundle không có tồn riêng — khi bán, hệ thống trừ tồn theo từng thành phần.
          </p>
        </div>
        <button type="button" onClick={openCreate} className={primaryBtnCls}>
          <Plus className="size-4" aria-hidden /> Thêm combo / gift box
        </button>
      </div>

      <div className="mt-5 space-y-4">
        {error && <Notice kind="error">{error}</Notice>}
        {success && <Notice kind="success">{success}</Notice>}
        {list.error && <Notice kind="error">{list.error}</Notice>}
      </div>

      {form && (
        <OpsModal title={form.id ? `Chi tiết: ${form.name || "combo / gift box"}` : "Tạo combo / gift box mới"} subtitle="Thành phần · Giá bán · Hình ảnh · Hiển thị" onClose={() => setForm(null)} maxWidth="max-w-4xl">
        <form onSubmit={submit} noValidate>
          <div className="flex flex-wrap items-center gap-3">
            <h3 className="flex-1 text-lg font-bold text-orange-50">
              {form.id ? `Sửa: ${form.name || "combo / gift box"}` : "Tạo combo / gift box mới"}
            </h3>
            <button
              type="button"
              aria-label="Đóng biểu mẫu"
              onClick={() => setForm(null)}
              className="flex size-10 items-center justify-center rounded-full border border-emerald-100/20 hover:bg-white/5"
            >
              <X className="size-4" aria-hidden />
            </button>
          </div>

          <div className="mt-5 grid gap-4 sm:grid-cols-2">
            <label className={labelCls}>
              Tên *
              <input
                value={form.name}
                onChange={(e) =>
                  patchForm({
                    name: e.target.value,
                    slug: form.slugDirty ? form.slug : slugify(e.target.value),
                  })
                }
                placeholder="VD: Combo 1 / Gift Box 1"
                className={`${inputCls} mt-1.5`}
              />
            </label>
            <label className={labelCls}>
              Slug (đường dẫn)
              <input
                value={form.slug}
                onChange={(e) => patchForm({ slug: e.target.value, slugDirty: true })}
                placeholder="combo-1"
                className={`${inputCls} mt-1.5`}
              />
            </label>
            <label className={labelCls}>
              Loại *
              <select
                value={form.category}
                onChange={(e) =>
                  patchForm({ category: e.target.value as BundleForm["category"] })
                }
                className={`${inputCls} mt-1.5`}
              >
                <option value="combo">Combo</option>
                <option value="gift-box">Gift Box</option>
              </select>
            </label>
            <label className={labelCls}>
              Giá bán (VNĐ) *
              <input
                value={form.price}
                onChange={(e) => patchForm({ price: e.target.value })}
                placeholder="VD: 420000 hoặc 420.000"
                inputMode="numeric"
                className={`${inputCls} mt-1.5`}
              />
            </label>
            <label className={`${labelCls} sm:col-span-2`}>
              Mô tả ngắn
              <input
                value={form.short_description}
                onChange={(e) => patchForm({ short_description: e.target.value })}
                placeholder="VD: 1 Jagermeister 700ml + 1 ly rock."
                className={`${inputCls} mt-1.5`}
              />
            </label>
            <label className={`${labelCls} sm:col-span-2`}>
              Mô tả chi tiết
              <textarea
                value={form.description}
                onChange={(e) => patchForm({ description: e.target.value })}
                rows={3}
                className={`${textareaCls} mt-1.5`}
              />
            </label>
            <label className={labelCls}>
              URL ảnh
              <input
                value={form.image_url}
                onChange={(e) => patchForm({ image_url: e.target.value })}
                placeholder="https://… (hoặc tải file bên cạnh)"
                className={`${inputCls} mt-1.5`}
              />
            </label>
            <div className={labelCls}>
              Ảnh từ máy
              <div className="mt-1.5 flex items-center gap-3">
                <input
                  ref={fileRef}
                  type="file"
                  accept="image/*"
                  className="sr-only"
                  aria-label="Chọn file ảnh combo / gift box"
                  onChange={(e) => setPendingFile(e.target.files?.[0] ?? null)}
                />
                <button
                  type="button"
                  onClick={() => fileRef.current?.click()}
                  className={ghostBtnCls}
                >
                  <Upload className="size-4" aria-hidden /> Chọn ảnh
                </button>
                <span className="min-w-0 truncate text-sm text-emerald-100/60">
                  {pendingFile
                    ? `${pendingFile.name} (tải lên khi lưu)`
                    : form.image_url
                      ? "Đang dùng URL ảnh"
                      : "Chưa chọn ảnh"}
                </span>
              </div>
            </div>
            <label className={labelCls}>
              Thứ tự hiển thị (sort)
              <input
                value={form.sort_order}
                onChange={(e) => patchForm({ sort_order: e.target.value })}
                inputMode="numeric"
                className={`${inputCls} mt-1.5`}
              />
            </label>
            <div className="flex flex-wrap items-end gap-x-6">
              <Toggle
                label="Hiển thị trên web"
                checked={form.is_active}
                onChange={(v) => patchForm({ is_active: v })}
              />
              <Toggle
                label="Nổi bật"
                checked={form.is_featured}
                onChange={(v) => patchForm({ is_featured: v })}
              />
            </div>
          </div>

          <div className="mt-6 border-t border-emerald-100/10 pt-5">
            <p className="text-sm font-semibold text-emerald-100/85">
              Thành phần * <span className="font-normal text-emerald-100/55">(chọn biến thể sản phẩm thường, kèm số lượng trong 1 bundle)</span>
            </p>
            <div className="mt-3 space-y-3">
              {form.components.map((c, idx) => (
                <div
                  key={c.key}
                  className="grid gap-3 sm:grid-cols-[1fr_130px_auto] sm:items-end"
                >
                  <div className={labelCls}>
                    Biến thể thành phần
                    <div className="mt-1.5">
                      <VariantPicker
                        value={c.variantId}
                        label={c.label}
                        onUnauthorized={onUnauthorized}
                        onChange={(variantId, label) =>
                          patchForm({
                            components: form.components.map((row, i) =>
                              i === idx ? { ...row, variantId, label } : row,
                            ),
                          })
                        }
                      />
                    </div>
                  </div>
                  <label className={labelCls}>
                    Số lượng
                    <input
                      value={c.quantity}
                      onChange={(e) =>
                        patchForm({
                          components: form.components.map((row, i) =>
                            i === idx ? { ...row, quantity: e.target.value } : row,
                          ),
                        })
                      }
                      inputMode="numeric"
                      className={`${inputCls} mt-1.5`}
                    />
                  </label>
                  <button
                    type="button"
                    aria-label="Xóa dòng thành phần"
                    disabled={form.components.length === 1}
                    onClick={() =>
                      patchForm({
                        components: form.components.filter((_, i) => i !== idx),
                      })
                    }
                    className="flex h-11 items-center justify-center rounded-full border border-emerald-100/20 px-3 text-emerald-100/70 transition hover:bg-white/5 hover:text-red-300 disabled:opacity-30"
                  >
                    <Trash2 className="size-4" aria-hidden />
                  </button>
                </div>
              ))}
            </div>
            <button
              type="button"
              onClick={() =>
                patchForm({ components: [...form.components, blankComponent()] })
              }
              className={`${smallBtnCls} mt-3`}
            >
              <Plus className="size-4" aria-hidden /> Thêm thành phần
            </button>
          </div>

          <div className="mt-7 flex flex-wrap gap-3 border-t border-emerald-100/10 pt-5">
            <button type="submit" disabled={saving} className={primaryBtnCls}>
              {saving ? (
                <LoaderCircle className="size-4 animate-spin" aria-hidden />
              ) : (
                <Save className="size-4" aria-hidden />
              )}
              {saving ? "Đang lưu…" : form.id ? "Lưu thay đổi" : "Tạo bundle"}
            </button>
            <button type="button" onClick={() => setForm(null)} className={ghostBtnCls}>
              Hủy
            </button>
          </div>
        </form>
        </OpsModal>
      )}

      <div className="mt-5">
        <FilterBar
          list={list}
          searchPlaceholder="Tìm theo tên, slug, SKU…"
          showStaff={false}
          showProduct={false}
          showDates={false}
          sortOptions={[
            { value: "", label: "Mặc định (thứ tự hiển thị)" },
            { value: "name", label: "Tên A–Z" },
            { value: "-name", label: "Tên Z–A" },
            { value: "sort_order", label: "Thứ tự hiển thị tăng dần" },
            { value: "-sort_order", label: "Thứ tự hiển thị giảm dần" },
            { value: "-created_at", label: "Mới tạo nhất" },
            { value: "-updated_at", label: "Mới sửa nhất" },
          ]}
        >
          <label className={labelCls}>
            Loại
            <select
              value={list.filters.extra.category ?? ""}
              onChange={(e) =>
                list.patch({ extra: { ...list.filters.extra, category: e.target.value } })
              }
              className={`${inputCls} mt-1.5`}
            >
              <option value="">Combo + Gift Box</option>
              <option value="combo">Combo</option>
              <option value="gift-box">Gift Box</option>
            </select>
          </label>
          <label className={labelCls}>
            Hiển thị
            <select
              value={list.filters.extra.is_active ?? ""}
              onChange={(e) =>
                list.patch({ extra: { ...list.filters.extra, is_active: e.target.value } })
              }
              className={`${inputCls} mt-1.5`}
            >
              <option value="">Tất cả</option>
              <option value="true">Đang hiển thị</option>
              <option value="false">Đang ẩn</option>
            </select>
          </label>
        </FilterBar>
      </div>

      <div className="mt-5">
        {list.loading && list.rows.length === 0 ? (
          <LoadingRow label="Đang tải combo / gift box…" />
        ) : list.rows.length === 0 ? (
          <EmptyRow label="Chưa có combo / gift box nào khớp bộ lọc. Bấm “Thêm combo / gift box” để tạo." />
        ) : (
          <div className={tableWrapCls}>
            <table className="w-full min-w-[900px] text-left text-sm">
              <thead>
                <tr className="border-b border-emerald-400/15 text-xs tracking-widest text-orange-400 uppercase">
                  <th className={thCls}>Bundle</th>
                  <th className={`${thCls} text-center`}>Loại</th>
                  <th className={thCls}>Thành phần</th>
                  <th className={`${thCls} text-right tabular-nums`}>Giá</th>
                  <th className={`${thCls} text-center`}>Hiển thị</th>
                  <th className={`${thCls} text-right tabular-nums`}>Thao tác</th>
                </tr>
              </thead>
              <tbody>
                {list.rows.map((row) => {
                  const id = idOf(row.id);
                  const thumb = thumbOf(row);
                  const active = boolOf(row.is_active, true);
                  return (
                    <tr key={String(row.id)} className="border-b border-white/5 last:border-0">
                      <td className={tdCls}>
                        <div className="flex items-center gap-3">
                          <div className="flex size-14 shrink-0 items-center justify-center overflow-hidden rounded-2xl bg-black/50">
                            {thumb ? (
                              // eslint-disable-next-line @next/next/no-img-element -- admin-entered image URLs, any domain
                              <img src={thumb} alt="" className="max-h-full max-w-full object-contain" />
                            ) : (
                              <Package className="size-6 text-emerald-100/35" aria-hidden />
                            )}
                          </div>
                          <div className="min-w-0">
                            <p className="flex flex-wrap items-center gap-2 font-semibold text-emerald-50">
                              {textOf(row.name)}
                              {boolOf(row.is_featured, false) && (
                                <span className="inline-flex items-center gap-1 rounded-full bg-orange-500/15 px-2 py-0.5 text-[11px] font-bold text-orange-300">
                                  <Star className="size-3" aria-hidden /> Nổi bật
                                </span>
                              )}
                            </p>
                            <p className="mt-0.5 truncate text-xs text-emerald-100/55">
                              {str(row.slug)} · sort {str(row.sort_order ?? 0)}
                            </p>
                          </div>
                        </div>
                      </td>
                      <td className={`${tdCls} text-center`}>
                        <span className="inline-flex rounded-full bg-orange-500/15 px-2.5 py-1 text-xs font-bold text-orange-300">
                          {categoryOf(row) === "combo" ? "Combo" : "Gift Box"}
                        </span>
                      </td>
                      <td className={`${tdCls} max-w-72 text-emerald-100/75`}>
                        {componentSummary(row)}
                      </td>
                      <td className={`${tdCls} text-right tabular-nums font-bold whitespace-nowrap text-orange-200`}>
                        {formatVND(priceOf(row))}
                      </td>
                      <td className={`${tdCls} text-center`}>
                        <div className="flex items-center justify-center gap-2">
                          <button
                            type="button"
                            role="switch"
                            aria-checked={active}
                            aria-label={`${active ? "Ẩn" : "Hiện"} ${textOf(row.name)}`}
                            disabled={id !== null && togglingId === id}
                            onClick={() => void toggleActive(row)}
                            className={`relative h-7 w-12 shrink-0 rounded-full transition disabled:opacity-50 ${active ? "bg-orange-500" : "bg-emerald-100/20"}`}
                          >
                            <span
                              aria-hidden
                              className={`absolute top-1 size-5 rounded-full bg-white transition-all ${active ? "left-6" : "left-1"}`}
                            />
                          </button>
                          <ActiveBadge active={active} />
                        </div>
                      </td>
                      <td className={tdCls}>
                        <div className="flex justify-end gap-2">
                          <button
                            type="button"
                            disabled={id !== null && openingId === id}
                            onClick={() => void openEdit(row)}
                            className={smallBtnCls}
                          >
                            {id !== null && openingId === id ? (
                              <LoaderCircle className="size-4 animate-spin" aria-hidden />
                            ) : (
                              <Pencil className="size-4" aria-hidden />
                            )}
                            Sửa
                          </button>
                          <button
                            type="button"
                            onClick={() => void remove(row)}
                            className={`${smallBtnCls} hover:text-red-300`}
                          >
                            <Trash2 className="size-4" aria-hidden />
                            Xóa
                          </button>
                        </div>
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
