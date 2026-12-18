"use client";

/**
 * Admin Masterdata CRUD against the backend contract:
 *   GET/POST          /admin/masterdata/<kind>/
 *   GET/PATCH/DELETE  /admin/masterdata/<kind>/<id>/
 * kind ∈ categories | brands | units | warehouses | suppliers.
 * Categories render as a parent/child tree.
 */

import { useCallback, useEffect, useMemo, useState, type FormEvent } from "react";
import {
  Building2,
  Database,
  LoaderCircle,
  Pencil,
  Plus,
  RefreshCw,
  Ruler,
  Save,
  Search,
  Tags,
  Trash2,
  Truck,
  Warehouse,
  X,
} from "lucide-react";
import { apiFetch, asList } from "@/lib/api";
import { idOf, textOf, type Row, type StaffMember } from "@/lib/adminOps";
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
  subtreeIds,
} from "./adminUi";
import { OpsModal } from "./opsUi";
import { deleteWithUndo, toastError, toastSuccess } from "./adminToast";
import { useSessionState } from "./listUi";

type Kind = "categories" | "brands" | "units" | "warehouses" | "suppliers";

type FieldDef = {
  key: string;
  label: string;
  type: "text" | "number" | "checkbox" | "parent" | "staff" | "email" | "tel";
  required?: boolean;
  placeholder?: string;
  /** Auto-fill from this field's value (slugified) when left blank. */
  slugFrom?: string;
  hideInTable?: boolean;
};

type KindDef = {
  kind: Kind;
  label: string;
  singular: string;
  icon: typeof Tags;
  hint: string;
  fields: FieldDef[];
};

const KINDS: KindDef[] = [
  {
    kind: "categories",
    label: "Loại sản phẩm",
    singular: "loại sản phẩm",
    icon: Tags,
    hint: "Cây phân loại sản phẩm (cha → con), dùng cho bộ lọc ở tab Sản phẩm và trang bán hàng.",
    fields: [
      { key: "code", label: "Mã loại", type: "text", required: true, placeholder: "VD: JAGERMEISTER" },
      { key: "name", label: "Tên loại", type: "text", required: true, placeholder: "VD: Jagermeister" },
      { key: "slug", label: "Slug", type: "text", slugFrom: "name", placeholder: "Tự tạo từ tên nếu để trống" },
      { key: "parent_id", label: "Loại cha", type: "parent" },
      { key: "sort_order", label: "Thứ tự", type: "number", placeholder: "0" },
      { key: "is_active", label: "Đang dùng", type: "checkbox" },
    ],
  },
  {
    kind: "brands",
    label: "Thương hiệu",
    singular: "thương hiệu",
    icon: Building2,
    hint: "Thương hiệu gắn cho sản phẩm (Jagermeister là thương hiệu chính của shop).",
    fields: [
      { key: "code", label: "Mã thương hiệu", type: "text", required: true, placeholder: "VD: JAGERMEISTER" },
      { key: "name", label: "Tên thương hiệu", type: "text", required: true, placeholder: "VD: Jagermeister" },
      { key: "slug", label: "Slug", type: "text", slugFrom: "name", placeholder: "Tự tạo từ tên nếu để trống" },
      { key: "is_active", label: "Đang dùng", type: "checkbox" },
    ],
  },
  {
    kind: "units",
    label: "Đơn vị tính",
    singular: "đơn vị tính",
    icon: Ruler,
    hint: "Đơn vị tính cho tồn kho / nhập hàng (chai, thùng, ly…).",
    fields: [
      { key: "code", label: "Mã đơn vị", type: "text", required: true, placeholder: "VD: CHAI" },
      { key: "name", label: "Tên đơn vị", type: "text", required: true, placeholder: "VD: Chai" },
    ],
  },
  {
    kind: "warehouses",
    label: "Kho hàng",
    singular: "kho hàng",
    icon: Warehouse,
    hint: "Mỗi nhân sự phụ trách cố định 1 kho: đơn Hoàn thành trừ kho người giao, nhập hàng cộng kho người nhập, chia hàng chuyển giữa 2 kho. Gắn nhân sự phụ trách tại đây.",
    fields: [
      { key: "warehouse_code", label: "Mã kho", type: "text", required: true, placeholder: "VD: KHO-HUNG-LE" },
      { key: "warehouse_name", label: "Tên kho", type: "text", required: true, placeholder: "VD: Kho Hùng Lê" },
      { key: "manager_staff_id", label: "Nhân sự phụ trách kho", type: "staff" },
      { key: "phone", label: "Số điện thoại", type: "tel", placeholder: "09…" },
      { key: "address", label: "Địa chỉ", type: "text", placeholder: "Địa chỉ kho" },
      { key: "is_active", label: "Đang dùng", type: "checkbox" },
    ],
  },
  {
    kind: "suppliers",
    label: "Nhà cung cấp",
    singular: "nhà cung cấp",
    icon: Truck,
    hint: "Nhà cung cấp dùng khi nhập hàng.",
    fields: [
      { key: "supplier_code", label: "Mã nhà cung cấp", type: "text", required: true, placeholder: "VD: NCC-01" },
      { key: "supplier_name", label: "Tên nhà cung cấp", type: "text", required: true, placeholder: "Tên công ty / đại lý" },
      { key: "phone", label: "Số điện thoại", type: "tel", placeholder: "09…" },
      { key: "email", label: "Email", type: "email", placeholder: "lienhe@…" },
      { key: "address", label: "Địa chỉ", type: "text", placeholder: "Địa chỉ nhà cung cấp" },
      { key: "is_active", label: "Đang dùng", type: "checkbox" },
    ],
  },
];

