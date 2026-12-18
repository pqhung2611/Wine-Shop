"use client";

/**
 * Admin shell: fixed left sidebar (real shop logo) + topbar
 * (search / refresh / user / logout), responsive off-canvas on mobile.
 * Sections: Tổng quan (overview API + biểu đồ), Đơn hàng, Tồn kho, Chia hàng,
 * Nhập hàng, Sản phẩm, Combo & Gift Box, Masterdata, Công thức,
 * Tính tiền mỗi đợt, Báo cáo & Money Bag, Nhật ký thao tác.
 * Topbar có chuông thông báo (đơn online mới / tồn thấp / thiếu quỹ).
 * Big lists paginate/filter on the server.
 */

import { useCallback, useEffect, useMemo, useState, type FormEvent } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  ArrowRightLeft,
  BarChart3,
  Calculator,
  CalendarRange,
  Scale,
  Boxes,
  CircleAlert,
  ClipboardList,
  Database,
  Gift,
  LayoutDashboard,
  LoaderCircle,
  LogOut,
  Martini,
  Menu,
  Package,
  PackagePlus,
  Moon,
  RefreshCw,
  ScrollText,
  Sun,
  Search,
  Users,
  X,
} from "lucide-react";
import Loading from "@/components/common/Loading";
import AuditLogTab from "@/components/admin/AuditLogTab";
import BatchSettlementTab from "@/components/admin/BatchSettlementTab";
import BatchManagementTab from "@/components/admin/BatchManagementTab";
import BundlesTab from "@/components/admin/BundlesTab";
import CatalogTab from "@/components/admin/CatalogTab";
import CustomersTab from "@/components/admin/CustomersTab";
import InventorySection from "@/components/admin/InventorySection";
import MasterdataTab from "@/components/admin/MasterdataTab";
import NotificationBell from "@/components/admin/NotificationBell";
import AdminToaster from "@/components/admin/adminToast";
import { AdminEnterToSave } from "@/components/admin/adminShortcuts";
import OrdersSection from "@/components/admin/OrdersSection";
import OverviewTab, { type AdminTabId } from "@/components/admin/OverviewTab";
import { PurchasesSection, TransfersSection } from "@/components/admin/OpsSections";
import RecipesTab from "@/components/admin/RecipesTab";
import ReportsExtra from "@/components/admin/ReportsExtra";
import { ghostBtnCls, is401, panelCls } from "@/components/admin/adminUi";
import { tableWrapCls, tdCls, thCls } from "@/components/admin/listUi";
import {
  buildStaffDirectory,
  idOf,
  pick,
  textOf,
  type Row,
  type StaffMember,
} from "@/lib/adminOps";
import { apiFetch, formatVND, toNumber, unwrapEnvelope } from "@/lib/api";

type Tab = AdminTabId;

const NAV: { id: Tab; label: string; icon: typeof ClipboardList }[] = [
  { id: "overview", label: "Tổng quan", icon: LayoutDashboard },
  { id: "orders", label: "Đơn hàng", icon: ClipboardList },
  { id: "inventory", label: "Tồn kho", icon: Boxes },
  { id: "transfer", label: "Chia hàng", icon: ArrowRightLeft },
  { id: "purchase", label: "Nhập hàng", icon: PackagePlus },
  { id: "catalog", label: "Sản phẩm", icon: Package },
  { id: "customers", label: "Khách hàng", icon: Users },
  { id: "bundles", label: "Combo & Gift Box", icon: Gift },
  { id: "masterdata", label: "Masterdata", icon: Database },
  { id: "recipes", label: "Công thức", icon: Martini },
  { id: "batch", label: "Tính tiền mỗi đợt", icon: Calculator },
  { id: "batches", label: "Quản lý đợt", icon: CalendarRange },
  { id: "lots", label: "Lô nhập hàng", icon: PackagePlus },
  { id: "adjustments", label: "Phiếu điều chỉnh", icon: Scale },
  { id: "sales", label: "Báo cáo & Money Bag", icon: BarChart3 },
  { id: "audit", label: "Nhật ký thao tác", icon: ScrollText },
];

