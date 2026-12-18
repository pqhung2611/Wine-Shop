"use client";

/**
 * Admin Catalog CRUD against the backend contract:
 *   GET/POST   /admin/products/            (?search=&category=)
 *   GET/PATCH/DELETE /admin/products/<id>/ (DELETE = soft delete)
 *   POST multipart   /admin/products/<id>/images/   (field "image")
 *   DELETE           /admin/product-images/<id>/
 * Category/brand options come from /admin/masterdata/{categories,brands}/.
 */

import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import {
  ImagePlus,
  Link2,
  LoaderCircle,
  Package,
  Pencil,
  Plus,
  RefreshCw,
  Save,
  Search,
  Star,
  Trash2,
  Upload,
  X,
} from "lucide-react";
import {
  apiFetch,
  asList,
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
  fkId,
  flattenTree,
  ghostBtnCls,
  inputCls,
  is401,
  labelCls,
  parseAmount,
  primaryBtnCls,
  rowName,
  slugify,
  smallBtnCls,
  str,
  textareaCls,
} from "./adminUi";
import { OpsModal } from "./opsUi";
import { deleteWithUndo, toastError, toastSuccess } from "./adminToast";
import { useSessionState } from "./listUi";

type VariantForm = {
  key: string;
  id?: number;
  sku: string;
  volume_ml: string;
  sale_price: string;
  cost_price: string;
  is_active: boolean;
};

type ImageForm = {
  key: string;
  id?: number;
  image_url: string;
  is_thumbnail: boolean;
  display_order: string;
};

type ProductForm = {
  id?: number;
  name: string;
  slug: string;
  slugDirty: boolean;
  category_id: string;
  brand_id: string;
  short_description: string;
  description: string;
  is_active: boolean;
  is_featured: boolean;
  sort_order: string;
  variants: VariantForm[];
  images: ImageForm[];
};

type PendingFile = { key: string; file: File; preview: string };

let uidSeq = 0;
const uid = () => `row-${++uidSeq}-${Date.now()}`;

const blankVariant = (): VariantForm => ({
  key: uid(),
  sku: "",
  volume_ml: "",
  sale_price: "",
  cost_price: "",
  is_active: true,
});

const blankForm = (): ProductForm => ({
  name: "",
  slug: "",
  slugDirty: false,
  category_id: "",
  brand_id: "",
  short_description: "",
  description: "",
  is_active: true,
  is_featured: false,
  sort_order: "0",
  variants: [blankVariant()],
  images: [],
});

function imageUrlOf(row: Row): string {
  return str(pick(row, ["image_url", "url", "image"]));
}

function formFromProduct(row: Row): ProductForm {
  const variants = Array.isArray(row.variants) ? (row.variants as Row[]) : [];
  const images = Array.isArray(row.images) ? (row.images as Row[]) : [];
  return {
    id: idOf(row.id) ?? undefined,
    name: str(row.name),
    slug: str(row.slug),
    // Keep the existing slug stable when only the name is edited.
    slugDirty: true,
    category_id: fkId(row, "category") ? String(fkId(row, "category")) : "",
    brand_id: fkId(row, "brand") ? String(fkId(row, "brand")) : "",
    short_description: str(row.short_description),
    description: str(row.description),
    is_active: boolOf(row.is_active, true),
    is_featured: boolOf(row.is_featured, false),
    sort_order: str(row.sort_order ?? 0),
    variants: variants.length
      ? variants.map((v) => ({
          key: uid(),
          id: idOf(v.id) ?? undefined,
          sku: str(v.sku),
          volume_ml: v.volume_ml === null || v.volume_ml === undefined ? "" : str(v.volume_ml),
          // Backend decimals arrive as "400000.00"; show plain integers.
          sale_price: v.sale_price === null || v.sale_price === undefined ? "" : String(toNumber(v.sale_price)),
          cost_price: v.cost_price === null || v.cost_price === undefined ? "" : String(toNumber(v.cost_price)),
          is_active: boolOf(v.is_active, true),
        }))
      : [blankVariant()],
    images: images
      .map((img, i) => ({
        key: uid(),
        id: idOf(img.id) ?? undefined,
        image_url: imageUrlOf(img),
        is_thumbnail: boolOf(img.is_thumbnail, false),
        display_order: str(img.display_order ?? i),
      }))
      .filter((img) => img.image_url !== ""),
  };
}

/** Pull an image record out of an upload response of unknown exact shape. */
function imageFromUpload(data: unknown): ImageForm | null {
  const toForm = (row: Row): ImageForm | null => {
    const url = imageUrlOf(row);
    if (!url) return null;
    return {
      key: uid(),
      id: idOf(row.id) ?? undefined,
      image_url: url,
      is_thumbnail: boolOf(row.is_thumbnail, false),
      display_order: str(row.display_order ?? 0),
    };
  };
  if (Array.isArray(data)) {
    for (let i = data.length - 1; i >= 0; i--) {
      const form = toForm(data[i] as Row);
      if (form) return form;
    }
    return null;
  }
  if (data && typeof data === "object") {
    const obj = data as Row;
    const direct = toForm(obj);
    if (direct) return direct;
    if (Array.isArray(obj.images)) return imageFromUpload(obj.images);
    if (obj.image && typeof obj.image === "object") return toForm(obj.image as Row);
  }
  return null;
}

