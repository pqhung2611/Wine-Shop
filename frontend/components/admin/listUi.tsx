"use client";

/**
 * Server-side list plumbing shared by the big admin tables (orders,
 * inventory, purchases, transfers, bundles): filters go to the API as
 * page/page_size/q/status/date_from/date_to/staff/product/sort and only
 * one page is ever loaded — never the whole table.
 */

import { useCallback, useEffect, useRef, useState } from "react";
import { ChevronLeft, ChevronRight, LoaderCircle, RotateCcw, Search } from "lucide-react";
import { apiFetch, parsePaginated } from "@/lib/api";
import { useArrowPagination } from "./adminShortcuts";
import type { Row, StaffMember } from "@/lib/adminOps";
import { errorText, ghostBtnCls, inputCls, is401, labelCls, smallBtnCls } from "./adminUi";

export type ListFilters = {
  page: number;
  pageSize: number;
  q: string;
  status: string;
  dateFrom: string;
  dateTo: string;
  staff: string;
  product: string;
  sort: string;
  extra: Record<string, string>;
};

const DEFAULT_FILTERS: ListFilters = {
  page: 1,
  pageSize: 20,
  q: "",
  status: "",
  dateFrom: "",
  dateTo: "",
  staff: "",
  product: "",
  sort: "",
  extra: {},
};

const LIST_STATE_PREFIX = "hole-admin-list:";

function readPersistedFilters(endpoint: string): Partial<ListFilters> | null {
  try {
    const raw = window.sessionStorage.getItem(LIST_STATE_PREFIX + endpoint);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<ListFilters>;
    return parsed && typeof parsed === "object" ? parsed : null;
  } catch {
    return null;
  }
}

/**
 * State nhớ trong phiên trình duyệt theo khóa menu (bộ lọc/trang của
 * các tab không dùng useServerList: khách hàng, nhật ký, tìm kiếm...).
 * Quay lại menu trong cùng phiên là thấy nguyên trạng thái cũ.
 */
export function useSessionState<T>(
  key: string,
  initial: T,
): [T, React.Dispatch<React.SetStateAction<T>>] {
  const [value, setValue] = useState<T>(() => {
    try {
      const raw = window.sessionStorage.getItem(LIST_STATE_PREFIX + key);
      return raw !== null ? (JSON.parse(raw) as T) : initial;
    } catch {
      return initial;
    }
  });
  useEffect(() => {
    try {
      window.sessionStorage.setItem(
        LIST_STATE_PREFIX + key,
        JSON.stringify(value),
      );
    } catch {
      /* storage bị chặn: bỏ qua */
    }
  }, [key, value]);
  return [value, setValue];
}

