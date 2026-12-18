"use client";

/**
 * Chuông thông báo trên topbar admin.
 *
 * Endpoint backend:
 *   GET  /api/admin/notifications/?page_size=50
 *        -> envelope { data: [{ id: "order:12"|"low_stock:3"|
 *             "restock_shortfall:1", type, title, message, created_at,
 *             is_read, target: { menu, id } }], unread_count, ... }
 *   POST /api/admin/notifications/mark-read/      { ids: [...] }
 *   POST /api/admin/notifications/mark-all-read/
 * Parser phòng thủ: chấp nhận cả mảng trần, {items}, {results},
 * {data:[...]}, {notifications:[...]} và unread_count ở mọi cấp;
 * thiếu unread_count thì tự đếm theo is_read. Endpoint chưa sẵn sàng
 * (404/lỗi mạng) chỉ hiện trạng thái nhẹ trong dropdown, không vỡ trang.
 * Poll mỗi 60 giây + khi tab được focus lại + nút làm mới thủ công.
 */

import { useCallback, useEffect, useRef, useState } from "react";
import {
  Bell,
  Check,
  CheckCheck,
  ClipboardList,
  LoaderCircle,
  PiggyBank,
  RefreshCw,
  TriangleAlert,
} from "lucide-react";
import { apiFetch, formatDate, toNumber, unwrapEnvelope } from "@/lib/api";
import { pick, textOf, type Row } from "@/lib/adminOps";
import { errorText, is401 } from "./adminUi";
import type { AdminTabId } from "./OverviewTab";

const POLL_MS = 60_000;

type NotificationItem = {
  id: string;
  type: string;
  title: string;
  message: string;
  createdAt: string;
  isRead: boolean;
  link: string;
  targetMenu: string;
};

type TypeMeta = {
  label: string;
  icon: typeof Bell;
  iconCls: string;
  badgeCls: string;
  fallbackTab: AdminTabId;
};

function typeMeta(type: string): TypeMeta {
  const t = type.toLowerCase();
  if (/order|don|online/.test(t)) {
    return {
      label: "Đơn online mới",
      icon: ClipboardList,
      iconCls: "bg-orange-500/15 text-orange-300",
      badgeCls: "bg-orange-500/15 text-orange-300",
      fallbackTab: "orders",
    };
  }
  if (/low_stock|stock|inventory|ton_kho|sap_het|out_of_stock/.test(t)) {
    return {
      label: "Tồn kho thấp",
      icon: TriangleAlert,
      iconCls: "bg-red-400/15 text-red-300",
      badgeCls: "bg-red-400/15 text-red-300",
      fallbackTab: "inventory",
    };
  }
  if (/fund|shortfall|restock|capital|lot|quy|nhap_hang|thieu/.test(t)) {
    return {
      label: "Thiếu quỹ nhập hàng",
      icon: PiggyBank,
      iconCls: "bg-violet-400/15 text-violet-300",
      badgeCls: "bg-violet-400/15 text-violet-300",
      fallbackTab: "lots",
    };
  }
  return {
    label: "Thông báo",
    icon: Bell,
    iconCls: "bg-emerald-400/15 text-emerald-300",
    badgeCls: "bg-emerald-400/15 text-emerald-300",
    fallbackTab: "overview",
  };
}

function asRow(value: unknown): Row {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Row)
    : {};
}

function normalizeItem(raw: Row, index: number): NotificationItem {
  const readRaw = pick(raw, ["is_read", "read", "is_seen", "seen"]);
  const readAt = pick(raw, ["read_at", "seen_at"]);
  return {
    id: String(pick(raw, ["id", "pk", "uuid"]) ?? `idx-${index}`),
    type: String(pick(raw, ["type", "kind", "category", "event_type"]) ?? ""),
    title: textOf(pick(raw, ["title", "subject", "heading"])),
    message: (() => {
      const m = pick(raw, ["message", "body", "description", "content", "detail"]);
      return m === undefined ? "" : textOf(m);
    })(),
    createdAt: String(pick(raw, ["created_at", "created", "timestamp", "time"]) ?? ""),
    isRead:
      typeof readRaw === "boolean"
        ? readRaw
        : readRaw !== undefined
          ? !["false", "0", "no", ""].includes(String(readRaw).toLowerCase())
          : Boolean(readAt),
    link: String(pick(raw, ["link", "url", "target_url", "href", "action_url"]) ?? ""),
    targetMenu: (() => {
      const target = raw.target;
      if (target && typeof target === "object" && !Array.isArray(target)) {
        return String(pick(target as Row, ["menu", "tab", "section"]) ?? "");
      }
      return String(pick(raw, ["target_menu", "menu"]) ?? "");
    })(),
  };
}

