"use client";

/**
 * Admin cocktail-recipe CRUD against the backend contract:
 *   GET/POST          /admin/recipes/
 *   GET/PATCH/DELETE  /admin/recipes/<id>/
 * Payload: {name, slug, description, ingredients, instructions,
 *           image_url, is_active, sort_order}
 * ingredients/instructions are edited as plain text (one item/step per
 * line); list-shaped responses are flattened to lines for editing.
 */

import { useCallback, useEffect, useMemo, useState, type FormEvent } from "react";
import {
  LoaderCircle,
  Martini,
  Pencil,
  Plus,
  RefreshCw,
  Save,
  Search,
  Trash2,
  X,
} from "lucide-react";
import { apiFetch, asList, resolveMediaUrl } from "@/lib/api";
import { idOf, type Row } from "@/lib/adminOps";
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
  rowName,
  slugify,
  smallBtnCls,
  str,
  textareaCls,
} from "./adminUi";
import { OpsModal } from "./opsUi";
import { deleteWithUndo, toastError, toastSuccess } from "./adminToast";
import { useSessionState } from "./listUi";

type RecipeForm = {
  id?: number;
  name: string;
  slug: string;
  slugDirty: boolean;
  description: string;
  ingredients: string;
  instructions: string;
  image_url: string;
  is_active: boolean;
  sort_order: string;
};

const blankForm = (): RecipeForm => ({
  name: "",
  slug: "",
  slugDirty: false,
  description: "",
  ingredients: "",
  instructions: "",
  image_url: "",
  is_active: true,
  sort_order: "0",
});

/** Text stays text; arrays (strings or {name, quantity, …}) become lines. */
function textBlock(value: unknown): string {
  if (!value) return "";
  if (typeof value === "string") return value;
  if (Array.isArray(value)) {
    return value
      .map((item) => {
        if (typeof item === "string") return item;
        if (item && typeof item === "object") {
          const o = item as Row;
          const parts = [o.quantity, o.unit, o.name ?? o.ingredient ?? o.text ?? o.step]
            .map((p) => str(p).trim())
            .filter(Boolean);
          return parts.join(" ");
        }
        return str(item);
      })
      .filter(Boolean)
      .join("\n");
  }
  return str(value);
}

function formFromRow(row: Row): RecipeForm {
  return {
    id: idOf(row.id) ?? undefined,
    name: str(row.name),
    slug: str(row.slug),
    slugDirty: true,
    description: str(row.description),
    ingredients: textBlock(row.ingredients),
    instructions: textBlock(row.instructions),
    image_url: str(row.image_url ?? row.image ?? ""),
    is_active: boolOf(row.is_active, true),
    sort_order: str(row.sort_order ?? 0),
  };
}

