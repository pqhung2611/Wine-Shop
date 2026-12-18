"use client";

/**
 * Shared building blocks for the admin CRUD tabs (Catalog / Masterdata /
 * Recipes) so padding, button heights and field styling stay uniform with
 * the existing admin page (emerald-950 backdrop, orange accent, h-11
 * controls, rounded-full buttons).
 */

import { CircleAlert, Inbox } from "lucide-react";
import { ApiError } from "@/lib/api";
import { idOf, pick, type Row } from "@/lib/adminOps";

export const inputCls =
  "h-11 w-full rounded-xl border border-emerald-100/20 bg-[#06120b] px-3.5 text-emerald-50 placeholder:text-emerald-100/35 focus:border-orange-400 focus:outline-none";
export const textareaCls =
  "w-full rounded-xl border border-emerald-100/20 bg-[#06120b] px-3.5 py-3 text-emerald-50 placeholder:text-emerald-100/35 focus:border-orange-400 focus:outline-none";
export const labelCls = "block text-sm font-medium text-emerald-100/80";
export const primaryBtnCls =
  "inline-flex h-11 items-center justify-center gap-2 rounded-full bg-orange-500 px-5 text-sm font-semibold whitespace-nowrap text-emerald-950 transition hover:bg-orange-400 disabled:opacity-50";
export const ghostBtnCls =
  "inline-flex h-11 items-center justify-center gap-2 rounded-full border border-emerald-100/25 px-5 text-sm font-semibold whitespace-nowrap text-emerald-50 transition hover:bg-white/5 disabled:opacity-50";
export const smallBtnCls =
  "inline-flex h-10 items-center justify-center gap-1.5 rounded-full border border-emerald-100/20 px-4 text-sm font-semibold whitespace-nowrap text-emerald-50 transition hover:bg-white/5 disabled:opacity-50";
export const panelCls =
  "rounded-3xl border border-emerald-400/15 bg-[#0b1f13] p-5 sm:p-6";

export function is401(err: unknown): boolean {
  return err instanceof ApiError && err.status === 401;
}

export function errorText(err: unknown, fallback: string): string {
  return err instanceof Error && err.message ? err.message : fallback;
}

/** "Jagermeister CoolPack" -> "jagermeister-coolpack"; strips Vietnamese marks. */
export function slugify(value: string): string {
  return value
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/đ/g, "d")
    .replace(/ä/g, "a")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

export function str(value: unknown): string {
  if (value === undefined || value === null) return "";
  if (typeof value === "object") return "";
  return String(value);
}

/** Display name of a row across the masterdata/product shapes. */
export function rowName(row: Row): string {
  return (
    str(pick(row, ["name", "warehouse_name", "supplier_name", "title"])) ||
    str(pick(row, ["code", "warehouse_code", "supplier_code"])) ||
    `#${str(row.id)}`
  );
}

/** Foreign-key id from `<key>_id`, a nested object, or a bare numeric value. */
export function fkId(row: Row, key: string): number | null {
  return idOf(pick(row, [`${key}_id`, key]));
}

export function boolOf(value: unknown, fallback = true): boolean {
  if (typeof value === "boolean") return value;
  if (value === undefined || value === null) return fallback;
  if (typeof value === "string") return !["false", "0", "no", ""].includes(value.toLowerCase());
  return Boolean(value);
}

/**
 * Parse a money/quantity field: "400.000" (vi thousand separator) and
 * "400000" -> 400000; backend decimal strings "400000.00" -> 400000 too
 * (two decimal digits, unlike the three-digit thousand groups).
 */
export function parseAmount(value: string): number | null {
  const text = value.trim();
  if (/^-?\d+\.\d{2}$/.test(text)) return Math.round(Number(text));
  const digits = text.replace(/[^\d-]/g, "");
  if (digits === "" || digits === "-") return null;
  const n = Number(digits);
  return Number.isFinite(n) ? n : null;
}

export type TreeRow = { row: Row; depth: number };

/**
 * Flatten parent/child rows (categories) depth-first, siblings ordered by
 * sort_order then name. Orphans and cycles are appended at depth 0 so no
 * row ever disappears from the UI.
 */
export function flattenTree(rows: Row[]): TreeRow[] {
  const byId = new Map<number, Row>();
  for (const r of rows) {
    const id = idOf(r.id);
    if (id !== null) byId.set(id, r);
  }
  const children = new Map<number | null, Row[]>();
  for (const r of rows) {
    const parentId = fkId(r, "parent");
    const key = parentId !== null && byId.has(parentId) ? parentId : null;
    const list = children.get(key) ?? [];
    list.push(r);
    children.set(key, list);
  }
  const sortRows = (list: Row[]) =>
    list.slice().sort((a, b) => {
      const bySort = Number(a.sort_order ?? 0) - Number(b.sort_order ?? 0);
      return bySort !== 0 ? bySort : rowName(a).localeCompare(rowName(b), "vi");
    });

  const out: TreeRow[] = [];
  const visited = new Set<number>();
  const walk = (parentId: number | null, depth: number) => {
    for (const row of sortRows(children.get(parentId) ?? [])) {
      const id = idOf(row.id);
      if (id !== null) {
        if (visited.has(id)) continue;
        visited.add(id);
      }
      out.push({ row, depth });
      if (id !== null) walk(id, depth + 1);
    }
  };
  walk(null, 0);
  // Anything unreachable (cycle) still shows up, flat.
  for (const row of sortRows(rows)) {
    const id = idOf(row.id);
    if (id === null || !visited.has(id)) out.push({ row, depth: 0 });
  }
  return out;
}