function asRow(value: unknown): Row {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Row)
    : {};
}

export default function AdminDashboardPage() {
  const router = useRouter();
  const [tab, setTab] = useState<Tab>("overview");
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [me, setMe] = useState<Row | null>(null);
  const [booting, setBooting] = useState(true);
  const [banner, setBanner] = useState<string | null>(null);
  const [overview, setOverview] = useState<Row | null>(null);
  const [overviewLoading, setOverviewLoading] = useState(true);
  const [overviewError, setOverviewError] = useState<string | null>(null);
  const [refreshNonce, setRefreshNonce] = useState(0);
  const [topSearch, setTopSearch] = useState("");
  const [theme, setTheme] = useState<"dark" | "light">("dark");

  useEffect(() => {
    const t = window.setTimeout(() => {
      try {
        if (window.localStorage.getItem("hole-admin-theme") === "light") {
          setTheme("light");
        }
      } catch {
        /* storage bị chặn: giữ tối */
      }
    }, 0);
    return () => window.clearTimeout(t);
  }, []);

  const toggleTheme = () => {
    setTheme((prev) => {
      const next = prev === "dark" ? "light" : "dark";
      try {
        window.localStorage.setItem("hole-admin-theme", next);
      } catch {
        /* bỏ qua */
      }
      return next;
    });
  };

  // Sidebar mobile: khóa cuộn nền + Escape để đóng.
  useEffect(() => {
    if (!sidebarOpen) return;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setSidebarOpen(false);
    };
    document.addEventListener("keydown", onKey);
    return () => {
      document.body.style.overflow = prevOverflow;
      document.removeEventListener("keydown", onKey);
    };
  }, [sidebarOpen]);
  const [orderQuerySeed, setOrderQuerySeed] = useState({ value: "", nonce: 0 });

  const [sales, setSales] = useState<Row | null>(null);
  const [period, setPeriod] = useState<"day" | "month">("day");
  const [salesLoading, setSalesLoading] = useState(false);
  const [salesError, setSalesError] = useState<string | null>(null);

  const toLogin = useCallback(
    () =>
      router.replace(
        `${process.env.NEXT_PUBLIC_ADMIN_PATH || "/hole-quan-tri-7f3k"}/login`,
      ),
    [router],
  );

  const loadOverview = useCallback(async () => {
    try {
      const data = unwrapEnvelope<Row>(
        await apiFetch<unknown>("/admin/overview/"),
      );
      return { data: asRow(data), error: null as string | null, unauthorized: false };
    } catch (err) {
      return {
        data: null as Row | null,
        error: err instanceof Error ? err.message : "Không tải được tổng quan.",
        unauthorized: is401(err),
      };
    }
  }, []);

  const applyOverview = useCallback(
    (r: Awaited<ReturnType<typeof loadOverview>>) => {
      if (r.unauthorized) return toLogin();
      if (r.data) setOverview(r.data);
      setOverviewError(r.error);
      setOverviewLoading(false);
    },
    [toLogin],
  );

  const fetchSales = useCallback(async (p: "day" | "month") => {
    try {
      const data = unwrapEnvelope<Row>(
        await apiFetch<unknown>(`/admin/reports/sales/?period=${p}`),
      );
      return { data: asRow(data), error: null as string | null, unauthorized: false };
    } catch (err) {
      return {
        data: null as Row | null,
        error:
          err instanceof Error ? err.message : "Không tải được báo cáo doanh thu.",
        unauthorized: is401(err),
      };
    }
  }, []);

  const applySales = useCallback(
    (r: Awaited<ReturnType<typeof fetchSales>>) => {
      if (r.unauthorized) return toLogin();
      if (r.data) setSales(r.data);
      setSalesError(r.error);
      setSalesLoading(false);
    },
    [toLogin],
  );

  const loadSales = useCallback(
    (p: "day" | "month") => {
      setSalesLoading(true);
      void fetchSales(p).then(applySales);
    },
    [fetchSales, applySales],
  );

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const meData = unwrapEnvelope<Row>(await apiFetch<unknown>("/auth/me/"));
        if (cancelled) return;
        setMe(asRow(meData));
      } catch (err) {
        if (cancelled) return;
        if (is401(err)) return toLogin();
        setBanner(
          err instanceof Error
            ? err.message
            : "Không kiểm tra được phiên đăng nhập.",
        );
        setBooting(false);
        setOverviewLoading(false);
        return;
      }
      const overviewResult = await loadOverview();
      if (cancelled) return;
      applyOverview(overviewResult);
      setBooting(false);
    })();
    return () => {
      cancelled = true;
    };
  }, [loadOverview, applyOverview, toLogin]);

  useEffect(() => {
    if (tab !== "sales") return;
    let cancelled = false;
    // period changes reload explicitly in the toggle handler.
    fetchSales(period).then((r) => {
      if (!cancelled) applySales(r);
    });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tab, refreshNonce]);

  const refreshAll = useCallback(() => {
    setOverviewLoading(true);
    void loadOverview().then(applyOverview);
    setRefreshNonce((n) => n + 1);
  }, [loadOverview, applyOverview]);

  const logout = async () => {
    try {
      await apiFetch("/auth/logout/", { method: "POST" });
    } catch {
      /* session may already be gone */
    }
    toLogin();
  };

  const navigate = (next: Tab) => {
    setTab(next);
    setSidebarOpen(false);
  };

  const submitTopSearch = (e: FormEvent) => {
    e.preventDefault();
    setOrderQuerySeed((seed) => ({ value: topSearch.trim(), nonce: seed.nonce + 1 }));
    navigate("orders");
  };

  const warehouses = useMemo<Row[]>(() => {
    const inventory = asRow(overview?.inventory);
    return Array.isArray(inventory.warehouses)
      ? (inventory.warehouses as Row[])
      : [];
  }, [overview]);

  const staff: StaffMember[] = useMemo(
    () =>
      buildStaffDirectory({
        warehouseRows: warehouses.map((w) => ({
          id: w.warehouse_id,
          warehouse_name: w.warehouse_name,
          staff: w.staff_name,
          owner_id: w.staff_id,
        })),
        inventory: warehouses.map((w) => ({
          warehouse_id: w.warehouse_id,
          warehouse_name: w.warehouse_name,
          staff_name: w.staff_name,
          staff_id: w.staff_id,
        })),
      }),
    [warehouses],
  );

  const currentStaffName = useMemo(() => {
    const sid = idOf(me?.staff_id);
    const byId = sid ? staff.find((s) => s.id === sid) : undefined;
    if (byId) return byId.name;
    const full = String(me?.full_name ?? "").trim();
    return staff.some((s) => s.name === full) ? full : "";
  }, [me, staff]);

  const counts = asRow(overview?.counts);
  const badges: Partial<Record<Tab, number>> = {
    orders: toNumber(counts.orders_new),
    inventory: toNumber(counts.low_stock_count),
  };

  const salesTotals = asRow(sales?.totals);
  const salesByProduct = Array.isArray(sales?.by_product)
    ? (sales.by_product as Row[])
    : [];
  const salesByStatus = Array.isArray(sales?.by_status)
    ? (sales.by_status as Row[])
    : [];

  if (booting) {
    return (
      <main className="min-h-screen bg-[#06120b]">
        <Loading label="Đang tải trang quản trị…" />
      </main>
    );
  }

  const sidebar = (
    <div className="flex h-full flex-col">
      <Link href="/" className="flex items-center gap-3 px-5 pt-5 pb-4">
        {/* eslint-disable-next-line @next/next/no-img-element -- real shop logo asset */}
        <img
          src="/images/shop/logo.png"
          alt="Logo HoLe The Spirits"
          className="size-12 shrink-0 rounded-2xl bg-black object-cover ring-1 ring-orange-500/40"
        />
        <span className="min-w-0 leading-tight">
          <span className="block truncate font-serif text-lg font-bold text-orange-50">
            HoLe The Spirits
          </span>
          <span className="block text-[10px] font-semibold tracking-[0.22em] text-orange-400 uppercase">
            Hold The Spirit, Own The Night
          </span>
          <span className="mt-0.5 block text-xs text-emerald-100/55">
            Quản trị Jagermeister
          </span>
        </span>
      </Link>

      <nav className="flex-1 space-y-1 overflow-y-auto px-3 pb-4" aria-label="Khu vực quản trị">
        {NAV.map((item) => {
          const active = tab === item.id;
          const badge = badges[item.id] ?? 0;
          return (
            <button
              key={item.id}
              type="button"
              aria-current={active ? "page" : undefined}
              onClick={() => navigate(item.id)}
              className={`flex h-11 w-full items-center gap-3 rounded-xl px-3.5 text-left text-sm font-semibold transition ${
                active
                  ? "bg-orange-500 text-emerald-950 shadow-lg shadow-orange-950/40"
                  : "text-emerald-50/80 hover:bg-white/5 hover:text-white"
              }`}
            >
              <item.icon className="size-5 shrink-0" aria-hidden />
              <span className="min-w-0 flex-1 truncate">{item.label}</span>
              {badge > 0 && (
                <span
                  className={`shrink-0 rounded-full px-2 py-0.5 text-[11px] font-black ${
                    active ? "bg-emerald-950 text-orange-300" : "bg-orange-500 text-black"
                  }`}
                  title={item.id === "orders" ? "Đơn mới chờ xử lý" : "Dòng tồn sắp hết"}
                >
                  {badge.toLocaleString("vi-VN")}
                </span>
              )}
            </button>
          );
        })}
      </nav>

      <div className="border-t border-emerald-400/10 px-5 py-4 text-xs leading-relaxed text-emerald-100/50">
        Hùng Lê · Quang Hùng · Tiến Phát
        <span className="block">Tồn kho theo từng người, đơn hàng, tính tiền mỗi đợt, Money Bag.</span>
      </div>
    </div>
  );

  return (
    <div
      className={`admin-shell min-h-screen overflow-x-clip bg-[#06120b] text-emerald-50 ${
        theme === "light" ? "admin-light" : ""
      }`}
    >
      <AdminToaster />
      <AdminEnterToSave />
      {/* Desktop sidebar */}
      <aside className="fixed inset-y-0 left-0 z-40 hidden w-64 border-r border-emerald-400/15 bg-[#04120a] lg:block">
        {sidebar}
      </aside>

      {/* Mobile sidebar */}
      {sidebarOpen && (
        <div className="fixed inset-0 z-50 lg:hidden">
          <button
            type="button"
            aria-label="Đóng menu quản trị"
            onClick={() => setSidebarOpen(false)}
            className="absolute inset-0 bg-black/70"
          />
          <aside className="absolute inset-y-0 left-0 w-72 max-w-[85vw] border-r border-emerald-400/15 bg-[#04120a] shadow-2xl">
            <button
              type="button"
              aria-label="Đóng menu"
              onClick={() => setSidebarOpen(false)}
              className="absolute top-4 right-4 flex size-10 items-center justify-center rounded-full border border-emerald-100/20 hover:bg-white/5"
            >
              <X className="size-5" aria-hidden />
            </button>
            {sidebar}
          </aside>
        </div>
      )}

      <div className="min-w-0 lg:pl-64">
        <header className="sticky top-0 z-30 border-b border-emerald-400/15 bg-[#06120b]/92 backdrop-blur">
          <div className="flex h-16 items-center gap-3 px-4 sm:px-6 lg:px-8">
            <button
              type="button"
              aria-label="Mở menu quản trị"
              onClick={() => setSidebarOpen(true)}
              className="flex size-11 shrink-0 items-center justify-center rounded-full border border-emerald-100/20 hover:bg-white/5 lg:hidden"
            >
              <Menu className="size-5" aria-hidden />
            </button>
            {/* eslint-disable-next-line @next/next/no-img-element -- real shop logo asset */}
            <img
              src="/images/shop/logo.png"
              alt=""
              className="size-10 shrink-0 rounded-xl bg-black object-cover ring-1 ring-orange-500/40 lg:hidden"
            />
            <div className="min-w-0">
              <p className="truncate text-base font-black tracking-tight text-white uppercase italic">
                {NAV.find((n) => n.id === tab)?.label ?? "Quản trị"}
              </p>
              <p className="hidden truncate text-xs text-emerald-100/55 sm:block">
                HoLe The Spirits · Jagermeister
              </p>
            </div>

            <form
              onSubmit={submitTopSearch}
              className="relative mx-auto hidden w-full max-w-md md:block"
              role="search"
            >
              <Search
                className="pointer-events-none absolute top-1/2 left-3.5 size-4 -translate-y-1/2 text-emerald-100/45"
                aria-hidden
              />
              <input
                value={topSearch}
                onChange={(e) => setTopSearch(e.target.value)}
                placeholder="Tìm đơn hàng, khách, SĐT… rồi Enter"
                aria-label="Tìm đơn hàng"
                className="h-11 w-full rounded-full border border-emerald-100/20 bg-[#0b1f13] pr-4 pl-10 text-sm text-emerald-50 placeholder:text-emerald-100/40 focus:border-orange-400 focus:outline-none"
              />
            </form>

            <div className="ml-auto flex shrink-0 items-center gap-2 sm:gap-3">
              {me && (
                <span className="hidden max-w-40 truncate text-sm text-emerald-100/65 xl:inline">
                  Xin chào,{" "}
                  <strong className="text-emerald-50">
                    {textOf(me.username ?? me.email ?? me.name ?? "admin")}
                  </strong>
                </span>
              )}
              <NotificationBell
                onUnauthorized={toLogin}
                onNavigate={navigate}
                refreshNonce={refreshNonce}
              />
              <button
                type="button"
                onClick={toggleTheme}
                aria-label={theme === "dark" ? "Chuyển giao diện sáng" : "Chuyển giao diện tối"}
                title={theme === "dark" ? "Giao diện sáng" : "Giao diện tối"}
                className="flex size-11 shrink-0 items-center justify-center rounded-full border border-emerald-100/25 text-emerald-50 transition hover:bg-white/5"
              >
                {theme === "dark" ? (
                  <Sun className="size-5" aria-hidden />
                ) : (
                  <Moon className="size-5" aria-hidden />
                )}
              </button>
              <button
                type="button"
                onClick={refreshAll}
                className={`${ghostBtnCls} px-3.5 sm:px-5`}
              >
                <RefreshCw
                  className={`size-4 ${overviewLoading ? "animate-spin" : ""}`}
                  aria-hidden
                />
                <span className="hidden sm:inline">Làm mới</span>
              </button>
              <button
                type="button"
                onClick={() => void logout()}
                className="inline-flex h-11 items-center justify-center gap-2 rounded-full bg-orange-500 px-3.5 text-sm font-semibold whitespace-nowrap text-emerald-950 transition hover:bg-orange-400 sm:px-5"
              >
                <LogOut className="size-4" aria-hidden />
                <span className="hidden sm:inline">Đăng xuất</span>
              </button>
            </div>
          </div>
          <form onSubmit={submitTopSearch} className="px-4 pb-3 md:hidden" role="search">
            <span className="relative block">
              <Search
                className="pointer-events-none absolute top-1/2 left-3.5 size-4 -translate-y-1/2 text-emerald-100/45"
                aria-hidden
              />
              <input
                value={topSearch}
                onChange={(e) => setTopSearch(e.target.value)}
                placeholder="Tìm đơn hàng, khách, SĐT… rồi Enter"
                aria-label="Tìm đơn hàng"
                className="h-11 w-full rounded-full border border-emerald-100/20 bg-[#0b1f13] pr-4 pl-10 text-sm text-emerald-50 placeholder:text-emerald-100/40 focus:border-orange-400 focus:outline-none"
              />
            </span>
          </form>
        </header>

        <main className="mx-auto w-full min-w-0 max-w-[1400px] px-4 py-6 sm:px-6 lg:px-8 lg:py-8">
          {banner && (
            <p
              role="alert"
              className="mb-5 flex gap-2 rounded-2xl border border-red-400/40 bg-red-400/10 px-4 py-3 text-sm text-red-200"
            >
              <CircleAlert className="mt-0.5 size-4 shrink-0" aria-hidden /> {banner}
            </p>
          )}

          {tab === "overview" && (
            <OverviewTab
              data={overview}
              loading={overviewLoading}
              error={overviewError}
              onRetry={refreshAll}
              onNavigate={navigate}
              onUnauthorized={toLogin}
              refreshNonce={refreshNonce}
            />
          )}

          {tab === "orders" && (
            <OrdersSection
              staff={staff}
              currentStaffName={currentStaffName}
              onUnauthorized={toLogin}
              refreshNonce={refreshNonce}
              querySeed={orderQuerySeed}
            />
          )}

          {tab === "inventory" && (
            <InventorySection
              staff={staff}
              warehouses={warehouses}
              onUnauthorized={toLogin}
              refreshNonce={refreshNonce}
            />
          )}

          {tab === "transfer" && (
            <TransfersSection
              staff={staff}
              currentStaffName={currentStaffName}
              onUnauthorized={toLogin}
              refreshNonce={refreshNonce}
              onTransferred={refreshAll}
            />
          )}

          {tab === "purchase" && (
            <PurchasesSection
              staff={staff}
              currentStaffName={currentStaffName}
              onUnauthorized={toLogin}
              refreshNonce={refreshNonce}
              onPurchased={refreshAll}
            />
          )}

          {tab === "catalog" && <CatalogTab onUnauthorized={toLogin} />}

          {tab === "customers" && (
            <CustomersTab onUnauthorized={toLogin} refreshNonce={refreshNonce} />
          )}

          {tab === "bundles" && (
            <BundlesTab onUnauthorized={toLogin} refreshNonce={refreshNonce} />
          )}

          {tab === "masterdata" && (
            <MasterdataTab staff={staff} onUnauthorized={toLogin} />
          )}

          {tab === "recipes" && <RecipesTab onUnauthorized={toLogin} />}

          {tab === "batch" && (
            <BatchSettlementTab
              staff={staff}
              onUnauthorized={toLogin}
              refreshNonce={refreshNonce}
            />
          )}

          {(tab === "batches" || tab === "lots" || tab === "adjustments") && (
            <BatchManagementTab
              mode={tab}
              staff={staff}
              onUnauthorized={toLogin}
              refreshNonce={refreshNonce}
            />
          )}

          {tab === "sales" && (
            <section>
              <h2 className="text-2xl font-black tracking-tight text-white uppercase italic">
                Báo cáo &amp; Money Bag
              </h2>
              <p className="mt-1 text-sm text-emerald-100/60">
                Doanh thu theo kỳ, tiền theo từng người, giá trị tồn và Money Bag — tính
                trên máy chủ.
              </p>

              <div className="mt-6">
                <ReportsExtra onUnauthorized={toLogin} refreshNonce={refreshNonce} />
              </div>

              <div className={`${panelCls} mt-10`}>
                <div className="flex flex-wrap items-center gap-3">
                  <h3 className="flex-1 text-xl font-black tracking-tight text-white uppercase italic">
                    Doanh thu theo kỳ
                  </h3>
                  {(["day", "month"] as const).map((p) => (
                    <button
                      key={p}
                      type="button"
                      aria-pressed={period === p}
                      onClick={() => {
                        setPeriod(p);
                        void loadSales(p);
                      }}
                      className={`h-11 rounded-full px-5 text-sm font-semibold transition ${
                        period === p
                          ? "bg-orange-500 text-emerald-950"
                          : "border border-emerald-100/20 hover:bg-white/5"
                      }`}
                    >
                      {p === "day" ? "Hôm nay" : "Tháng này"}
                    </button>
                  ))}
                  {salesLoading && (
                    <span className="inline-flex items-center gap-2 text-sm text-emerald-100/60">
                      <LoaderCircle className="size-4 animate-spin" aria-hidden /> Đang tải…
                    </span>
                  )}
                </div>

                {salesError && (
                  <p
                    role="alert"
                    className="mt-4 flex gap-2 rounded-xl border border-red-400/40 bg-red-400/10 px-4 py-3 text-sm text-red-200"
                  >
                    <CircleAlert className="mt-0.5 size-4 shrink-0" aria-hidden /> {salesError}
                  </p>
                )}

                <div className="mt-6 grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
                  {[
                    {
                      label: "Số đơn",
                      value: toNumber(salesTotals.orders_count).toLocaleString("vi-VN"),
                    },
                    {
                      label: "Tiền hàng",
                      value: formatVND(salesTotals.product_total ?? 0),
                    },
                    {
                      label: "Phí ship",
                      value: formatVND(salesTotals.shipping_fee ?? 0),
                    },
                    {
                      label: "Tổng doanh thu",
                      value: formatVND(salesTotals.order_total ?? 0),
                    },
                  ].map((c) => (
                    <div
                      key={c.label}
                      className="rounded-3xl border border-emerald-400/15 bg-black/25 p-5"
                    >
                      <p className="text-xs font-semibold tracking-widest text-orange-400 uppercase">
                        {c.label}
                      </p>
                      <p className="mt-2 truncate text-2xl font-black text-white" title={c.value}>
                        {c.value}
                      </p>
                    </div>
                  ))}
                </div>

                {salesByStatus.length > 0 && (
                  <ul className="mt-5 flex flex-wrap gap-2 text-sm">
                    {salesByStatus.map((r) => (
                      <li
                        key={textOf(r.status_code)}
                        className="rounded-full bg-white/[0.04] px-3.5 py-2 text-emerald-100/75"
                      >
                        <strong className="text-orange-300">{textOf(r.status_code)}</strong>:{" "}
                        {toNumber(r.orders_count).toLocaleString("vi-VN")} đơn ·{" "}
                        {formatVND(r.order_total ?? 0)}
                      </li>
                    ))}
                  </ul>
                )}

                {salesByProduct.length > 0 ? (
                  <div className={`${tableWrapCls} mt-6`}>
                    <table className="w-full min-w-[640px] text-left text-sm">
                      <thead>
                        <tr className="border-b border-emerald-400/15 text-xs tracking-widest text-orange-400 uppercase">
                          <th className={thCls}>Sản phẩm</th>
                          <th className={`${thCls} text-right tabular-nums`}>Số lượng bán</th>
                          <th className={`${thCls} text-right tabular-nums`}>Số đơn</th>
                          <th className={`${thCls} text-right tabular-nums`}>Doanh thu</th>
                        </tr>
                      </thead>
                      <tbody>
                        {salesByProduct.map((r, i) => (
                          <tr
                            key={`${textOf(r.product_variant_id)}-${i}`}
                            className="border-b border-white/5 last:border-0"
                          >
                            <td className={`${tdCls} text-emerald-50`}>
                              {textOf(pick(r, ["product_name", "sku"]))}
                            </td>
                            <td className={`${tdCls} text-right tabular-nums font-bold text-orange-200`}>
                              {toNumber(r.quantity_sold).toLocaleString("vi-VN")}
                            </td>
                            <td className={`${tdCls} text-right tabular-nums text-emerald-100/75`}>
                              {toNumber(r.orders_count).toLocaleString("vi-VN")}
                            </td>
                            <td className={`${tdCls} text-right tabular-nums whitespace-nowrap text-emerald-100/85`}>
                              {formatVND(r.revenue ?? 0)}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                ) : (
                  !salesLoading && (
                    <p className="mt-6 rounded-3xl border border-dashed border-emerald-100/20 py-12 text-center text-emerald-100/60">
                      Chưa có doanh thu trong kỳ này.
                    </p>
                  )
                )}
              </div>
            </section>
          )}

          {tab === "audit" && (
            <AuditLogTab
              staff={staff}
              onUnauthorized={toLogin}
              refreshNonce={refreshNonce}
            />
          )}
        </main>
      </div>
    </div>
  );
}
