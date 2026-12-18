"use client";

/**
 * Nhật ký thao tác (audit log): bảng phân trang trên máy chủ, lọc theo
 * từ khóa / người dùng / hành động / khoảng ngày, popup chi tiết.
 *
 * Endpoint backend:
 *   GET /api/admin/audit-logs/?page=&page_size=&q=&user=&action=
 *       &date_from=YYYY-MM-DD&date_to=YYYY-MM-DD
 *       -> envelope phân trang; dòng gồm module_code, entity_name,
 *          entity_id, action, changed_by{username,full_name},
 *          username, user_full_name, ip_address, old_data, new_data,
 *          changed_at/created_at.
 *   GET /api/admin/audit-logs/filters/ -> gợi ý {actions, users,...}
 * Parser phòng thủ: chấp nhận mảng trần (khi đó tự lọc + cắt trang ở
 * client), {results}, {items}; tên trường linh hoạt (actor/user,
 * action/action_type, entity_type/model, changes/old_values...).
 * UIUX: text/ngày trái, badge hành động căn giữa, số tabular-nums.
 */

import { useCallback, useEffect, useMemo, useState } from "react";
import {
  ChevronLeft,
  ChevronRight,
  Eye,
  LoaderCircle,
  RotateCcw,
  ScrollText,
  Search,
} from "lucide-react";
import { apiFetch, formatDate, parsePaginated } from "@/lib/api";
import { pick, textOf, type Row, type StaffMember } from "@/lib/adminOps";
import {
  EmptyRow,
  Notice,
  errorText,
  ghostBtnCls,
  inputCls,
  is401,
  labelCls,
  panelCls,
  smallBtnCls,
} from "./adminUi";
import { centerTdCls, centerThCls, tableWrapCls, tdCls, thCls, useSessionState } from "./listUi";
import { useArrowPagination } from "./adminShortcuts";
import { InfoGrid, OpsModal } from "./opsUi";

const ACTION_SUGGESTIONS = [
  "CREATE", "UPDATE", "DELETE", "LOGIN", "LOGOUT",
  "APPROVE", "CANCEL", "COMPLETE", "EXPORT", "IMPORT",
];

const ACTION_LABELS: Record<string, string> = {
  CREATE: "Tạo mới",
  CREATED: "Tạo mới",
  INSERT: "Tạo mới",
  UPDATE: "Cập nhật",
  UPDATED: "Cập nhật",
  EDIT: "Cập nhật",
  DELETE: "Xóa",
  DELETED: "Xóa",
  LOGIN: "Đăng nhập",
  LOGOUT: "Đăng xuất",
  APPROVE: "Phê duyệt",
  APPROVED: "Phê duyệt",
  CANCEL: "Hủy",
  CANCELLED: "Hủy",
  COMPLETE: "Hoàn thành",
  COMPLETED: "Hoàn thành",
  EXPORT: "Xuất file",
  IMPORT: "Nhập dữ liệu",
};

const ACTION_BADGE: Record<string, string> = {
  CREATE: "bg-emerald-400/15 text-emerald-300",
  UPDATE: "bg-sky-400/15 text-sky-300",
  DELETE: "bg-red-400/15 text-red-300",
  LOGIN: "bg-violet-400/15 text-violet-300",
  LOGOUT: "bg-white/10 text-emerald-100/70",
  CANCEL: "bg-red-400/15 text-red-300",
  APPROVE: "bg-orange-500/20 text-orange-300",
  COMPLETE: "bg-emerald-400/15 text-emerald-300",
};

function actionCode(row: Row): string {
  const v = pick(row, ["action", "action_type", "event", "event_type", "verb", "operation"]);
  if (v && typeof v === "object") {
    const o = v as Row;
    return String(pick(o, ["code", "name", "label"]) ?? "").toUpperCase();
  }
  return v ? String(v).toUpperCase() : "";
}

function actionLabel(row: Row): string {
  const named = pick(row, ["action_label", "action_name", "event_label"]);
  if (named !== undefined) return textOf(named);
  const code = actionCode(row);
  return ACTION_LABELS[code] ?? (code || "—");
}