type FormState = Record<string, string | boolean>;

function blankForm(def: KindDef): FormState {
  const form: FormState = {};
  for (const f of def.fields) {
    form[f.key] = f.type === "checkbox" ? true : f.key === "sort_order" ? "0" : "";
  }
  return form;
}

function formFromRow(def: KindDef, row: Row): FormState {
  const form = blankForm(def);
  for (const f of def.fields) {
    if (f.type === "checkbox") form[f.key] = boolOf(row[f.key], true);
    else if (f.type === "staff") {
      const sid = idOf(row[f.key]);
      form[f.key] = sid ? String(sid) : "";
    } else if (f.type === "parent") {
      const parentId = fkId(row, "parent");
      form[f.key] = parentId ? String(parentId) : "";
    } else form[f.key] = str(row[f.key] ?? "");
  }
  return form;
}

export default function MasterdataTab({
  staff = [],
  onUnauthorized,
}: {
  staff?: StaffMember[];
  onUnauthorized: () => void;
}) {
  const [kind, setKind] = useSessionState<Kind>("masterdata:kind", "categories");
  const [rows, setRows] = useState<Row[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const [search, setSearch] = useSessionState("masterdata:search", "");
  const [form, setForm] = useState<FormState | null>(null);
  const [editingId, setEditingId] = useState<number | null>(null);
  const [saving, setSaving] = useState(false);

  const def = KINDS.find((k) => k.kind === kind) ?? KINDS[0];

  // Pure fetch (no setState) + apply-in-callback, so the mount/kind effect
  // does not set state synchronously (same pattern as app/admin/page.tsx).
  const fetchRows = useCallback(async (k: Kind) => {
    try {
      const data = await apiFetch<unknown>(`/admin/masterdata/${k}/?page_size=100`);
      return { rows: asList<Row>(data), error: null as string | null, unauthorized: false };
    } catch (err) {
      return {
        rows: [] as Row[],
        error: is401(err) ? null : errorText(err, "Không tải được dữ liệu danh mục."),
        unauthorized: is401(err),
      };
    }
  }, []);

  const applyRows = useCallback(
    (r: Awaited<ReturnType<typeof fetchRows>>) => {
      if (r.unauthorized) return onUnauthorized();
      setRows(r.rows);
      setError(r.error);
      setLoading(false);
    },
    [onUnauthorized],
  );

  const load = useCallback(
    async (k: Kind) => {
      setLoading(true);
      applyRows(await fetchRows(k));
    },
    [fetchRows, applyRows],
  );

  useEffect(() => {
    let cancelled = false;
    fetchRows(kind).then((r) => {
      if (!cancelled) applyRows(r);
    });
    return () => {
      cancelled = true;
    };
  }, [kind, fetchRows, applyRows]);

  const switchKind = (k: Kind) => {
    setLoading(true);
    setRows([]);
    setKind(k);
    setForm(null);
    setEditingId(null);
    setSearch("");
    setMsg(null);
  };

  // Categories keep tree order (with depth); other kinds sort by name.
  const ordered = useMemo(() => {
    if (kind === "categories") return flattenTree(rows);
    return rows
      .slice()
      .sort((a, b) => rowName(a).localeCompare(rowName(b), "vi"))
      .map((row) => ({ row, depth: 0 }));
  }, [kind, rows]);

  const visible = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return ordered;
    return ordered.filter(({ row }) =>
      [...def.fields.map((f) => str(row[f.key])), str(row.manager_staff_name)]
        .join(" ")
        .toLowerCase()
        .includes(q),
    );
  }, [ordered, search, def]);

  const parentNameById = useMemo(
    () => new Map(rows.map((r) => [idOf(r.id), rowName(r)])),
    [rows],
  );

  // A category cannot become a child of itself or of its own descendants.
  const parentOptions = useMemo(() => {
    if (kind !== "categories") return [];
    const blocked = editingId !== null ? subtreeIds(rows, editingId) : new Set<number>();
    return flattenTree(rows).filter(({ row }) => {
      const id = idOf(row.id);
      return id === null || !blocked.has(id);
    });
  }, [kind, rows, editingId]);

  const openCreate = () => {
    setEditingId(null);
    setForm(blankForm(def));
    setMsg(null);
  };

  const openEdit = (row: Row) => {
    setEditingId(idOf(row.id));
    setForm(formFromRow(def, row));
    setMsg(null);
  };

  const save = async (e: FormEvent) => {
    e.preventDefault();
    if (!form || saving) return;
    setError(null);
    setMsg(null);

    const payload: Row = {};
    for (const f of def.fields) {
      const value = form[f.key];
      if (f.type === "checkbox") {
        payload[f.key] = Boolean(value);
        continue;
      }
      let text = str(value).trim();
      if (!text && f.slugFrom) text = slugify(str(form[f.slugFrom]).trim());
      if (f.key === "slug" && text) text = slugify(text);
      if (f.required && !text) {
        return setError(`“${f.label}” không được để trống.`);
      }
      if (f.type === "number") payload[f.key] = parseAmount(text) ?? 0;
      else if (f.type === "parent" || f.type === "staff") payload[f.key] = text ? Number(text) : null;
      else payload[f.key] = text;
    }

    setSaving(true);
    try {
      if (editingId !== null) {
        await apiFetch(`/admin/masterdata/${kind}/${editingId}/`, {
          method: "PATCH",
          body: JSON.stringify(payload),
        });
        setMsg(`Đã cập nhật ${def.singular} “${str(payload.name ?? payload.warehouse_name ?? payload.supplier_name)}”.`);
        toastSuccess(`Đã cập nhật ${def.singular} “${str(payload.name ?? payload.warehouse_name ?? payload.supplier_name)}”.`);
      } else {
        await apiFetch(`/admin/masterdata/${kind}/`, {
          method: "POST",
          body: JSON.stringify(payload),
        });
        setMsg(`Đã tạo ${def.singular} “${str(payload.name ?? payload.warehouse_name ?? payload.supplier_name)}”.`);
        toastSuccess(`Đã tạo ${def.singular} “${str(payload.name ?? payload.warehouse_name ?? payload.supplier_name)}”.`);
      }
      setForm(null);
      setEditingId(null);
      await load(kind);
    } catch (err) {
      if (is401(err)) return onUnauthorized();
      setError(errorText(err, `Lưu ${def.singular} thất bại.`));
      toastError(errorText(err, `Lưu ${def.singular} thất bại.`));
    } finally {
      setSaving(false);
    }
  };

  const remove = (row: Row) => {
    const id = idOf(row.id);
    if (id === null) return;
    // Loại sản phẩm có loại con/sản phẩm phụ thuộc: vẫn hỏi xác nhận
    // trước, sau đó mới vào cửa sổ hoàn tác như các mục khác.
    if (
      kind === "categories" &&
      !window.confirm(
        `Xóa ${def.singular} “${rowName(row)}”? Loại con và sản phẩm thuộc loại này có thể bị ảnh hưởng — kiểm tra lại sau khi xóa.`,
      )
    ) {
      return;
    }
    setError(null);
    setMsg(null);
    const index = rows.findIndex((r) => idOf(r.id) === id);
    const restoreRow = () =>
      setRows((prev) => {
        if (prev.some((r) => idOf(r.id) === id)) return prev;
        const next = [...prev];
        next.splice(Math.min(Math.max(index, 0), next.length), 0, row);
        return next;
      });
    setRows((prev) => prev.filter((r) => idOf(r.id) !== id));
    if (editingId === id) {
      setForm(null);
      setEditingId(null);
    }
    const deleteKind = kind;
    deleteWithUndo({
      message: `Đã xóa ${def.singular} “${rowName(row)}”.`,
      perform: () =>
        apiFetch(`/admin/masterdata/${deleteKind}/${id}/`, { method: "DELETE" }),
      onUndone: restoreRow,
      onDone: () => load(deleteKind),
      onError: (err) => {
        restoreRow();
        if (is401(err)) onUnauthorized();
      },
    });
  };

  const tableFields = def.fields.filter((f) => !f.hideInTable);

  const cellValue = (row: Row, f: FieldDef, depth: number) => {
    if (f.type === "checkbox") {
      return (
        <ActiveBadge
          active={boolOf(row[f.key], true)}
          activeLabel="Đang dùng"
          inactiveLabel="Đã tắt"
        />
      );
    }
    if (f.type === "staff") {
      const name = textOf(row.manager_staff_name);
      if (name !== "—") return name;
      const sid = idOf(row[f.key]);
      return staff.find((m) => m.id === sid)?.name ?? "— Chưa gắn nhân sự —";
    }
    if (f.type === "parent") {
      const parentId = fkId(row, "parent");
      return parentId !== null ? (parentNameById.get(parentId) ?? `#${parentId}`) : "— (gốc)";
    }
    const text = textOf(row[f.key]);
    if (f.key === "name" && kind === "categories" && depth > 0) {
      return (
        <span>
          <span aria-hidden className="text-orange-400/70">
            {"  ".repeat(depth)}└{" "}
          </span>
          {text}
        </span>
      );
    }
    return text;
  };

  return (
    <section>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="flex items-center gap-2.5 text-2xl font-black tracking-tight text-white uppercase italic">
            <Database className="size-6 text-orange-500" aria-hidden /> Masterdata
          </h2>
          <p className="mt-1 text-sm text-emerald-100/60">{def.hint}</p>
        </div>
        <div className="flex flex-wrap gap-2">
          <button type="button" onClick={() => void load(kind)} className={ghostBtnCls}>
            <RefreshCw className="size-4" aria-hidden /> Làm mới
          </button>
          <button type="button" onClick={openCreate} className={primaryBtnCls}>
            <Plus className="size-4" aria-hidden /> Thêm {def.singular}
          </button>
        </div>
      </div>

      <div className="mt-5 flex flex-wrap gap-2" role="tablist" aria-label="Loại danh mục">
        {KINDS.map((k) => (
          <button
            key={k.kind}
            type="button"
            role="tab"
            aria-selected={kind === k.kind}
            onClick={() => switchKind(k.kind)}
            className={`inline-flex h-11 items-center gap-2 rounded-full px-5 text-sm font-semibold transition ${
              kind === k.kind
                ? "bg-orange-500 text-emerald-950"
                : "border border-emerald-100/20 text-emerald-50 hover:bg-white/5"
            }`}
          >
            <k.icon className="size-4" aria-hidden /> {k.label}
          </button>
        ))}
      </div>

      <label className="relative mt-5 block max-w-md">
        <span className="sr-only">Tìm trong danh mục</span>
        <Search
          className="pointer-events-none absolute top-1/2 left-3.5 size-5 -translate-y-1/2 text-emerald-100/45"
          aria-hidden
        />
        <input
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder={`Tìm ${def.singular} theo mã, tên…`}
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
        <OpsModal title={editingId !== null ? `Chi tiết ${def.singular} #${editingId}` : `Thêm ${def.singular}`} subtitle={def.label} onClose={() => { setForm(null); setEditingId(null); }} maxWidth="max-w-3xl">
        <form onSubmit={save} noValidate>
          <div className="flex flex-wrap items-center justify-between gap-3">
            <h3 className="text-xl font-black tracking-tight text-white uppercase italic">
              {editingId !== null ? `Sửa ${def.singular} #${editingId}` : `Thêm ${def.singular}`}
            </h3>
            <button
              type="button"
              onClick={() => {
                setForm(null);
                setEditingId(null);
              }}
              className={smallBtnCls}
            >
              <X className="size-4" aria-hidden /> Đóng
            </button>
          </div>
          <div className="mt-5 grid gap-4 sm:grid-cols-2">
            {def.fields.map((f) => {
              if (f.type === "checkbox") {
                return (
                  <div key={f.key} className="flex items-end">
                    <Toggle
                      label={f.label}
                      checked={Boolean(form[f.key])}
                      onChange={(v) => setForm((prev) => (prev ? { ...prev, [f.key]: v } : prev))}
                    />
                  </div>
                );
              }
              if (f.type === "staff") {
                return (
                  <label key={f.key} className={labelCls}>
                    {f.label}
                    <select
                      value={str(form[f.key])}
                      onChange={(e) =>
                        setForm((prev) => (prev ? { ...prev, [f.key]: e.target.value } : prev))
                      }
                      className={`${inputCls} mt-1.5`}
                    >
                      <option value="">— Chưa gắn nhân sự —</option>
                      {staff
                        .filter((m) => m.id !== null)
                        .map((m) => (
                          <option key={m.id} value={String(m.id)}>
                            {m.name}
                          </option>
                        ))}
                    </select>
                  </label>
                );
              }
              if (f.type === "parent") {
                return (
                  <label key={f.key} className={labelCls}>
                    {f.label}
                    <select
                      value={str(form[f.key])}
                      onChange={(e) =>
                        setForm((prev) => (prev ? { ...prev, [f.key]: e.target.value } : prev))
                      }
                      className={`${inputCls} mt-1.5`}
                    >
                      <option value="">— Không có (loại gốc) —</option>
                      {parentOptions.map(({ row, depth }) => (
                        <option key={String(row.id)} value={String(row.id)}>
                          {"  ".repeat(depth)}
                          {depth > 0 ? "└ " : ""}
                          {rowName(row)}
                        </option>
                      ))}
                    </select>
                  </label>
                );
              }
              return (
                <label key={f.key} className={labelCls}>
                  {f.label}
                  {f.required ? " *" : ""}
                  <input
                    type={f.type === "number" ? "text" : f.type}
                    inputMode={f.type === "number" ? "numeric" : undefined}
                    value={str(form[f.key])}
                    onChange={(e) =>
                      setForm((prev) => (prev ? { ...prev, [f.key]: e.target.value } : prev))
                    }
                    placeholder={f.placeholder}
                    className={`${inputCls} mt-1.5`}
                  />
                </label>
              );
            })}
          </div>
          <div className="mt-6 flex flex-wrap gap-3 border-t border-emerald-100/10 pt-5">
            <button type="submit" disabled={saving} className={primaryBtnCls}>
              {saving ? (
                <LoaderCircle className="size-4 animate-spin" aria-hidden />
              ) : (
                <Save className="size-4" aria-hidden />
              )}
              {saving ? "Đang lưu…" : editingId !== null ? "Lưu thay đổi" : `Tạo ${def.singular}`}
            </button>
            <button
              type="button"
              onClick={() => {
                setForm(null);
                setEditingId(null);
              }}
              className={ghostBtnCls}
            >
              Hủy
            </button>
          </div>
        </form>
        </OpsModal>
      )}

      <div className="mt-6">
        {loading ? (
          <LoadingRow label={`Đang tải ${def.label.toLowerCase()}…`} />
        ) : visible.length === 0 ? (
          <EmptyRow
            label={
              search
                ? `Không tìm thấy ${def.singular} nào khớp từ khóa.`
                : `Chưa có ${def.singular} nào. Bấm “Thêm ${def.singular}” để tạo mới.`
            }
          />
        ) : (
          <div className="overflow-x-auto rounded-3xl border border-emerald-400/15 bg-[#0b1f13]">
            <table className="w-full min-w-[720px] text-left text-sm">
              <thead>
                <tr className="border-b border-emerald-400/15 text-xs tracking-widest text-orange-400 uppercase">
                  {tableFields.map((f) => (
                    <th key={f.key} className="px-4 py-3 text-left font-semibold">
                      {f.label}
                    </th>
                  ))}
                  <th className="px-4 py-3 text-right tabular-nums font-semibold">Thao tác</th>
                </tr>
              </thead>
              <tbody>
                {visible.map(({ row, depth }) => {
                  return (
                    <tr
                      key={String(row.id)}
                      className="border-b border-white/5 last:border-0"
                    >
                      {tableFields.map((f) => (
                        <td
                          key={f.key}
                          className={`px-4 py-3 ${/price|amount|quantity|sort|order|count|total/.test(f.key) ? "text-right tabular-nums" : "text-left"} ${
                            f.key === "name" ||
                            f.key === "warehouse_name" ||
                            f.key === "supplier_name"
                              ? "font-medium text-emerald-50"
                              : "text-emerald-100/70"
                          }`}
                        >
                          {cellValue(row, f, depth)}
                        </td>
                      ))}
                      <td className="px-4 py-3 text-right tabular-nums">
                        <div className="flex flex-wrap justify-end gap-2">
                          <button
                            type="button"
                            onClick={() => openEdit(row)}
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
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </section>
  );
}