/** Ids of a category plus all its descendants (to block cyclic parents). */
export function subtreeIds(rows: Row[], rootId: number): Set<number> {
  const result = new Set<number>([rootId]);
  let grew = true;
  while (grew) {
    grew = false;
    for (const r of rows) {
      const id = idOf(r.id);
      const parentId = fkId(r, "parent");
      if (id !== null && parentId !== null && result.has(parentId) && !result.has(id)) {
        result.add(id);
        grew = true;
      }
    }
  }
  return result;
}

export function Notice({
  kind,
  children,
}: {
  kind: "error" | "success";
  children: React.ReactNode;
}) {
  if (kind === "error") {
    return (
      <p
        role="alert"
        className="flex gap-2 rounded-xl border border-red-400/40 bg-red-400/10 px-4 py-3 text-sm text-red-200"
      >
        <CircleAlert className="mt-0.5 size-4 shrink-0" aria-hidden /> {children}
      </p>
    );
  }
  return (
    <p className="rounded-xl border border-emerald-400/30 bg-emerald-400/10 px-4 py-3 text-sm text-emerald-100">
      {children}
    </p>
  );
}

/**
 * Skeleton danh sách dùng chung: các thanh pulse mô phỏng dòng bảng
 * (text trái, số phải) để layout không nhảy khi dữ liệu về.
 * Dùng cho mọi danh sách admin chính qua LoadingRow.
 */
export function TableSkeleton({
  label,
  rows = 6,
}: {
  label: string;
  rows?: number;
}) {
  const widths = ["w-2/5", "w-3/5", "w-1/3", "w-1/2", "w-2/5", "w-3/5", "w-1/3", "w-1/2"];
  return (
    <div
      role="status"
      aria-label={label}
      className="overflow-hidden rounded-3xl border border-emerald-400/15 bg-[#0b1f13]"
    >
      <div aria-hidden className="border-b border-emerald-400/15 px-4 py-3.5">
        <div className="h-3.5 w-32 animate-pulse rounded-full bg-orange-500/25" />
      </div>
      <ul aria-hidden className="divide-y divide-white/5">
        {Array.from({ length: rows }, (_, i) => (
          <li key={i} className="flex items-center gap-4 px-4 py-3.5">
            <span className="size-10 shrink-0 animate-pulse rounded-2xl bg-white/[0.06]" />
            <span className="min-w-0 flex-1 space-y-2">
              <span
                className={`block h-3.5 ${widths[i % widths.length]} animate-pulse rounded-full bg-white/[0.09]`}
              />
              <span className="block h-3 w-1/4 animate-pulse rounded-full bg-white/[0.05]" />
            </span>
            <span className="hidden h-3.5 w-20 shrink-0 animate-pulse rounded-full bg-white/[0.07] sm:block" />
            <span className="h-3.5 w-16 shrink-0 animate-pulse rounded-full bg-orange-500/20" />
          </li>
        ))}
      </ul>
      <p className="sr-only">{label}</p>
    </div>
  );
}

export function LoadingRow({ label }: { label: string }) {
  return <TableSkeleton label={label} />;
}

/**
 * Trạng thái trống dùng chung: icon trong vòng tròn, tiêu đề rõ,
 * gợi ý hành động tiếp theo và nút tùy chọn (xóa bộ lọc / thêm mới).
 */
export function EmptyState({
  label,
  hint,
  action,
}: {
  label: string;
  hint?: string;
  action?: React.ReactNode;
}) {
  return (
    <div className="flex flex-col items-center rounded-3xl border border-dashed border-emerald-100/20 bg-[#0b1f13]/60 px-5 py-12 text-center sm:py-14">
      <span className="flex size-14 items-center justify-center rounded-full bg-orange-500/10 ring-1 ring-orange-500/25">
        <Inbox className="size-7 text-orange-400" aria-hidden />
      </span>
      <p className="mt-4 max-w-prose text-base font-bold text-emerald-50">{label}</p>
      {hint && (
        <p className="mt-1.5 max-w-prose text-sm leading-relaxed text-emerald-100/55">
          {hint}
        </p>
      )}
      {action && <div className="mt-5 flex flex-wrap justify-center gap-3">{action}</div>}
    </div>
  );
}

export function EmptyRow({
  label,
  hint,
  action,
}: {
  label: string;
  hint?: string;
  action?: React.ReactNode;
}) {
  return <EmptyState label={label} hint={hint} action={action} />;
}

export function Toggle({
  label,
  hint,
  checked,
  onChange,
}: {
  label: string;
  hint?: string;
  checked: boolean;
  onChange: (v: boolean) => void;
}) {
  return (
    <label className="flex h-11 cursor-pointer items-center gap-2.5 text-sm font-medium text-emerald-100/85 select-none">
      <input
        type="checkbox"
        checked={checked}
        onChange={(e) => onChange(e.target.checked)}
        className="size-5 shrink-0 accent-orange-500"
      />
      <span>
        {label}
        {hint && <span className="block text-xs font-normal text-emerald-100/50">{hint}</span>}
      </span>
    </label>
  );
}

export function ActiveBadge({ active, activeLabel = "Hiển thị", inactiveLabel = "Đang ẩn" }: {
  active: boolean;
  activeLabel?: string;
  inactiveLabel?: string;
}) {
  return (
    <span
      className={`inline-flex items-center rounded-full px-2.5 py-1 text-xs font-bold ${
        active ? "bg-emerald-400/15 text-emerald-300" : "bg-red-400/15 text-red-300"
      }`}
    >
      {active ? activeLabel : inactiveLabel}
    </span>
  );
}