function ActionBadge({ row }: { row: Row }) {
  const code = actionCode(row);
  const base = code.replace(/D$/, ""); // CREATED -> CREATE cho màu badge
  return (
    <span
      className={`inline-flex items-center justify-center rounded-full px-2.5 py-1 text-xs font-bold whitespace-nowrap ${
        ACTION_BADGE[code] ?? ACTION_BADGE[base] ?? "bg-white/10 text-emerald-100/75"
      }`}
      title={code || undefined}
    >
      {actionLabel(row)}
    </span>
  );
}

function userText(row: Row): string {
  const v = pick(row, [
    "user_full_name", "user_name", "actor_name", "username", "staff_name",
    "performed_by_name", "changed_by", "user", "actor", "performed_by",
    "created_by", "staff",
  ]);
  return v === undefined ? "Hệ thống" : textOf(v);
}

function entityText(row: Row): string {
  const type = pick(row, [
    "entity_type", "model_name", "object_type", "resource_type",
    "entity", "model", "resource", "target_type",
  ]);
  const repr = pick(row, ["object_repr", "entity_name", "target_name", "object_name", "target"]);
  const id = pick(row, ["object_id", "entity_id", "target_id", "record_id"]);
  const parts = [
    type !== undefined ? textOf(type) : "",
    repr !== undefined && typeof repr !== "object" ? String(repr) : "",
    id !== undefined ? `#${textOf(id)}` : "",
  ].filter((p) => p && p !== "—");
  return parts.length > 0 ? parts.join(" · ") : "—";
}

function descriptionText(row: Row): string {
  const v = pick(row, ["description", "message", "summary", "detail", "note"]);
  if (v !== undefined && typeof v !== "object") return String(v);
  // Backend không có mô tả tự do: ghép module + đối tượng cho dễ đọc.
  const moduleCode = pick(row, ["module_code", "module"]);
  const entity = entityText(row);
  const parts = [
    moduleCode !== undefined ? textOf(moduleCode) : "",
    entity !== "—" ? entity : "",
  ].filter(Boolean);
  return parts.join(" · ");
}

function createdAt(row: Row): unknown {
  return pick(row, ["created_at", "timestamp", "time", "performed_at", "date"]);
}

function valueText(value: unknown): string {
  if (value === undefined || value === null || value === "") return "—";
  if (typeof value === "boolean") return value ? "Có" : "Không";
  if (typeof value === "object") return JSON.stringify(value);
  return String(value);
}