export default function CatalogTab({ onUnauthorized }: { onUnauthorized: () => void }) {
  const [products, setProducts] = useState<Row[]>([]);
  const [categories, setCategories] = useState<Row[]>([]);
  const [brands, setBrands] = useState<Row[]>([]);
  const [query, setQuery] = useSessionState("catalog:query", "");
  const [categoryFilter, setCategoryFilter] = useState("");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);

  const [form, setForm] = useState<ProductForm | null>(null);
  const [saving, setSaving] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [pendingFiles, setPendingFiles] = useState<PendingFile[]>([]);
  const [newImageUrl, setNewImageUrl] = useState("");
  const [openingId, setOpeningId] = useState<number | null>(null);
  const [togglingId, setTogglingId] = useState<number | null>(null);
  const [deletingImageKey, setDeletingImageKey] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const categoryTree = useMemo(() => flattenTree(categories), [categories]);
  const categoryNameById = useMemo(
    () => new Map(categories.map((c) => [idOf(c.id), rowName(c)])),
    [categories],
  );
  const brandNameById = useMemo(
    () => new Map(brands.map((b) => [idOf(b.id), rowName(b)])),
    [brands],
  );

  const loadProducts = useCallback(async () => {
    setLoading(true);
    try {
      const params = new URLSearchParams({ page_size: "100", is_bundle: "false" });
      if (query.trim()) params.set("search", query.trim());
      if (categoryFilter) params.set("category", categoryFilter);
      const data = await apiFetch<unknown>(`/admin/products/?${params.toString()}`);
      setProducts(asList<Row>(data));
      setError(null);
    } catch (err) {
      if (is401(err)) return onUnauthorized();
      setError(errorText(err, "Không tải được danh sách sản phẩm."));
    } finally {
      setLoading(false);
    }
  }, [query, categoryFilter, onUnauthorized]);

  // Debounced search/filter; also performs the first load.
  useEffect(() => {
    const t = setTimeout(() => void loadProducts(), 300);
    return () => clearTimeout(t);
  }, [loadProducts]);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      const [catRes, brandRes] = await Promise.allSettled([
        apiFetch<unknown>("/admin/masterdata/categories/?page_size=100"),
        apiFetch<unknown>("/admin/masterdata/brands/?page_size=100"),
      ]);
      if (cancelled) return;
      if (
        (catRes.status === "rejected" && is401(catRes.reason)) ||
        (brandRes.status === "rejected" && is401(brandRes.reason))
      ) {
        return onUnauthorized();
      }
      if (catRes.status === "fulfilled") setCategories(asList<Row>(catRes.value));
      if (brandRes.status === "fulfilled") setBrands(asList<Row>(brandRes.value));
      const problems: string[] = [];
      if (catRes.status === "rejected")
        problems.push(`Loại sản phẩm: ${errorText(catRes.reason, "lỗi tải dữ liệu")}`);
      if (brandRes.status === "rejected")
        problems.push(`Thương hiệu: ${errorText(brandRes.reason, "lỗi tải dữ liệu")}`);
      if (problems.length) setError(problems.join(" · "));
    })();
    return () => {
      cancelled = true;
    };
  }, [onUnauthorized]);

  const patchForm = (patch: Partial<ProductForm>) =>
    setForm((f) => (f ? { ...f, ...patch } : f));

  const clearPending = useCallback(() => {
    setPendingFiles((prev) => {
      prev.forEach((p) => URL.revokeObjectURL(p.preview));
      return [];
    });
  }, []);

  const openCreate = () => {
    clearPending();
    setNewImageUrl("");
    setMsg(null);
    setForm(blankForm());
  };

  const openEdit = async (row: Row) => {
    const id = idOf(row.id);
    clearPending();
    setNewImageUrl("");
    setMsg(null);
    if (id === null) {
      setForm(formFromProduct(row));
      return;
    }
    setOpeningId(id);
    try {
      const detail = unwrapEnvelope<Row>(await apiFetch<unknown>(`/admin/products/${id}/`));
      setForm(formFromProduct(detail && typeof detail === "object" ? detail : row));
    } catch (err) {
      if (is401(err)) return onUnauthorized();
      // List rows usually already carry variants/images; edit from those.
      setForm(formFromProduct(row));
      setError(
        `Không tải được chi tiết sản phẩm (${errorText(err, "lỗi")}) — đang sửa theo dữ liệu danh sách.`,
      );
    } finally {
      setOpeningId(null);
    }
  };

  const closeForm = () => {
    clearPending();
    setForm(null);
    setNewImageUrl("");
  };

  const uploadFile = async (productId: number, file: File): Promise<ImageForm | null> => {
    const body = new FormData();
    body.append("image", file);
    const data = await apiFetch<unknown>(`/admin/products/${productId}/images/`, {
      method: "POST",
      body,
    });
    return imageFromUpload(unwrapEnvelope(data));
  };

  const onPickFiles = async (files: FileList | null) => {
    if (!files || files.length === 0 || !form) return;
    const picked = Array.from(files).filter((f) => f.type.startsWith("image/"));
    if (picked.length === 0) {
      setError("Chỉ chọn được file ảnh (JPG, PNG, WebP…).");
      return;
    }
    setError(null);
    if (!form.id) {
      // No product id yet: queue the files, upload right after creation.
      setPendingFiles((prev) => [
        ...prev,
        ...picked.map((file) => ({ key: uid(), file, preview: URL.createObjectURL(file) })),
      ]);
      return;
    }
    setUploading(true);
    try {
      const uploaded: ImageForm[] = [];
      for (const file of picked) {
        const image = await uploadFile(form.id, file);
        if (image) uploaded.push(image);
      }
      if (uploaded.length) {
        setForm((f) => {
          if (!f) return f;
          const images = [...f.images, ...uploaded];
          if (!images.some((i) => i.is_thumbnail)) images[0] = { ...images[0], is_thumbnail: true };
          return { ...f, images };
        });
        setMsg(`Đã tải lên ${uploaded.length} ảnh.`);
      } else {
        // Upload accepted but the response shape was not recognized:
        // re-read the product so the image list reflects the backend.
        const detail = unwrapEnvelope<Row>(
          await apiFetch<unknown>(`/admin/products/${form.id}/`),
        );
        setForm((f) => (f ? { ...f, images: formFromProduct(detail).images } : f));
        setMsg("Đã tải ảnh lên và làm mới danh sách ảnh.");
      }
    } catch (err) {
      if (is401(err)) return onUnauthorized();
      setError(errorText(err, "Tải ảnh lên thất bại."));
    } finally {
      setUploading(false);
      if (fileInputRef.current) fileInputRef.current.value = "";
    }
  };

  const addImageUrl = () => {
    let url = newImageUrl.trim();
    if (!url || !form) return;
    if (/^media\//i.test(url)) url = `/${url}`;
    if (!/^(https?:\/\/|\/)/i.test(url) || url.startsWith("//")) {
      setError("URL ảnh phải bắt đầu bằng http://, https:// hoặc /media/…");
      return;
    }
    setError(null);
    patchForm({
      images: [
        ...form.images,
        {
          key: uid(),
          image_url: url,
          is_thumbnail: form.images.length === 0,
          display_order: String(form.images.length),
        },
      ],
    });
    setNewImageUrl("");
  };

  const removeImage = async (image: ImageForm) => {
    if (!form) return;
    if (image.id !== undefined) {
      if (
        !window.confirm(
          "Xóa ảnh này khỏi sản phẩm? Ảnh sẽ bị xóa ngay trên hệ thống, kể cả khi bạn chưa bấm Lưu.",
        )
      ) {
        return;
      }
      setDeletingImageKey(image.key);
      try {
        await apiFetch(`/admin/product-images/${image.id}/`, { method: "DELETE" });
        toastSuccess("Đã xóa ảnh khỏi sản phẩm.");
      } catch (err) {
        if (is401(err)) return onUnauthorized();
        setError(errorText(err, "Xóa ảnh thất bại."));
        toastError(errorText(err, "Xóa ảnh thất bại."));
        return;
      } finally {
        setDeletingImageKey(null);
      }
    }
    setForm((f) => {
      if (!f) return f;
      const images = f.images.filter((i) => i.key !== image.key);
      if (images.length && !images.some((i) => i.is_thumbnail)) {
        images[0] = { ...images[0], is_thumbnail: true };
      }
      return { ...f, images };
    });
  };

  const setThumbnail = (key: string) =>
    setForm((f) =>
      f
        ? { ...f, images: f.images.map((i) => ({ ...i, is_thumbnail: i.key === key })) }
        : f,
    );

  const save = async (e: FormEvent) => {
    e.preventDefault();
    if (!form || saving) return;
    setError(null);
    setMsg(null);

    const name = form.name.trim();
    if (!name) return setError("Tên sản phẩm không được để trống.");
    const slug = slugify(form.slug.trim() || name);
    if (!slug) return setError("Slug không hợp lệ — nhập slug gồm chữ thường, số và dấu gạch ngang.");
    if (!form.category_id) return setError("Chọn loại sản phẩm (bắt buộc).");
    if (!form.brand_id) return setError("Chọn thương hiệu (bắt buộc).");

    const variantRows = form.variants.filter(
      (v) => v.sku.trim() || v.volume_ml.trim() || v.sale_price.trim() || v.cost_price.trim(),
    );
    if (variantRows.length === 0) {
      return setError("Sản phẩm cần ít nhất một biến thể (dung tích / giá bán) để bán được.");
    }
    const variants: Row[] = [];
    const seenSku = new Set<string>();
    for (const [idx, v] of variantRows.entries()) {
      const salePrice = parseAmount(v.sale_price);
      if (salePrice === null || salePrice < 0) {
        return setError(`Biến thể ${idx + 1}: giá bán phải là số ≥ 0.`);
      }
      const costPrice = v.cost_price.trim() ? parseAmount(v.cost_price) : 0;
      if (costPrice === null || costPrice < 0) {
        return setError(`Biến thể ${idx + 1}: giá vốn phải là số ≥ 0.`);
      }
      const volume = v.volume_ml.trim() ? parseAmount(v.volume_ml) : null;
      if (v.volume_ml.trim() && (volume === null || volume <= 0)) {
        return setError(`Biến thể ${idx + 1}: dung tích (ml) phải là số dương.`);
      }
      const sku = (v.sku.trim() || `${slug}-${volume ?? idx + 1}`).toUpperCase();
      if (seenSku.has(sku)) return setError(`SKU “${sku}” bị trùng trong các biến thể.`);
      seenSku.add(sku);
      variants.push({
        ...(v.id !== undefined ? { id: v.id } : {}),
        sku,
        volume_ml: volume,
        sale_price: salePrice,
        cost_price: costPrice,
        is_active: v.is_active,
      });
    }

    const payload: Row = {
      name,
      slug,
      category_id: form.category_id ? Number(form.category_id) : null,
      brand_id: form.brand_id ? Number(form.brand_id) : null,
      short_description: form.short_description.trim(),
      description: form.description.trim(),
      is_active: form.is_active,
      is_featured: form.is_featured,
      sort_order: parseAmount(form.sort_order) ?? 0,
      variants,
      images: form.images.map((img, i) => ({
        ...(img.id !== undefined ? { id: img.id } : {}),
        image_url: img.image_url,
        is_thumbnail: img.is_thumbnail,
        display_order: parseAmount(img.display_order) ?? i,
      })),
    };

    setSaving(true);
    try {
      let productId = form.id;
      if (productId) {
        await apiFetch(`/admin/products/${productId}/`, {
          method: "PATCH",
          body: JSON.stringify(payload),
        });
      } else {
        const created = unwrapEnvelope<Row>(
          await apiFetch<unknown>("/admin/products/", {
            method: "POST",
            body: JSON.stringify(payload),
          }),
        );
        productId = idOf(created?.id) ?? undefined;
      }

      // Files queued while creating upload now that the product exists.
      if (pendingFiles.length) {
        if (!productId) {
          setError(
            "Đã tạo sản phẩm nhưng backend không trả id nên chưa tải được ảnh file. Mở lại sản phẩm để tải ảnh.",
          );
          closeForm();
          await loadProducts();
          return;
        }
        const uploaded: ImageForm[] = [];
        const failed: PendingFile[] = [];
        for (const pending of pendingFiles) {
          try {
            const image = await uploadFile(productId, pending.file);
            if (image) uploaded.push(image);
            URL.revokeObjectURL(pending.preview);
          } catch (err) {
            if (is401(err)) return onUnauthorized();
            failed.push(pending);
          }
        }
        if (failed.length) {
          // Keep the form open (now bound to the created product) for retry.
          setForm({ ...form, id: productId, slug, images: [...form.images, ...uploaded] });
          setPendingFiles(failed);
          setError(
            `Đã lưu sản phẩm nhưng ${failed.length} ảnh tải lên thất bại. Bấm Lưu lại để thử tải tiếp, hoặc xóa ảnh chờ.`,
          );
          await loadProducts();
          return;
        }
        clearPending();
      }

      setMsg(form.id ? `Đã cập nhật sản phẩm “${name}”.` : `Đã tạo sản phẩm “${name}”.`);
      toastSuccess(form.id ? `Đã cập nhật sản phẩm “${name}”.` : `Đã tạo sản phẩm “${name}”.`);
      setForm(null);
      setNewImageUrl("");
      await loadProducts();
    } catch (err) {
      if (is401(err)) return onUnauthorized();
      setError(errorText(err, "Lưu sản phẩm thất bại."));
      toastError(errorText(err, "Lưu sản phẩm thất bại."));
    } finally {
      setSaving(false);
    }
  };

  const removeProduct = (row: Row) => {
    const id = idOf(row.id);
    if (id === null) return;
    setError(null);
    setMsg(null);
    // Ẩn ngay + toast Hoàn tác 6 giây; DELETE thật chỉ gửi khi hết giờ
    // (backend xóa mềm nhưng chưa có API restore).
    const index = products.findIndex((p) => idOf(p.id) === id);
    const restoreRow = () =>
      setProducts((prev) => {
        if (prev.some((p) => idOf(p.id) === id)) return prev;
        const next = [...prev];
        next.splice(Math.min(Math.max(index, 0), next.length), 0, row);
        return next;
      });
    setProducts((prev) => prev.filter((p) => idOf(p.id) !== id));
    if (form?.id === id) closeForm();
    deleteWithUndo({
      message: `Đã xóa mềm sản phẩm “${rowName(row)}”. Sản phẩm sẽ ẩn khỏi trang bán hàng; tồn kho và đơn cũ vẫn được giữ.`,
      perform: () => apiFetch(`/admin/products/${id}/`, { method: "DELETE" }),
      onUndone: restoreRow,
      onDone: () => loadProducts(),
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
      await apiFetch(`/admin/products/${id}/`, {
        method: "PATCH",
        body: JSON.stringify({ is_active: next }),
      });
      setProducts((prev) =>
        prev.map((r) => (idOf(r.id) === id ? { ...r, is_active: next } : r)),
      );
      setMsg(`“${rowName(row)}” đã ${next ? "hiển thị" : "ẩn"} trên trang bán hàng.`);
      toastSuccess(`“${rowName(row)}” đã ${next ? "hiển thị" : "ẩn"} trên trang bán hàng.`);
    } catch (err) {
      if (is401(err)) return onUnauthorized();
      setError(errorText(err, "Không đổi được trạng thái hiển thị."));
      toastError(errorText(err, "Không đổi được trạng thái hiển thị."));
    } finally {
      setTogglingId(null);
    }
  };

  const variantSummary = (row: Row): string => {
    const variants = Array.isArray(row.variants) ? (row.variants as Row[]) : [];
    if (!variants.length) return "Chưa có biến thể";
    return variants
      .map((v) => {
        const volume = v.volume_ml ? `${toNumber(v.volume_ml)}ml · ` : "";
        const off = boolOf(v.is_active, true) ? "" : " (tắt)";
        return `${volume}${formatVND(v.sale_price ?? 0)}${off}`;
      })
      .join("  |  ");
  };

  const thumbOf = (row: Row): string => {
    const images = Array.isArray(row.images) ? (row.images as Row[]) : [];
    const first = images.find((i) => boolOf(i.is_thumbnail, false)) ?? images[0];
    return first ? resolveMediaUrl(imageUrlOf(first)) : "";
  };

  return (
    <section>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="flex items-center gap-2.5 text-2xl font-black tracking-tight text-white uppercase italic">
            <Package className="size-6 text-orange-500" aria-hidden /> Sản phẩm
          </h2>
          <p className="mt-1 text-sm text-emerald-100/60">
            Quản lý sản phẩm Jagermeister và các dòng khác: biến thể dung tích, giá bán / giá
            vốn, ảnh hiển thị trên trang bán hàng.
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <button type="button" onClick={() => void loadProducts()} className={ghostBtnCls}>
            <RefreshCw className="size-4" aria-hidden /> Làm mới
          </button>
          <button type="button" onClick={openCreate} className={primaryBtnCls}>
            <Plus className="size-4" aria-hidden /> Thêm sản phẩm
          </button>
        </div>
      </div>

      <div className="mt-5 flex flex-wrap gap-3">
        <label className="relative block min-w-64 flex-1 sm:max-w-md">
          <span className="sr-only">Tìm sản phẩm</span>
          <Search
            className="pointer-events-none absolute top-1/2 left-3.5 size-5 -translate-y-1/2 text-emerald-100/45"
            aria-hidden
          />
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Tìm theo tên, slug, SKU…"
            className={`${inputCls} h-12 rounded-full pl-11`}
          />
        </label>
        <label className="block min-w-56">
          <span className="sr-only">Lọc theo loại sản phẩm</span>
          <select
            value={categoryFilter}
            onChange={(e) => setCategoryFilter(e.target.value)}
            className={`${inputCls} h-12 rounded-full`}
          >
            <option value="">Tất cả loại sản phẩm</option>
            {categoryTree.map(({ row, depth }) => (
              <option key={String(row.id)} value={String(row.id)}>
                {"  ".repeat(depth)}
                {depth > 0 ? "└ " : ""}
                {rowName(row)}
              </option>
            ))}
          </select>
        </label>
      </div>

      {error && (
        <div className="mt-4">
          <Notice kind="error">{error}</Notice>
        </div>
      )}
      {msg && (
        <div className="mt-4">
          <Notice kind="success">{msg}</Notice>
        </div>
      )}

      {form && (
        <OpsModal title={form.id ? `Chi tiết sản phẩm #${form.id}` : "Thêm sản phẩm mới"} subtitle="Thông tin chung · Biến thể & giá · Hình ảnh · Hiển thị" onClose={closeForm} maxWidth="max-w-5xl">
        <form onSubmit={save} noValidate>
          <div className="flex flex-wrap items-center justify-between gap-3">
            <h3 className="text-xl font-black tracking-tight text-white uppercase italic">
              {form.id ? `Sửa sản phẩm #${form.id}` : "Thêm sản phẩm mới"}
            </h3>
            <button type="button" onClick={closeForm} className={smallBtnCls}>
              <X className="size-4" aria-hidden /> Đóng
            </button>
          </div>

          <div className="mt-5 grid gap-4 sm:grid-cols-2">
            <label className={labelCls}>
              Tên sản phẩm *
              <input
                value={form.name}
                onChange={(e) => {
                  const name = e.target.value;
                  patchForm({
                    name,
                    ...(form.slugDirty ? {} : { slug: slugify(name) }),
                  });
                }}
                placeholder="VD: Jagermeister"
                className={`${inputCls} mt-1.5`}
              />
            </label>
            <label className={labelCls}>
              Slug (đường dẫn)
              <input
                value={form.slug}
                onChange={(e) => patchForm({ slug: e.target.value, slugDirty: true })}
                placeholder="tu-dong-theo-ten"
                className={`${inputCls} mt-1.5`}
              />
            </label>
            <label className={labelCls}>
              Loại sản phẩm *
              <select
                value={form.category_id}
                onChange={(e) => patchForm({ category_id: e.target.value })}
                className={`${inputCls} mt-1.5`}
              >
                <option value="">— Chọn loại sản phẩm —</option>
                {categoryTree.map(({ row, depth }) => (
                  <option key={String(row.id)} value={String(row.id)}>
                    {"  ".repeat(depth)}
                    {depth > 0 ? "└ " : ""}
                    {rowName(row)}
                  </option>
                ))}
              </select>
              {categories.length === 0 && (
                <span className="mt-1.5 block text-xs text-orange-300">
                  Chưa có loại sản phẩm — tạo ở tab Masterdata trước.
                </span>
              )}
            </label>
            <label className={labelCls}>
              Thương hiệu *
              <select
                value={form.brand_id}
                onChange={(e) => patchForm({ brand_id: e.target.value })}
                className={`${inputCls} mt-1.5`}
              >
                <option value="">— Chọn thương hiệu —</option>
                {brands.map((b) => (
                  <option key={String(b.id)} value={String(b.id)}>
                    {rowName(b)}
                  </option>
                ))}
              </select>
              {brands.length === 0 && (
                <span className="mt-1.5 block text-xs text-orange-300">
                  Chưa có thương hiệu — tạo ở tab Masterdata trước.
                </span>
              )}
            </label>
            <label className={`${labelCls} sm:col-span-2`}>
              Mô tả ngắn
              <input
                value={form.short_description}
                onChange={(e) => patchForm({ short_description: e.target.value })}
                placeholder="VD: 56 loại thảo mộc, uống lạnh sâu -18°C."
                className={`${inputCls} mt-1.5`}
              />
            </label>
            <label className={`${labelCls} sm:col-span-2`}>
              Mô tả chi tiết
              <textarea
                value={form.description}
                onChange={(e) => patchForm({ description: e.target.value })}
                rows={4}
                placeholder="Mô tả dài hiển thị ở trang chi tiết sản phẩm…"
                className={`${textareaCls} mt-1.5`}
              />
            </label>
            <label className={labelCls}>
              Thứ tự hiển thị (sort)
              <input
                value={form.sort_order}
                onChange={(e) => patchForm({ sort_order: e.target.value })}
                inputMode="numeric"
                placeholder="0"
                className={`${inputCls} mt-1.5`}
              />
            </label>
            <div className="flex flex-wrap items-end gap-x-6 gap-y-2">
              <Toggle
                label="Hiển thị trên web"
                checked={form.is_active}
                onChange={(v) => patchForm({ is_active: v })}
              />
              <Toggle
                label="Sản phẩm nổi bật"
                checked={form.is_featured}
                onChange={(v) => patchForm({ is_featured: v })}
              />
            </div>
          </div>

          <div className="mt-7">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <h4 className="text-base font-black tracking-tight text-white uppercase italic">
                Biến thể (dung tích / giá)
              </h4>
              <button
                type="button"
                onClick={() => patchForm({ variants: [...form.variants, blankVariant()] })}
                className={smallBtnCls}
              >
                <Plus className="size-4" aria-hidden /> Thêm biến thể
              </button>
            </div>
            <div className="mt-3 space-y-3">
              {form.variants.map((v, idx) => {
                const patchVariant = (patch: Partial<VariantForm>) =>
                  patchForm({
                    variants: form.variants.map((row) =>
                      row.key === v.key ? { ...row, ...patch } : row,
                    ),
                  });
                return (
                  <div
                    key={v.key}
                    className="grid gap-3 rounded-2xl border border-emerald-100/10 bg-[#06120b]/60 p-4 sm:grid-cols-2 lg:grid-cols-[130px_1fr_1fr_1fr_auto_auto] lg:items-end"
                  >
                    <label className={labelCls}>
                      Dung tích (ml)
                      <input
                        value={v.volume_ml}
                        onChange={(e) => patchVariant({ volume_ml: e.target.value })}
                        inputMode="numeric"
                        placeholder="700"
                        className={`${inputCls} mt-1.5`}
                      />
                    </label>
                    <label className={labelCls}>
                      Giá bán (VNĐ) *
                      <input
                        value={v.sale_price}
                        onChange={(e) => patchVariant({ sale_price: e.target.value })}
                        inputMode="numeric"
                        placeholder="400000"
                        className={`${inputCls} mt-1.5`}
                      />
                    </label>
                    <label className={labelCls}>
                      Giá vốn (VNĐ)
                      <input
                        value={v.cost_price}
                        onChange={(e) => patchVariant({ cost_price: e.target.value })}
                        inputMode="numeric"
                        placeholder="0"
                        className={`${inputCls} mt-1.5`}
                      />
                    </label>
                    <label className={labelCls}>
                      SKU
                      <input
                        value={v.sku}
                        onChange={(e) => patchVariant({ sku: e.target.value })}
                        placeholder="Tự tạo nếu để trống"
                        className={`${inputCls} mt-1.5`}
                      />
                    </label>
                    <Toggle
                      label="Đang bán"
                      checked={v.is_active}
                      onChange={(val) => patchVariant({ is_active: val })}
                    />
                    <button
                      type="button"
                      aria-label={`Xóa biến thể ${idx + 1}`}
                      disabled={form.variants.length === 1}
                      onClick={() =>
                        patchForm({ variants: form.variants.filter((row) => row.key !== v.key) })
                      }
                      className="flex h-11 items-center justify-center rounded-full border border-emerald-100/20 px-3.5 text-emerald-100/70 transition hover:bg-white/5 hover:text-red-300 disabled:opacity-30"
                    >
                      <Trash2 className="size-4" aria-hidden />
                    </button>
                  </div>
                );
              })}
            </div>
            <p className="mt-2 text-xs text-emerald-100/50">
              Xóa một dòng biến thể rồi bấm Lưu sẽ gỡ biến thể đó khỏi sản phẩm. Giá có thể nhập
              dạng 400000 hoặc 400.000.
            </p>
          </div>

          <div className="mt-7">
            <h4 className="text-base font-black tracking-tight text-white uppercase italic">
              Ảnh sản phẩm
            </h4>
            <p className="mt-1 text-sm text-emerald-100/60">
              Ảnh chính (thumbnail) là ảnh hiển thị trên trang bán hàng.{" "}
              {form.id
                ? "Chọn file là tải lên ngay."
                : "Sản phẩm mới: file đã chọn sẽ được tải lên ngay sau khi tạo."}
            </p>

            {form.images.length > 0 && (
              <ul className="mt-4 grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
                {form.images.map((img) => (
                  <li
                    key={img.key}
                    className={`rounded-2xl border-2 p-3 ${
                      img.is_thumbnail
                        ? "border-orange-500 bg-orange-500/10"
                        : "border-emerald-100/10 bg-[#06120b]/60"
                    }`}
                  >
                    <div className="flex h-36 items-center justify-center overflow-hidden rounded-xl bg-black/50">
                      {/* eslint-disable-next-line @next/next/no-img-element -- admin-entered image URLs, any domain */}
                      <img
                        src={resolveMediaUrl(img.image_url)}
                        alt="Ảnh sản phẩm"
                        className="max-h-full max-w-full object-contain"
                      />
                    </div>
                    <p className="mt-2 truncate text-xs text-emerald-100/55" title={img.image_url}>
                      {img.image_url}
                    </p>
                    <div className="mt-3 flex flex-wrap items-center gap-2">
                      <button
                        type="button"
                        disabled={img.is_thumbnail}
                        onClick={() => setThumbnail(img.key)}
                        className={`${smallBtnCls} ${img.is_thumbnail ? "border-orange-500 bg-orange-500 text-emerald-950 disabled:opacity-100" : ""}`}
                      >
                        <Star className="size-4" aria-hidden />
                        {img.is_thumbnail ? "Ảnh chính" : "Đặt làm ảnh chính"}
                      </button>
                      <label className="flex items-center gap-1.5 text-xs text-emerald-100/60">
                        Thứ tự
                        <input
                          value={img.display_order}
                          onChange={(e) =>
                            patchForm({
                              images: form.images.map((row) =>
                                row.key === img.key
                                  ? { ...row, display_order: e.target.value }
                                  : row,
                              ),
                            })
                          }
                          inputMode="numeric"
                          className="h-10 w-16 rounded-xl border border-emerald-100/20 bg-[#06120b] px-2.5 text-center text-sm text-emerald-50 focus:border-orange-400 focus:outline-none"
                        />
                      </label>
                      <button
                        type="button"
                        disabled={deletingImageKey === img.key}
                        onClick={() => void removeImage(img)}
                        className={`${smallBtnCls} hover:text-red-300`}
                      >
                        {deletingImageKey === img.key ? (
                          <LoaderCircle className="size-4 animate-spin" aria-hidden />
                        ) : (
                          <Trash2 className="size-4" aria-hidden />
                        )}
                        Xóa ảnh
                      </button>
                    </div>
                  </li>
                ))}
              </ul>
            )}

            {pendingFiles.length > 0 && (
              <ul className="mt-4 grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
                {pendingFiles.map((p) => (
                  <li
                    key={p.key}
                    className="rounded-2xl border-2 border-dashed border-orange-500/50 bg-[#06120b]/60 p-3"
                  >
                    <div className="flex h-36 items-center justify-center overflow-hidden rounded-xl bg-black/50">
                      {/* eslint-disable-next-line @next/next/no-img-element -- local file preview (blob URL) */}
                      <img
                        src={p.preview}
                        alt="Ảnh chờ tải lên"
                        className="max-h-full max-w-full object-contain"
                      />
                    </div>
                    <p className="mt-2 truncate text-xs text-emerald-100/55" title={p.file.name}>
                      {p.file.name} · chờ tải lên khi lưu
                    </p>
                    <button
                      type="button"
                      onClick={() => {
                        URL.revokeObjectURL(p.preview);
                        setPendingFiles((prev) => prev.filter((row) => row.key !== p.key));
                      }}
                      className={`${smallBtnCls} mt-3 hover:text-red-300`}
                    >
                      <Trash2 className="size-4" aria-hidden /> Bỏ ảnh này
                    </button>
                  </li>
                ))}
              </ul>
            )}

            <div className="mt-4 flex flex-wrap gap-3">
              <input
                ref={fileInputRef}
                type="file"
                accept="image/*"
                multiple
                className="sr-only"
                aria-label="Chọn file ảnh sản phẩm"
                onChange={(e) => void onPickFiles(e.target.files)}
              />
              <button
                type="button"
                disabled={uploading}
                onClick={() => fileInputRef.current?.click()}
                className={ghostBtnCls}
              >
                {uploading ? (
                  <LoaderCircle className="size-4 animate-spin" aria-hidden />
                ) : (
                  <Upload className="size-4" aria-hidden />
                )}
                {uploading ? "Đang tải ảnh…" : "Tải ảnh từ máy"}
              </button>
              <div className="flex min-w-72 flex-1 gap-2">
                <label className="relative block flex-1">
                  <span className="sr-only">URL ảnh sản phẩm</span>
                  <Link2
                    className="pointer-events-none absolute top-1/2 left-3.5 size-4 -translate-y-1/2 text-emerald-100/45"
                    aria-hidden
                  />
                  <input
                    value={newImageUrl}
                    onChange={(e) => setNewImageUrl(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") {
                        e.preventDefault();
                        addImageUrl();
                      }
                    }}
                    placeholder="Hoặc dán URL ảnh https://…"
                    className={`${inputCls} pl-10`}
                  />
                </label>
                <button type="button" onClick={addImageUrl} className={ghostBtnCls}>
                  <ImagePlus className="size-4" aria-hidden /> Thêm URL
                </button>
              </div>
            </div>
          </div>

          <div className="mt-7 flex flex-wrap gap-3 border-t border-emerald-100/10 pt-5">
            <button type="submit" disabled={saving || uploading} className={primaryBtnCls}>
              {saving ? (
                <LoaderCircle className="size-4 animate-spin" aria-hidden />
              ) : (
                <Save className="size-4" aria-hidden />
              )}
              {saving ? "Đang lưu…" : form.id ? "Lưu thay đổi" : "Tạo sản phẩm"}
            </button>
            <button type="button" onClick={closeForm} className={ghostBtnCls}>
              Hủy
            </button>
          </div>
        </form>
        </OpsModal>
      )}

      <div className="mt-6">
        {loading ? (
          <LoadingRow label="Đang tải sản phẩm…" />
        ) : products.length === 0 ? (
          <EmptyRow
            label={
              query || categoryFilter
                ? "Không tìm thấy sản phẩm nào khớp bộ lọc."
                : "Chưa có sản phẩm nào. Bấm “Thêm sản phẩm” để tạo sản phẩm đầu tiên."
            }
          />
        ) : (
          <ul className="space-y-3">
            {products.map((row) => {
              const id = idOf(row.id);
              const thumb = thumbOf(row);
              const categoryId = fkId(row, "category");
              const brandId = fkId(row, "brand");
              const categoryName =
                textOf(pick(row, ["category_name"])) !== "—"
                  ? textOf(pick(row, ["category_name"]))
                  : categoryId !== null
                    ? (categoryNameById.get(categoryId) ?? "")
                    : typeof row.category === "object" && row.category
                      ? rowName(row.category as Row)
                      : str(row.category);
              const brandName =
                textOf(pick(row, ["brand_name"])) !== "—"
                  ? textOf(pick(row, ["brand_name"]))
                  : brandId !== null
                    ? (brandNameById.get(brandId) ?? "")
                    : typeof row.brand === "object" && row.brand
                      ? rowName(row.brand as Row)
                      : str(row.brand);
              return (
                <li
                  key={String(row.id)}
                  className="flex flex-wrap items-center gap-4 rounded-3xl border border-emerald-400/15 bg-[#0b1f13] p-5"
                >
                  <div className="flex size-16 shrink-0 items-center justify-center overflow-hidden rounded-2xl bg-black/50">
                    {thumb ? (
                      // eslint-disable-next-line @next/next/no-img-element -- admin-entered image URLs, any domain
                      <img src={thumb} alt="" className="max-h-full max-w-full object-contain" />
                    ) : (
                      <Package className="size-7 text-emerald-100/35" aria-hidden />
                    )}
                  </div>
                  <div className="min-w-56 flex-1">
                    <p className="flex flex-wrap items-center gap-2 font-serif text-lg font-bold text-orange-50">
                      {rowName(row)}
                      <ActiveBadge active={boolOf(row.is_active, true)} />
                      {boolOf(row.is_featured, false) && (
                        <span className="inline-flex items-center gap-1 rounded-full bg-orange-500/15 px-2.5 py-1 text-xs font-bold text-orange-300">
                          <Star className="size-3.5" aria-hidden /> Nổi bật
                        </span>
                      )}
                    </p>
                    <p className="mt-0.5 text-sm text-emerald-100/60">
                      {[categoryName, brandName, str(row.slug)]
                        .filter(Boolean)
                        .join(" · ") || "—"}
                      {row.sort_order !== undefined && ` · sort ${str(row.sort_order)}`}
                    </p>
                    <p className="mt-1 text-sm font-medium text-orange-200/90">
                      {variantSummary(row)}
                    </p>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      role="switch"
                      aria-checked={boolOf(row.is_active, true)}
                      aria-label={`${boolOf(row.is_active, true) ? "Ẩn" : "Hiện"} ${rowName(row)} trên web`}
                      title={boolOf(row.is_active, true) ? "Đang hiển thị — bấm để ẩn" : "Đang ẩn — bấm để hiện"}
                      disabled={id !== null && togglingId === id}
                      onClick={() => void toggleActive(row)}
                      className={`relative h-8 w-14 shrink-0 rounded-full transition disabled:opacity-50 ${boolOf(row.is_active, true) ? "bg-orange-500" : "bg-emerald-100/20"}`}
                    >
                      <span
                        aria-hidden
                        className={`absolute top-1 size-6 rounded-full bg-white transition-all ${boolOf(row.is_active, true) ? "left-7" : "left-1"}`}
                      />
                    </button>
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
                      onClick={() => void removeProduct(row)}
                      className={`${smallBtnCls} hover:text-red-300`}
                    >
                      <Trash2 className="size-4" aria-hidden />
                      Xóa
                    </button>
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </section>
  );
}