/** Chấp nhận mọi hình dạng response đã biết, trả items + unread_count. */
function parseNotifications(payload: unknown): {
  items: NotificationItem[];
  unreadCount: number;
} {
  const root = asRow(payload);
  const data = unwrapEnvelope<unknown>(payload);
  const dataRow = asRow(data);

  let rawItems: unknown[] = [];
  if (Array.isArray(data)) rawItems = data;
  else if (Array.isArray(payload)) rawItems = payload;
  else {
    for (const source of [dataRow, root]) {
      for (const key of ["items", "results", "notifications", "data", "rows"]) {
        if (Array.isArray(source[key])) {
          rawItems = source[key] as unknown[];
          break;
        }
      }
      if (rawItems.length > 0) break;
    }
  }

  const items = rawItems
    .filter((r): r is Row => Boolean(r) && typeof r === "object" && !Array.isArray(r))
    .map(normalizeItem);

  const unreadRaw = pick(dataRow, ["unread_count", "unread", "unread_total"]) ??
    pick(root, ["unread_count", "unread", "unread_total"]);
  const unreadCount =
    unreadRaw !== undefined
      ? Math.max(0, toNumber(unreadRaw))
      : items.filter((i) => !i.isRead).length;
  return { items, unreadCount };
}

function relativeTime(iso: string): string {
  if (!iso) return "—";
  const then = new Date(iso).getTime();
  if (Number.isNaN(then)) return formatDate(iso);
  const diffMin = Math.floor((Date.now() - then) / 60_000);
  if (diffMin < 1) return "Vừa xong";
  if (diffMin < 60) return `${diffMin} phút trước`;
  const diffHour = Math.floor(diffMin / 60);
  if (diffHour < 24) return `${diffHour} giờ trước`;
  const diffDay = Math.floor(diffHour / 24);
  if (diffDay < 7) return `${diffDay} ngày trước`;
  return formatDate(iso); // DD/MM/YYYY HH:mm
}

const KNOWN_TABS: AdminTabId[] = [
  "overview", "orders", "inventory", "transfer", "purchase", "catalog",
  "customers", "bundles", "masterdata", "recipes", "batch", "batches",
  "lots", "adjustments", "sales", "audit",
];