export function useServerList(
  endpoint: string,
  opts: {
    onUnauthorized: () => void;
    refreshNonce?: number;
    /** External search seed (topbar): applied whenever nonce changes. */
    querySeed?: { value: string; nonce: number };
    initial?: Partial<ListFilters>;
  },
) {
  const [filters, setFilters] = useState<ListFilters>(() => {
    // Nhớ bộ lọc/trang khi quay lại menu (sessionStorage theo endpoint);
    // initial của caller vẫn thắng các trường nó chỉ định rõ.
    const persisted =
      typeof window !== "undefined" ? readPersistedFilters(endpoint) : null;
    return {
      ...DEFAULT_FILTERS,
      ...(persisted ?? {}),
      ...opts.initial,
      extra: {
        ...DEFAULT_FILTERS.extra,
        ...(persisted?.extra ?? {}),
        ...(opts.initial?.extra ?? {}),
      },
    };
  });

  useEffect(() => {
    try {
      window.sessionStorage.setItem(
        LIST_STATE_PREFIX + endpoint,
        JSON.stringify(filters),
      );
    } catch {
      /* storage bị chặn: bỏ qua */
    }
  }, [endpoint, filters]);
  const [rows, setRows] = useState<Row[]>([]);
  const [count, setCount] = useState(0);
  const [totalPages, setTotalPages] = useState(1);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [localNonce, setLocalNonce] = useState(0);
  const { onUnauthorized, refreshNonce = 0, querySeed } = opts;

  // Debounce free-text fields so typing does not spam the API.
  const [debounced, setDebounced] = useState({ q: filters.q, product: filters.product });
  useEffect(() => {
    const t = window.setTimeout(
      () => setDebounced({ q: filters.q, product: filters.product }),
      400,
    );
    return () => window.clearTimeout(t);
  }, [filters.q, filters.product]);

  const seedNonce = useRef(0);
  useEffect(() => {
    if (querySeed && querySeed.nonce !== seedNonce.current) {
      seedNonce.current = querySeed.nonce;
      setFilters((f) => ({ ...f, q: querySeed.value, page: 1 }));
    }
  }, [querySeed]);

  const { page, pageSize, status, dateFrom, dateTo, staff, sort, extra } = filters;
  const extraKey = JSON.stringify(extra);

  useEffect(() => {
    let cancelled = false;
    const params = new URLSearchParams({
      page: String(page),
      page_size: String(pageSize),
    });
    if (debounced.q.trim()) params.set("q", debounced.q.trim());
    if (status) params.set("status", status);
    if (dateFrom) params.set("date_from", dateFrom);
    if (dateTo) params.set("date_to", dateTo);
    if (staff) params.set("staff", staff);
    if (debounced.product.trim()) params.set("product", debounced.product.trim());
    if (sort) params.set("sort", sort);
    for (const [k, v] of Object.entries(JSON.parse(extraKey) as Record<string, string>)) {
      if (v) params.set(k, v);
    }
    apiFetch<unknown>(`${endpoint}?${params.toString()}`)
      .then((data) => {
        if (cancelled) return;
        const parsed = parsePaginated<Row>(data);
        if (parsed.rows.length === 0 && page > 1 && parsed.count > 0) {
          // Trang đã nhớ vượt quá dữ liệu hiện tại: về trang cuối.
          setFilters((f) => ({ ...f, page: Math.max(1, parsed.totalPages) }));
          return;
        }
        setRows(parsed.rows);
        setCount(parsed.count);
        setTotalPages(Math.max(1, parsed.totalPages));
        setError(null);
        setLoading(false);
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        if (is401(err)) return onUnauthorized();
        setError(errorText(err, "Không tải được danh sách."));
        setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [
    endpoint,
    page,
    pageSize,
    status,
    dateFrom,
    dateTo,
    staff,
    sort,
    extraKey,
    debounced,
    refreshNonce,
    localNonce,
    onUnauthorized,
  ]);

  const patch = useCallback((partial: Partial<ListFilters>) => {
    setLoading(true);
    setFilters((f) => ({
      ...f,
      ...partial,
      // Any filter change (other than paging itself) goes back to page 1.
      page: partial.page ?? 1,
    }));
  }, []);

  const reset = useCallback(() => {
    setLoading(true);
    setFilters((f) => ({ ...DEFAULT_FILTERS, pageSize: f.pageSize, sort: f.sort }));
  }, []);

  const reload = useCallback(() => {
    setLoading(true);
    setLocalNonce((n) => n + 1);
  }, []);

  return {
    rows,
    setRows,
    count,
    totalPages,
    loading,
    error,
    filters,
    patch,
    reset,
    reload,
  };
}

export type ServerList = ReturnType<typeof useServerList>;

export function FilterBar({
  list,
  searchPlaceholder,
  statusOptions,
  staff,
  showStaff = true,
  showProduct = true,
  showDates = true,
  sortOptions,
  children,
}: {
  list: ServerList;
  searchPlaceholder: string;
  statusOptions?: { value: string; label: string }[];
  staff?: StaffMember[];
  showStaff?: boolean;
  showProduct?: boolean;
  showDates?: boolean;
  sortOptions: { value: string; label: string }[];
  children?: React.ReactNode;
}) {
  const f = list.filters;
  return (
    <div className="rounded-3xl border border-emerald-400/15 bg-[#0b1f13] p-4 sm:p-5">
      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <label className={`${labelCls} sm:col-span-2`}>
          Tìm kiếm
          <span className="relative mt-1.5 block">
            <Search
              className="pointer-events-none absolute top-1/2 left-3.5 size-4 -translate-y-1/2 text-emerald-100/45"
              aria-hidden
            />
            <input
              value={f.q}
              onChange={(e) => list.patch({ q: e.target.value })}
              placeholder={searchPlaceholder}
              className={`${inputCls} pl-10`}
            />
          </span>
        </label>
        {statusOptions && (
          <label className={labelCls}>
            Trạng thái
            <select
              value={f.status}
              onChange={(e) => list.patch({ status: e.target.value })}
              className={`${inputCls} mt-1.5`}
            >
              <option value="">Tất cả trạng thái</option>
              {statusOptions.map((o) => (
                <option key={o.value} value={o.value}>
                  {o.label}
                </option>
              ))}
            </select>
          </label>
        )}
        <label className={labelCls}>
          Sắp xếp
          <select
            value={f.sort}
            onChange={(e) => list.patch({ sort: e.target.value })}
            className={`${inputCls} mt-1.5`}
          >
            {sortOptions.map((o) => (
              <option key={o.value || "default"} value={o.value}>
                {o.label}
              </option>
            ))}
          </select>
        </label>
        {showStaff && staff && (
          <label className={labelCls}>
            Người phụ trách / kho
            <select
              value={f.staff}
              onChange={(e) => list.patch({ staff: e.target.value })}
              className={`${inputCls} mt-1.5`}
            >
              <option value="">Tất cả mọi người</option>
              {staff.map((s) => (
                <option key={s.name} value={s.name}>
                  {s.name}
                </option>
              ))}
            </select>
          </label>
        )}
        {showProduct && (
          <label className={labelCls}>
            Sản phẩm
            <input
              value={f.product}
              onChange={(e) => list.patch({ product: e.target.value })}
              placeholder="Tên sản phẩm hoặc SKU…"
              className={`${inputCls} mt-1.5`}
            />
          </label>
        )}
        {showDates && (
          <>
            <label className={labelCls}>
              Từ ngày
              <input
                type="date"
                value={f.dateFrom}
                onChange={(e) => list.patch({ dateFrom: e.target.value })}
                className={`${inputCls} mt-1.5 [color-scheme:dark]`}
              />
            </label>
            <label className={labelCls}>
              Đến ngày
              <input
                type="date"
                value={f.dateTo}
                onChange={(e) => list.patch({ dateTo: e.target.value })}
                className={`${inputCls} mt-1.5 [color-scheme:dark]`}
              />
            </label>
          </>
        )}
        {children}
      </div>
      <div className="mt-4 flex flex-wrap items-center gap-3">
        <button type="button" onClick={list.reset} className={smallBtnCls}>
          <RotateCcw className="size-4" aria-hidden /> Xóa bộ lọc
        </button>
        {list.loading && (
          <span className="inline-flex items-center gap-2 text-sm text-emerald-100/60">
            <LoaderCircle className="size-4 animate-spin" aria-hidden /> Đang tải…
          </span>
        )}
        <span className="ml-auto text-sm text-emerald-100/60">
          Tổng <strong className="text-orange-300">{list.count.toLocaleString("vi-VN")}</strong>{" "}
          dòng (lọc trên máy chủ)
        </span>
      </div>
    </div>
  );
}

export function Pager({ list }: { list: ServerList }) {
  const { page, pageSize } = list.filters;
  const rootRef = useRef<HTMLDivElement>(null);
  useArrowPagination({
    page,
    totalPages: list.totalPages,
    loading: list.loading,
    onPage: (p) => list.patch({ page: p }),
    rootRef,
  });
  const from = list.count === 0 ? 0 : (page - 1) * pageSize + 1;
  const to = Math.min(list.count, page * pageSize);
  return (
    <div ref={rootRef} className="mt-4 flex flex-wrap items-center gap-3">
      <p className="text-sm text-emerald-100/65 tabular-nums">
        Hiển thị {from.toLocaleString("vi-VN")}–{to.toLocaleString("vi-VN")} /{" "}
        {list.count.toLocaleString("vi-VN")} · Trang {page}/{list.totalPages}
        <span className="ml-2 hidden text-emerald-100/40 lg:inline">
          (←/→ chuyển trang)
        </span>
      </p>
      <label className="ml-auto flex items-center gap-2 text-sm text-emerald-100/65">
        Mỗi trang
        <select
          value={pageSize}
          onChange={(e) => list.patch({ pageSize: Number(e.target.value) })}
          className="h-10 rounded-full border border-emerald-100/20 bg-[#06120b] px-3 text-emerald-50 focus:border-orange-400 focus:outline-none"
        >
          {[10, 20, 50, 100].map((n) => (
            <option key={n} value={n}>
              {n}
            </option>
          ))}
        </select>
      </label>
      <div className="flex w-full gap-2 sm:w-auto [&>button]:flex-1 sm:[&>button]:flex-none">
        <button
          type="button"
          disabled={page <= 1 || list.loading}
          onClick={() => list.patch({ page: page - 1 })}
          className={ghostBtnCls}
        >
          <ChevronLeft className="size-4" aria-hidden /> Trước
        </button>
        <button
          type="button"
          disabled={page >= list.totalPages || list.loading}
          onClick={() => list.patch({ page: page + 1 })}
          className={ghostBtnCls}
        >
          Sau <ChevronRight className="size-4" aria-hidden />
        </button>
      </div>
    </div>
  );
}

/** Bảng cuộn ngang trong khung riêng trên điện thoại, không vỡ layout trang. */
export const tableWrapCls =
  "max-w-full overflow-x-auto overscroll-x-contain rounded-3xl border border-emerald-400/15 bg-[#0b1f13] [scrollbar-width:thin]";
export const thCls = "px-4 py-3 text-left font-semibold whitespace-nowrap";
export const numThCls = `${thCls} text-right tabular-nums`;
export const centerThCls = `${thCls} text-center`;
export const tdCls = "px-4 py-3 text-left align-top";
export const numTdCls = `${tdCls} text-right tabular-nums`;
export const centerTdCls = `${tdCls} text-center`;