export default function RecipesTab({ onUnauthorized }: { onUnauthorized: () => void }) {
  const [recipes, setRecipes] = useState<Row[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const [search, setSearch] = useSessionState("recipes:search", "");
  const [form, setForm] = useState<RecipeForm | null>(null);
  const [saving, setSaving] = useState(false);

  // Pure fetch (no setState) + apply-in-callback, so the mount effect does
  // not set state synchronously (same pattern as app/admin/page.tsx).
  const fetchRecipes = useCallback(async () => {
    try {
      const data = await apiFetch<unknown>("/admin/recipes/?page_size=100");
      return {
        recipes: asList<Row>(data)
          .slice()
          .sort(
            (a, b) =>
              Number(a.sort_order ?? 0) - Number(b.sort_order ?? 0) ||
              rowName(a).localeCompare(rowName(b), "vi"),
          ),
        error: null as string | null,
        unauthorized: false,
      };
    } catch (err) {
      return {
        recipes: null as Row[] | null,
        error: is401(err) ? null : errorText(err, "Không tải được danh sách công thức."),
        unauthorized: is401(err),
      };
    }
  }, []);

  const applyRecipes = useCallback(
    (r: Awaited<ReturnType<typeof fetchRecipes>>) => {
      if (r.unauthorized) return onUnauthorized();
      if (r.recipes) setRecipes(r.recipes);
      setError(r.error);
      setLoading(false);
    },
    [onUnauthorized],
  );

  const load = useCallback(async () => {
    setLoading(true);
    applyRecipes(await fetchRecipes());
  }, [fetchRecipes, applyRecipes]);

  useEffect(() => {
    let cancelled = false;
    fetchRecipes().then((r) => {
      if (!cancelled) applyRecipes(r);
    });
    return () => {
      cancelled = true;
    };
  }, [fetchRecipes, applyRecipes]);

  const visible = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return recipes;
    return recipes.filter((r) =>
      [r.name, r.slug, r.description, textBlock(r.ingredients)]
        .map((v) => str(v).toLowerCase())
        .join(" ")
        .includes(q),
    );
  }, [recipes, search]);

  const patchForm = (patch: Partial<RecipeForm>) =>
    setForm((f) => (f ? { ...f, ...patch } : f));

  const save = async (e: FormEvent) => {
    e.preventDefault();
    if (!form || saving) return;
    setError(null);
    setMsg(null);

    const name = form.name.trim();
    if (!name) return setError("Tên công thức không được để trống.");
    const slug = slugify(form.slug.trim() || name);
    if (!slug) return setError("Slug không hợp lệ — nhập slug gồm chữ thường, số và dấu gạch ngang.");
    let imageUrl = form.image_url.trim();
    if (/^media\//i.test(imageUrl)) imageUrl = `/${imageUrl}`;
    if (imageUrl && (!/^(https?:\/\/|\/)/i.test(imageUrl) || imageUrl.startsWith("//"))) {
      return setError("URL ảnh phải bắt đầu bằng http://, https:// hoặc /media/…");
    }

    const payload: Row = {
      name,
      slug,
      description: form.description.trim(),
      ingredients: form.ingredients.trim(),
      instructions: form.instructions.trim(),
      image_url: imageUrl,
      is_active: form.is_active,
      sort_order: parseAmount(form.sort_order) ?? 0,
    };

    setSaving(true);
    try {
      if (form.id) {
        await apiFetch(`/admin/recipes/${form.id}/`, {
          method: "PATCH",
          body: JSON.stringify(payload),
        });
        setMsg(`Đã cập nhật công thức “${name}”.`);
        toastSuccess(`Đã cập nhật công thức “${name}”.`);
      } else {
        await apiFetch("/admin/recipes/", {
          method: "POST",
          body: JSON.stringify(payload),
        });
        setMsg(`Đã tạo công thức “${name}”.`);
        toastSuccess(`Đã tạo công thức “${name}”.`);
      }
      setForm(null);
      await load();
    } catch (err) {
      if (is401(err)) return onUnauthorized();
      setError(errorText(err, "Lưu công thức thất bại."));
      toastError(errorText(err, "Lưu công thức thất bại."));
    } finally {
      setSaving(false);
    }
  };

  const remove = (row: Row) => {
    const id = idOf(row.id);
    if (id === null) return;
    setError(null);
    setMsg(null);
    const index = recipes.findIndex((r) => idOf(r.id) === id);
    const restoreRow = () =>
      setRecipes((prev) => {
        if (prev.some((r) => idOf(r.id) === id)) return prev;
        const next = [...prev];
        next.splice(Math.min(Math.max(index, 0), next.length), 0, row);
        return next;
      });
    setRecipes((prev) => prev.filter((r) => idOf(r.id) !== id));
    if (form?.id === id) setForm(null);
    deleteWithUndo({
      message: `Đã xóa công thức “${rowName(row)}”. Công thức sẽ biến mất khỏi trang bán hàng.`,
      perform: () => apiFetch(`/admin/recipes/${id}/`, { method: "DELETE" }),
      onUndone: restoreRow,
      onDone: () => load(),
      onError: (err) => {
        restoreRow();
        if (is401(err)) onUnauthorized();
      },
    });
  };

  return (
    <section>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="flex items-center gap-2.5 text-2xl font-black tracking-tight text-white uppercase italic">
            <Martini className="size-6 text-orange-500" aria-hidden /> Công thức pha chế
          </h2>
          <p className="mt-1 text-sm text-emerald-100/60">
            Công thức cocktail với Jagermeister hiển thị cho khách: nguyên liệu và cách pha,
            mỗi dòng một mục.
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <button type="button" onClick={() => void load()} className={ghostBtnCls}>
            <RefreshCw className="size-4" aria-hidden /> Làm mới
          </button>
          <button
            type="button"
            onClick={() => {
              setForm(blankForm());
              setMsg(null);
            }}
            className={primaryBtnCls}
          >
            <Plus className="size-4" aria-hidden /> Thêm công thức
          </button>
        </div>
      </div>

      <label className="relative mt-5 block max-w-md">
        <span className="sr-only">Tìm công thức</span>
        <Search
          className="pointer-events-none absolute top-1/2 left-3.5 size-5 -translate-y-1/2 text-emerald-100/45"
          aria-hidden
        />
        <input
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder="Tìm theo tên, nguyên liệu…"
          className={`${inputCls} h-12 rounded-full pl-11`}
        />
      </label>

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
        <OpsModal title={form.id ? `Chi tiết công thức #${form.id}` : "Thêm công thức mới"} subtitle="Nguyên liệu · Cách pha · Hình ảnh · Hiển thị" onClose={() => setForm(null)} maxWidth="max-w-4xl">
        <form onSubmit={save} noValidate>
          <div className="flex flex-wrap items-center justify-between gap-3">
            <h3 className="text-xl font-black tracking-tight text-white uppercase italic">
              {form.id ? `Sửa công thức #${form.id}` : "Thêm công thức mới"}
            </h3>
            <button type="button" onClick={() => setForm(null)} className={smallBtnCls}>
              <X className="size-4" aria-hidden /> Đóng
            </button>
          </div>

          <div className="mt-5 grid gap-4 sm:grid-cols-2">
            <label className={labelCls}>
              Tên công thức *
              <input
                value={form.name}
                onChange={(e) => {
                  const name = e.target.value;
                  patchForm({ name, ...(form.slugDirty ? {} : { slug: slugify(name) }) });
                }}
                placeholder="VD: Jagermeister Mule"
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
            <label className={`${labelCls} sm:col-span-2`}>
              Mô tả ngắn
              <textarea
                value={form.description}
                onChange={(e) => patchForm({ description: e.target.value })}
                rows={2}
                placeholder="VD: Vị thảo mộc lạnh sâu hòa cùng gừng cay nhẹ…"
                className={`${textareaCls} mt-1.5`}
              />
            </label>
            <label className={labelCls}>
              Nguyên liệu (mỗi dòng một nguyên liệu)
              <textarea
                value={form.ingredients}
                onChange={(e) => patchForm({ ingredients: e.target.value })}
                rows={6}
                placeholder={"50ml Jagermeister (ướp lạnh -18°C)\n100ml bia gừng\nĐá viên\nLát chanh"}
                className={`${textareaCls} mt-1.5`}
              />
            </label>
            <label className={labelCls}>
              Cách pha (mỗi dòng một bước)
              <textarea
                value={form.instructions}
                onChange={(e) => patchForm({ instructions: e.target.value })}
                rows={6}
                placeholder={"Cho đá vào ly đồng/ly rock\nRót Jagermeister lạnh sâu\nThêm bia gừng, khuấy nhẹ\nTrang trí lát chanh và thưởng thức"}
                className={`${textareaCls} mt-1.5`}
              />
            </label>
            <label className={labelCls}>
              URL ảnh minh họa
              <input
                value={form.image_url}
                onChange={(e) => patchForm({ image_url: e.target.value })}
                placeholder="https://… hoặc /media/…"
                className={`${inputCls} mt-1.5`}
              />
            </label>
            <div className="grid gap-4 sm:grid-cols-2">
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
              <div className="flex items-end">
                <Toggle
                  label="Hiển thị trên web"
                  checked={form.is_active}
                  onChange={(v) => patchForm({ is_active: v })}
                />
              </div>
            </div>
            {form.image_url.trim() && (
              <div className="sm:col-span-2">
                <p className="text-sm font-medium text-emerald-100/80">Xem trước ảnh</p>
                <div className="mt-1.5 flex h-44 items-center justify-center overflow-hidden rounded-2xl bg-black/50">
                  {/* eslint-disable-next-line @next/next/no-img-element -- admin-entered image URLs, any domain */}
                  <img
                    src={resolveMediaUrl(form.image_url.trim())}
                    alt="Ảnh minh họa công thức"
                    className="max-h-full max-w-full object-contain"
                  />
                </div>
              </div>
            )}
          </div>

          <div className="mt-6 flex flex-wrap gap-3 border-t border-emerald-100/10 pt-5">
            <button type="submit" disabled={saving} className={primaryBtnCls}>
              {saving ? (
                <LoaderCircle className="size-4 animate-spin" aria-hidden />
              ) : (
                <Save className="size-4" aria-hidden />
              )}
              {saving ? "Đang lưu…" : form.id ? "Lưu thay đổi" : "Tạo công thức"}
            </button>
            <button type="button" onClick={() => setForm(null)} className={ghostBtnCls}>
              Hủy
            </button>
          </div>
        </form>
        </OpsModal>
      )}

      <div className="mt-6">
        {loading ? (
          <LoadingRow label="Đang tải công thức…" />
        ) : visible.length === 0 ? (
          <EmptyRow
            label={
              search
                ? "Không tìm thấy công thức nào khớp từ khóa."
                : "Chưa có công thức nào. Bấm “Thêm công thức” để tạo công thức đầu tiên."
            }
          />
        ) : (
          <ul className="grid gap-4 md:grid-cols-2">
            {visible.map((row) => {
              const imageUrl = resolveMediaUrl(str(row.image_url ?? row.image ?? ""));
              return (
                <li
                  key={String(row.id)}
                  className="flex flex-col rounded-3xl border border-emerald-400/15 bg-[#0b1f13] p-5"
                >
                  <div className="flex items-start gap-4">
                    <div className="flex size-16 shrink-0 items-center justify-center overflow-hidden rounded-2xl bg-black/50">
                      {imageUrl ? (
                        // eslint-disable-next-line @next/next/no-img-element -- admin-entered image URLs, any domain
                        <img
                          src={imageUrl}
                          alt=""
                          className="max-h-full max-w-full object-contain"
                        />
                      ) : (
                        <Martini className="size-7 text-emerald-100/35" aria-hidden />
                      )}
                    </div>
                    <div className="min-w-0 flex-1">
                      <p className="flex flex-wrap items-center gap-2 font-serif text-lg font-bold text-orange-50">
                        {rowName(row)}
                        <ActiveBadge active={boolOf(row.is_active, true)} />
                      </p>
                      <p className="mt-0.5 text-sm text-emerald-100/60">
                        {str(row.slug)}
                        {row.sort_order !== undefined && ` · sort ${str(row.sort_order)}`}
                      </p>
                    </div>
                  </div>
                  {str(row.description) && (
                    <p className="mt-3 text-sm text-emerald-100/75">{str(row.description)}</p>
                  )}
                  {textBlock(row.ingredients) && (
                    <div className="mt-3">
                      <p className="text-xs font-semibold tracking-widest text-orange-400 uppercase">
                        Nguyên liệu
                      </p>
                      <p className="mt-1 line-clamp-4 text-sm whitespace-pre-line text-emerald-100/70">
                        {textBlock(row.ingredients)}
                      </p>
                    </div>
                  )}
                  {textBlock(row.instructions) && (
                    <div className="mt-3">
                      <p className="text-xs font-semibold tracking-widest text-orange-400 uppercase">
                        Cách pha
                      </p>
                      <p className="mt-1 line-clamp-4 text-sm whitespace-pre-line text-emerald-100/70">
                        {textBlock(row.instructions)}
                      </p>
                    </div>
                  )}
                  <div className="mt-4 flex flex-wrap gap-2 border-t border-emerald-100/10 pt-4">
                    <button
                      type="button"
                      onClick={() => {
                        setForm(formFromRow(row));
                        setMsg(null);
                      }}
                      className={smallBtnCls}
                    >
                      <Pencil className="size-4" aria-hidden /> Sửa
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
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </section>
  );
}