/** Bảng thay đổi: {field: {old,new}|{from,to}|giá trị} hoặc old/new values. */
function ChangesTable({ row }: { row: Row }) {
  const changes = pick(row, ["changes", "changed_fields", "diff"]);
  const oldValues = pick(row, ["old_values", "before", "old_data"]);
  const newValues = pick(row, ["new_values", "after", "new_data"]);

  const entries: { field: string; before: string; after: string }[] = [];
  if (changes && typeof changes === "object" && !Array.isArray(changes)) {
    for (const [field, v] of Object.entries(changes as Row)) {
      if (v && typeof v === "object" && !Array.isArray(v)) {
        const o = v as Row;
        entries.push({
          field,
          before: valueText(pick(o, ["old", "from", "before", "previous"])),
          after: valueText(pick(o, ["new", "to", "after", "current", "value"])),
        });
      } else {
        entries.push({ field, before: "—", after: valueText(v) });
      }
    }
  } else if (
    (oldValues && typeof oldValues === "object") ||
    (newValues && typeof newValues === "object")
  ) {
    const oldRow = (oldValues ?? {}) as Row;
    const newRow = (newValues ?? {}) as Row;
    for (const field of Array.from(new Set([...Object.keys(oldRow), ...Object.keys(newRow)]))) {
      entries.push({
        field,
        before: valueText(oldRow[field]),
        after: valueText(newRow[field]),
      });
    }
  }

  if (entries.length === 0) return null;
  return (
    <div className={`${tableWrapCls} mt-5`}>
      <table className="w-full min-w-[520px] text-left text-sm">
        <thead>
          <tr className="border-b border-emerald-400/15 text-xs tracking-widest text-orange-400 uppercase">
            <th className={thCls}>Trường</th>
            <th className={thCls}>Trước</th>
            <th className={thCls}>Sau</th>
          </tr>
        </thead>
        <tbody>
          {entries.map((e) => (
            <tr key={e.field} className="border-b border-white/5 last:border-0">
              <td className={`${tdCls} font-semibold break-all text-emerald-50`}>{e.field}</td>
              <td className={`${tdCls} break-words text-emerald-100/60`}>{e.before}</td>
              <td className={`${tdCls} break-words text-orange-200`}>{e.after}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export default function AuditLogTab({
  staff,
  onUnauthorized,
  refreshNonce = 0,
}: {
  staff?: StaffMember[];
  onUnauthorized: () => void;
  refreshNonce?: number;
}) {
  const [q, setQ] = useSessionState("audit:q", "");
  const [user, setUser] = useSessionState("audit:user", "");
  const [action, setAction] = useSessionState("audit:action", "");
  const [dateFrom, setDateFrom] = useSessionState("audit:dateFrom", "");
  const [dateTo, setDateTo] = useSessionState("audit:dateTo", "");
  const [page, setPage] = useSessionState("audit:page", 1);
  const [pageSize, setPageSize] = useSessionState("audit:pageSize", 20);

  const [rows, setRows] = useState<Row[]>([]);
  const [count, setCount] = useState(0);
  const [totalPages, setTotalPages] = useState(1);
  const [bareArray, setBareArray] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [detail, setDetail] = useState<Row | null>(null);
  const [filterUsers, setFilterUsers] = useState<string[]>([]);
  const [filterActions, setFilterActions] = useState<string[]>([]);
  const [localNonce, setLocalNonce] = useState(0);

  // Debounce ô text để không gọi API theo từng phím gõ.
  const [debounced, setDebounced] = useState({ q, user, action });
  useEffect(() => {
    const t = window.setTimeout(() => setDebounced({ q, user, action }), 400);
    return () => window.clearTimeout(t);
  }, [q, user, action]);

  const fetchLogs = useCallback(async () => {
    const params = new URLSearchParams({
      page: String(page),
      page_size: String(pageSize),
    });
    if (debounced.q.trim()) params.set("q", debounced.q.trim());
    if (debounced.user.trim()) params.set("user", debounced.user.trim());
    if (debounced.action.trim()) params.set("action", debounced.action.trim());
    if (dateFrom) params.set("date_from", dateFrom);
    if (dateTo) params.set("date_to", dateTo);
    try {
      const payload = await apiFetch<unknown>(`/admin/audit-logs/?${params.toString()}`);
      return {
        parsed: parsePaginated<Row>(payload),
        bareArray: Array.isArray(payload),
        error: null as string | null,
        unauthorized: false,
      };
    } catch (err) {
      return {
        parsed: null,
        bareArray: false,
        error: errorText(err, "Không tải được nhật ký thao tác."),
        unauthorized: is401(err),
      };
    }
  }, [page, pageSize, debounced, dateFrom, dateTo]);

  const applyLogs = useCallback(
    (r: Awaited<ReturnType<typeof fetchLogs>>) => {
      if (r.unauthorized) return onUnauthorized();
      if (r.parsed) {
        setRows(r.parsed.rows);
        setCount(r.parsed.count);
        setTotalPages(Math.max(1, r.parsed.totalPages));
        setBareArray(r.bareArray);
      }
      setError(r.error);
      setLoading(false);
    },
    [onUnauthorized],
  );

  useEffect(() => {
    let cancelled = false;
    fetchLogs().then((r) => {
      if (!cancelled) applyLogs(r);
    });
    return () => {
      cancelled = true;
    };
  }, [fetchLogs, applyLogs, refreshNonce, localNonce]);

  useEffect(() => {
    let cancelled = false;
    apiFetch<unknown>("/admin/audit-logs/filters/")
      .then((payload) => {
        if (cancelled) return;
        const data =
          payload && typeof payload === "object" && !Array.isArray(payload)
            ? ((payload as Row).data as Row | undefined) ?? (payload as Row)
            : {};
        if (Array.isArray(data.actions)) {
          setFilterActions(data.actions.map((a) => String(a)));
        }
        if (Array.isArray(data.users)) {
          const names = (data.users as Row[]).flatMap((u) =>
            [u.full_name, u.username]
              .filter((v) => typeof v === "string" && v)
              .map((v) => String(v)),
          );
          setFilterUsers(Array.from(new Set(names)));
        }
      })
      .catch(() => {
        /* gợi ý lọc là tùy chọn */
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const patchFilter = (fn: () => void) => {
    fn();
    setLoading(true);
    setPage(1);
  };

  const resetFilters = () => {
    setLoading(true);
    setQ("");
    setUser("");
    setAction("");
    setDateFrom("");
    setDateTo("");
    setPage(1);
  };

  /**
   * Backend trả mảng trần (chưa phân trang/lọc phía máy chủ): tự lọc +
   * cắt trang ở client để bảng vẫn dùng được. Response đã phân trang
   * thì tin nguyên số liệu máy chủ.
   */
  const clientPaged = bareArray && rows.length > pageSize;
  const filtered = useMemo(() => {
    if (!clientPaged) return rows;
    const needle = debounced.q.trim().toLowerCase();
    const userNeedle = debounced.user.trim().toLowerCase();
    const actionNeedle = debounced.action.trim().toLowerCase();
    return rows.filter((r) => {
      if (userNeedle && !userText(r).toLowerCase().includes(userNeedle)) return false;
      if (actionNeedle && !actionCode(r).toLowerCase().includes(actionNeedle)) return false;
      if (dateFrom || dateTo) {
        const day = String(createdAt(r) ?? "").slice(0, 10);
        if (dateFrom && day < dateFrom) return false;
        if (dateTo && day > dateTo) return false;
      }
      if (needle) {
        const haystack = `${userText(r)} ${actionLabel(r)} ${entityText(r)} ${descriptionText(r)}`.toLowerCase();
        if (!haystack.includes(needle)) return false;
      }
      return true;
    });
  }, [clientPaged, rows, debounced, dateFrom, dateTo]);

  const displayCount = clientPaged ? filtered.length : count;
  const displayTotalPages = clientPaged
    ? Math.max(1, Math.ceil(filtered.length / pageSize))
    : totalPages;
  const displayRows = clientPaged
    ? filtered.slice((page - 1) * pageSize, page * pageSize)
    : rows;
  useArrowPagination({
    page,
    totalPages: displayTotalPages,
    loading,
    onPage: (p) => {
      setLoading(true);
      setPage(p);
    },
  });
  const from = displayCount === 0 ? 0 : (page - 1) * pageSize + 1;
  const to = Math.min(displayCount, page * pageSize);

  return (
    <section>
      <h2 className="flex items-center gap-2.5 text-2xl font-black tracking-tight text-white uppercase italic">
        <ScrollText className="size-6 text-orange-500" aria-hidden />
        Nhật ký thao tác
      </h2>
      <p className="mt-1 max-w-prose text-sm text-emerald-100/60">
        Ai đã làm gì, lúc nào — tạo/sửa/xóa đơn hàng, tồn kho, nhập hàng, đăng
        nhập… Lọc theo người dùng, hành động và khoảng ngày; bấm Chi tiết để
        xem thay đổi trước/sau.
      </p>

      {error && (
        <div className="mt-5">
          <Notice kind="error">{error}</Notice>
        </div>
      )}

      <div className={`${panelCls} mt-6`}>
        <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
          <label className={`${labelCls} sm:col-span-2`}>
            Tìm kiếm
            <span className="relative mt-1.5 block">
              <Search
                className="pointer-events-none absolute top-1/2 left-3.5 size-4 -translate-y-1/2 text-emerald-100/45"
                aria-hidden
              />
              <input
                value={q}
                onChange={(e) => patchFilter(() => setQ(e.target.value))}
                placeholder="Nội dung, đối tượng, mã đơn…"
                className={`${inputCls} pl-10`}
              />
            </span>
          </label>
          <label className={labelCls}>
            Người dùng
            <input
              value={user}
              onChange={(e) => patchFilter(() => setUser(e.target.value))}
              placeholder="Tên hoặc username…"
              list="audit-user-suggestions"
              className={`${inputCls} mt-1.5`}
            />
            <datalist id="audit-user-suggestions">
              {Array.from(
                new Set([...(staff ?? []).map((s) => s.name), ...filterUsers]),
              ).map((name) => (
                <option key={name} value={name} />
              ))}
            </datalist>
          </label>
          <label className={labelCls}>
            Hành động
            <input
              value={action}
              onChange={(e) => patchFilter(() => setAction(e.target.value))}
              placeholder="CREATE, UPDATE, DELETE…"
              list="audit-action-suggestions"
              className={`${inputCls} mt-1.5`}
            />
            <datalist id="audit-action-suggestions">
              {Array.from(new Set([...filterActions, ...ACTION_SUGGESTIONS])).map((a) => (
                <option key={a} value={a}>
                  {ACTION_LABELS[a]}
                </option>
              ))}
            </datalist>
          </label>
          <label className={labelCls}>
            Từ ngày
            <input
              type="date"
              value={dateFrom}
              onChange={(e) => patchFilter(() => setDateFrom(e.target.value))}
              className={`${inputCls} mt-1.5 [color-scheme:dark]`}
            />
          </label>
          <label className={labelCls}>
            Đến ngày
            <input
              type="date"
              value={dateTo}
              onChange={(e) => patchFilter(() => setDateTo(e.target.value))}
              className={`${inputCls} mt-1.5 [color-scheme:dark]`}
            />
          </label>
        </div>
        <div className="mt-4 flex flex-wrap items-center gap-3">
          <button type="button" onClick={resetFilters} className={smallBtnCls}>
            <RotateCcw className="size-4" aria-hidden /> Xóa bộ lọc
          </button>
          {loading && (
            <span className="inline-flex items-center gap-2 text-sm text-emerald-100/60">
              <LoaderCircle className="size-4 animate-spin" aria-hidden /> Đang tải…
            </span>
          )}
          <span className="ml-auto text-sm text-emerald-100/60">
            Tổng{" "}
            <strong className="text-orange-300 tabular-nums">
              {displayCount.toLocaleString("vi-VN")}
            </strong>{" "}
            dòng nhật ký
          </span>
        </div>
      </div>

      <div className={`${tableWrapCls} mt-5`}>
        <table className="w-full min-w-[880px] text-left text-sm">
          <thead>
            <tr className="border-b border-emerald-400/15 text-xs tracking-widest text-orange-400 uppercase">
              <th className={thCls}>Thời gian</th>
              <th className={thCls}>Người dùng</th>
              <th className={centerThCls}>Hành động</th>
              <th className={thCls}>Đối tượng</th>
              <th className={thCls}>Mô tả</th>
              <th className={centerThCls}>Chi tiết</th>
            </tr>
          </thead>
          <tbody>
            {displayRows.map((row, i) => (
              <tr
                key={String(row.id ?? i)}
                className="border-b border-white/5 last:border-0 hover:bg-white/[0.02]"
              >
                <td className={`${tdCls} whitespace-nowrap text-emerald-100/75 tabular-nums`}>
                  {formatDate(createdAt(row))}
                </td>
                <td className={`${tdCls} font-semibold text-emerald-50`}>
                  {userText(row)}
                </td>
                <td className={centerTdCls}>
                  <ActionBadge row={row} />
                </td>
                <td className={`${tdCls} max-w-56 truncate text-emerald-100/75`} title={entityText(row)}>
                  {entityText(row)}
                </td>
                <td className={`${tdCls} max-w-80`}>
                  <span className="line-clamp-2 break-words text-emerald-100/70">
                    {descriptionText(row) || "—"}
                  </span>
                </td>
                <td className={centerTdCls}>
                  <button
                    type="button"
                    onClick={() => setDetail(row)}
                    className={smallBtnCls}
                  >
                    <Eye className="size-4" aria-hidden /> Chi tiết
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        {!loading && displayRows.length === 0 && (
          <div className="p-4">
            <EmptyRow
              label={
                error
                  ? "Chưa tải được nhật ký thao tác."
                  : "Không có dòng nhật ký nào khớp bộ lọc."
              }
              hint={
                error
                  ? "Kiểm tra backend rồi bấm Thử lại."
                  : "Thử nới khoảng ngày hoặc xóa bớt điều kiện lọc."
              }
            />
            {error && (
              <div className="mt-4 flex justify-center">
                <button
                  type="button"
                  onClick={() => { setLoading(true); setLocalNonce((n) => n + 1); }}
                  className={ghostBtnCls}
                >
                  Thử lại
                </button>
              </div>
            )}
          </div>
        )}
      </div>

      <div className="mt-4 flex flex-wrap items-center gap-3">
        <p className="text-sm text-emerald-100/65 tabular-nums">
          Hiển thị {from.toLocaleString("vi-VN")}–{to.toLocaleString("vi-VN")} /{" "}
          {displayCount.toLocaleString("vi-VN")} · Trang {page}/{displayTotalPages}
        </p>
        <label className="ml-auto flex items-center gap-2 text-sm text-emerald-100/65">
          Mỗi trang
          <select
            value={pageSize}
            onChange={(e) => patchFilter(() => setPageSize(Number(e.target.value)))}
            className="h-10 rounded-full border border-emerald-100/20 bg-[#06120b] px-3 text-emerald-50 tabular-nums focus:border-orange-400 focus:outline-none"
          >
            {[10, 20, 50, 100].map((n) => (
              <option key={n} value={n}>
                {n}
              </option>
            ))}
          </select>
        </label>
        <div className="flex gap-2">
          <button
            type="button"
            disabled={page <= 1 || loading}
            onClick={() => { setLoading(true); setPage((p) => Math.max(1, p - 1)); }}
            className={ghostBtnCls}
          >
            <ChevronLeft className="size-4" aria-hidden /> Trước
          </button>
          <button
            type="button"
            disabled={page >= displayTotalPages || loading}
            onClick={() => { setLoading(true); setPage((p) => p + 1); }}
            className={ghostBtnCls}
          >
            Sau <ChevronRight className="size-4" aria-hidden />
          </button>
        </div>
      </div>

      {detail && (
        <OpsModal
          title="Chi tiết nhật ký"
          subtitle={`${userText(detail)} · ${formatDate(createdAt(detail))}`}
          badge={<ActionBadge row={detail} />}
          onClose={() => setDetail(null)}
          maxWidth="max-w-3xl"
          footer={
            <button type="button" onClick={() => setDetail(null)} className={ghostBtnCls}>
              Đóng
            </button>
          }
        >
          <InfoGrid
            items={[
              { label: "Thời gian", value: formatDate(createdAt(detail)) },
              { label: "Người dùng", value: userText(detail) },
              { label: "Hành động", value: actionLabel(detail) },
              { label: "Đối tượng", value: entityText(detail) },
              {
                label: "Địa chỉ IP",
                value: textOf(pick(detail, ["ip_address", "ip", "remote_addr"])),
              },
              {
                label: "Yêu cầu",
                value: (() => {
                  const method = pick(detail, ["method", "http_method"]);
                  const path = pick(detail, ["path", "url", "endpoint", "request_path"]);
                  const parts = [method, path]
                    .filter((v) => v !== undefined)
                    .map((v) => textOf(v));
                  return parts.length > 0 ? parts.join(" ") : "—";
                })(),
              },
            ]}
          />
          {descriptionText(detail) && (
            <p className="mt-5 max-w-prose text-left text-sm leading-relaxed break-words text-emerald-100/80">
              {descriptionText(detail)}
            </p>
          )}
          <ChangesTable row={detail} />
          <details className="mt-5 rounded-2xl border border-emerald-400/15 bg-black/25 px-4 py-3">
            <summary className="cursor-pointer text-sm font-semibold text-emerald-100/75">
              Dữ liệu gốc (JSON)
            </summary>
            <pre className="mt-3 max-h-72 overflow-auto text-left text-xs break-all whitespace-pre-wrap text-emerald-100/60">
              {JSON.stringify(detail, null, 2)}
            </pre>
          </details>
        </OpsModal>
      )}
    </section>
  );
}