/** Suy ra tab đích từ link backend trả về; null nếu không nhận diện được. */
function tabFromLink(link: string): AdminTabId | null {
  if (!link) return null;
  const tabParam = link.match(/[?&#]tab=([a-z_-]+)/i)?.[1]?.toLowerCase();
  if (tabParam && (KNOWN_TABS as string[]).includes(tabParam)) {
    return tabParam as AdminTabId;
  }
  const path = link.toLowerCase();
  const hints: [RegExp, AdminTabId][] = [
    [/order/, "orders"],
    [/inventory|stock/, "inventory"],
    [/transfer/, "transfer"],
    [/purchase|receipt/, "purchase"],
    [/customer|vip/, "customers"],
    [/bundle|combo|gift/, "bundles"],
    [/lot|restock|fund/, "lots"],
    [/adjustment/, "adjustments"],
    [/batch.*(manage|list)|batches/, "batches"],
    [/batch|settlement/, "batch"],
    [/audit|log/, "audit"],
    [/catalog|product/, "catalog"],
  ];
  for (const [re, tab] of hints) if (re.test(path)) return tab;
  return null;
}

export default function NotificationBell({
  onUnauthorized,
  onNavigate,
  refreshNonce = 0,
}: {
  onUnauthorized: () => void;
  onNavigate: (tab: AdminTabId) => void;
  refreshNonce?: number;
}) {
  const [open, setOpen] = useState(false);
  const [items, setItems] = useState<NotificationItem[]>([]);
  const [unread, setUnread] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [loadedOnce, setLoadedOnce] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);

  const fetchNotifications = useCallback(async () => {
    try {
      const payload = await apiFetch<unknown>(
        "/admin/notifications/?page_size=50",
      );
      return { parsed: parseNotifications(payload), error: null as string | null, unauthorized: false };
    } catch (err) {
      return {
        parsed: null,
        // Giữ số liệu cũ, chỉ báo lỗi nhẹ trong dropdown.
        error: errorText(err, "Chưa tải được thông báo."),
        unauthorized: is401(err),
      };
    }
  }, []);

  const applyNotifications = useCallback(
    (r: Awaited<ReturnType<typeof fetchNotifications>>) => {
      if (r.unauthorized) return onUnauthorized();
      if (r.parsed) {
        setItems(r.parsed.items);
        setUnread(r.parsed.unreadCount);
      }
      setError(r.error);
      setLoading(false);
      setLoadedOnce(true);
    },
    [onUnauthorized],
  );

  const load = useCallback(
    () => fetchNotifications().then(applyNotifications),
    [fetchNotifications, applyNotifications],
  );

  // Tải lần đầu + khi topbar "Làm mới" (refreshNonce đổi).
  useEffect(() => {
    let cancelled = false;
    fetchNotifications().then((r) => {
      if (!cancelled) applyNotifications(r);
    });
    return () => {
      cancelled = true;
    };
  }, [fetchNotifications, applyNotifications, refreshNonce]);

  // Polling 60s + tải lại khi quay lại tab trình duyệt.
  useEffect(() => {
    const timer = window.setInterval(() => void load(), POLL_MS);
    const onFocus = () => void load();
    const onVisible = () => {
      if (document.visibilityState === "visible") void load();
    };
    window.addEventListener("focus", onFocus);
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener("focus", onFocus);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [load]);

  // Đóng dropdown khi bấm ra ngoài / nhấn Escape.
  useEffect(() => {
    if (!open) return;
    const onPointerDown = (e: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    document.addEventListener("mousedown", onPointerDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onPointerDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  /** Đánh dấu đã đọc lạc quan ở UI; POST thất bại thì bỏ qua êm (trừ 401). */
  const markRead = useCallback(
    (item: NotificationItem) => {
      if (item.isRead) return;
      setItems((prev) =>
        prev.map((i) => (i.id === item.id ? { ...i, isRead: true } : i)),
      );
      setUnread((n) => Math.max(0, n - 1));
      if (item.id.startsWith("idx-")) return; // id tổng hợp, không gọi API
      void apiFetch("/admin/notifications/mark-read/", {
        method: "POST",
        body: JSON.stringify({ ids: [item.id] }),
      }).catch((err: unknown) => {
        if (is401(err)) onUnauthorized();
        /* endpoint mark-read chưa có cũng không sao */
      });
    },
    [onUnauthorized],
  );

  const markAllRead = useCallback(() => {
    setItems((prev) => prev.map((i) => ({ ...i, isRead: true })));
    setUnread(0);
    void apiFetch("/admin/notifications/mark-all-read/", {
      method: "POST",
      body: JSON.stringify({}),
    }).catch((err: unknown) => {
      if (is401(err)) onUnauthorized();
      /* thất bại thì lần poll sau sẽ đồng bộ lại badge */
    });
  }, [onUnauthorized]);

  const openItem = (item: NotificationItem) => {
    markRead(item);
    const menuMap: Record<string, AdminTabId> = {
      orders: "orders",
      inventory: "inventory",
      restock_lots: "lots",
      lots: "lots",
      customers: "customers",
      batches: "batches",
    };
    const tab = menuMap[item.targetMenu] ?? tabFromLink(item.link);
    setOpen(false);
    if (tab) return onNavigate(tab);
    if (/^https?:\/\//i.test(item.link)) {
      window.open(item.link, "_blank", "noopener,noreferrer");
      return;
    }
    onNavigate(typeMeta(item.type).fallbackTab);
  };

  return (
    <div ref={rootRef} className="relative shrink-0">
      <button
        type="button"
        aria-haspopup="true"
        aria-expanded={open}
        aria-label={
          unread > 0 ? `Thông báo, ${unread} chưa đọc` : "Thông báo"
        }
        title="Thông báo"
        onClick={() => {
          setOpen((v) => !v);
          if (!open) void load();
        }}
        className="relative flex size-11 items-center justify-center rounded-full border border-emerald-100/25 text-emerald-50 transition hover:bg-white/5"
      >
        <Bell className="size-5" aria-hidden />
        {unread > 0 && (
          <span className="absolute -top-1 -right-1 flex h-5 min-w-5 items-center justify-center rounded-full bg-orange-500 px-1 text-[11px] font-black text-emerald-950 tabular-nums ring-2 ring-[#06120b]">
            {unread > 99 ? "99+" : unread.toLocaleString("vi-VN")}
          </span>
        )}
      </button>

      {open && (
        <div
          role="menu"
          aria-label="Danh sách thông báo"
          className="fixed inset-x-4 top-[4.75rem] z-50 overflow-hidden rounded-3xl border border-emerald-400/20 bg-[#0b1f13] shadow-2xl shadow-black/60 sm:absolute sm:inset-x-auto sm:top-[calc(100%+0.5rem)] sm:right-0 sm:w-[min(92vw,26rem)]"
        >
          <div className="flex items-center gap-2 border-b border-emerald-400/15 px-4 py-3">
            <p className="min-w-0 flex-1 text-left text-sm font-black tracking-tight text-white uppercase italic">
              Thông báo
              {unread > 0 && (
                <span className="ml-2 rounded-full bg-orange-500 px-2 py-0.5 align-middle text-[11px] font-black text-emerald-950 normal-case not-italic tabular-nums">
                  {unread.toLocaleString("vi-VN")} chưa đọc
                </span>
              )}
            </p>
            <button
              type="button"
              onClick={() => { setLoading(true); void load(); }}
              title="Làm mới thông báo"
              aria-label="Làm mới thông báo"
              className="flex size-10 shrink-0 items-center justify-center rounded-full border border-emerald-100/20 text-emerald-50 transition hover:bg-white/5"
            >
              <RefreshCw
                className={`size-4 ${loading ? "animate-spin" : ""}`}
                aria-hidden
              />
            </button>
            {unread > 0 && (
              <button
                type="button"
                onClick={markAllRead}
                className="inline-flex h-10 shrink-0 items-center justify-center gap-1.5 rounded-full border border-emerald-100/20 px-3.5 text-sm font-semibold whitespace-nowrap text-emerald-50 transition hover:bg-white/5"
              >
                <CheckCheck className="size-4" aria-hidden />
                <span className="hidden sm:inline">Đọc tất cả</span>
              </button>
            )}
          </div>

          <div className="max-h-[min(70vh,32rem)] overflow-y-auto">
            {loading && !loadedOnce ? (
              <p className="flex items-center justify-center gap-2 px-4 py-10 text-sm text-emerald-100/60">
                <LoaderCircle className="size-5 animate-spin" aria-hidden />
                Đang tải thông báo…
              </p>
            ) : error && items.length === 0 ? (
              <div className="px-4 py-8 text-center">
                <p className="text-sm text-emerald-100/65">
                  Chưa tải được thông báo ({error})
                </p>
                <button
                  type="button"
                  onClick={() => { setLoading(true); void load(); }}
                  className="mt-3 inline-flex h-10 items-center justify-center gap-1.5 rounded-full border border-emerald-100/20 px-4 text-sm font-semibold text-emerald-50 transition hover:bg-white/5"
                >
                  <RefreshCw className="size-4" aria-hidden /> Thử lại
                </button>
              </div>
            ) : items.length === 0 ? (
              <p className="px-4 py-10 text-center text-sm text-emerald-100/60">
                Chưa có thông báo nào. Đơn online mới, tồn kho thấp và thiếu
                quỹ nhập hàng sẽ hiện ở đây.
              </p>
            ) : (
              <ul className="divide-y divide-white/5">
                {items.map((item) => {
                  const meta = typeMeta(item.type);
                  return (
                    <li
                      key={item.id}
                      className={item.isRead ? "" : "bg-orange-500/[0.06]"}
                    >
                      <div className="flex items-start gap-3 px-4 py-3">
                        <button
                          type="button"
                          onClick={() => openItem(item)}
                          className="flex min-w-0 flex-1 items-start gap-3 text-left"
                        >
                          <span
                            className={`flex size-10 shrink-0 items-center justify-center rounded-full ${meta.iconCls}`}
                          >
                            <meta.icon className="size-5" aria-hidden />
                          </span>
                          <span className="min-w-0 flex-1">
                            <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
                              <span
                                className={`inline-flex items-center justify-center rounded-full px-2 py-0.5 text-[11px] font-bold ${meta.badgeCls}`}
                              >
                                {meta.label}
                              </span>
                              {!item.isRead && (
                                <span
                                  aria-label="Chưa đọc"
                                  className="size-2 shrink-0 rounded-full bg-orange-400"
                                />
                              )}
                              <span className="ml-auto shrink-0 text-xs text-emerald-100/50 tabular-nums">
                                {relativeTime(item.createdAt)}
                              </span>
                            </span>
                            <span
                              className={`mt-1 block text-sm break-words ${
                                item.isRead
                                  ? "font-medium text-emerald-100/75"
                                  : "font-bold text-white"
                              }`}
                            >
                              {item.title === "—" ? meta.label : item.title}
                            </span>
                            {item.message && (
                              <span className="mt-0.5 block text-sm leading-relaxed break-words text-emerald-100/60">
                                {item.message}
                              </span>
                            )}
                            {item.createdAt && (
                              <span className="mt-1 block text-xs text-emerald-100/40 tabular-nums">
                                {formatDate(item.createdAt)}
                              </span>
                            )}
                          </span>
                        </button>
                        {!item.isRead && (
                          <button
                            type="button"
                            onClick={() => markRead(item)}
                            title="Đánh dấu đã đọc"
                            aria-label="Đánh dấu đã đọc"
                            className="flex size-10 shrink-0 items-center justify-center rounded-full border border-emerald-100/15 text-emerald-100/70 transition hover:bg-white/5 hover:text-white"
                          >
                            <Check className="size-4" aria-hidden />
                          </button>
                        )}
                      </div>
                    </li>
                  );
                })}
              </ul>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
