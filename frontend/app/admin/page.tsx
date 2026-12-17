"use client";

import { useCallback, useEffect, useMemo, useState, type FormEvent } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  ArrowRightLeft,
  BarChart3,
  Boxes,
  CircleAlert,
  ClipboardList,
  Database,
  Leaf,
  LoaderCircle,
  LogOut,
  Martini,
  Package,
  PackagePlus,
  Plus,
  RefreshCw,
  Search,
  Trash2,
} from "lucide-react";
import Loading from "@/components/common/Loading";
import CatalogTab from "@/components/admin/CatalogTab";
import MasterdataTab from "@/components/admin/MasterdataTab";
import RecipesTab from "@/components/admin/RecipesTab";
import ReportsExtra from "@/components/admin/ReportsExtra";
import TransferTab from "@/components/admin/TransferTab";
import {
  buildStaffDirectory,
  cashHolderName,
  deliveryStaffName,
  flagPatchBody,
  inventoryQty,
  orderFlags,
  orderStatusCode,
  pick,
  textOf,
  variantIdOf,
  warehouseNameOf,
  type Row,
  type StaffMember,
} from "@/lib/adminOps";
import {
  ApiError,
  apiFetch,
  asList,
  formatDate,
  formatVND,
  toNumber,
} from "@/lib/api";

type Tab =
  | "orders"
  | "inventory"
  | "transfer"
  | "purchase"
  | "catalog"
  | "masterdata"
  | "recipes"
  | "sales";

type OrderDraft = {
  status: string;
  note: string;
  cashHolder: string;
  deliveryStaff: string;
  shippingFee: string;
  customerPoints: string;
};

const STATUS_OPTIONS: { code: string; label: string }[] = [
  { code: "pending", label: "Chờ xác nhận" },
  { code: "confirmed", label: "Đã xác nhận" },
  { code: "processing", label: "Đang xử lý" },
  { code: "shipping", label: "Đang giao" },
  { code: "delivered", label: "Đã giao" },
  { code: "completed", label: "Hoàn thành" },
  { code: "cancelled", label: "Đã hủy" },
];

const inputCls =
  "h-11 w-full rounded-xl border border-emerald-100/20 bg-[#06120b] px-3.5 text-emerald-50 placeholder:text-emerald-100/35 focus:border-orange-400 focus:outline-none";
const labelCls = "block text-sm font-medium text-emerald-100/80";

function is401(err: unknown): boolean {
  return err instanceof ApiError && err.status === 401;
}

function draftFromOrder(o: Row): OrderDraft {
  const fee = pick(o, ["shipping_fee", "ship_fee", "delivery_fee"]);
  const points = pick(o, ["customer_points", "points", "loyalty_points"]);
  return {
    status: orderStatusCode(o),
    note: String(o.internal_note ?? ""),
    cashHolder: cashHolderName(o),
    deliveryStaff: deliveryStaffName(o),
    shippingFee: fee === undefined ? "" : String(fee),
    customerPoints: points === undefined ? "" : String(points),
  };
}

export default function AdminDashboardPage() {
  const router = useRouter();
  const [tab, setTab] = useState<Tab>("orders");
  const [me, setMe] = useState<Row | null>(null);
  const [booting, setBooting] = useState(true);
  const [banner, setBanner] = useState<string | null>(null);

  const [orders, setOrders] = useState<Row[]>([]);
  const [orderQuery, setOrderQuery] = useState("");
  const [drafts, setDrafts] = useState<Record<string, OrderDraft>>({});
  const [togglingId, setTogglingId] = useState<string | null>(null);
  const [staffRows, setStaffRows] = useState<Row[]>([]);
  const [warehouseRows, setWarehouseRows] = useState<Row[]>([]);
  const [purchases, setPurchases] = useState<Row[] | null>(null);
  const [savingId, setSavingId] = useState<string | null>(null);
  const [orderMsg, setOrderMsg] = useState<string | null>(null);

  const [inventory, setInventory] = useState<Row[]>([]);
  const [inventoryQuery, setInventoryQuery] = useState("");
  const [inventoryOwner, setInventoryOwner] = useState("");

  const [sales, setSales] = useState<unknown>(null);
  const [period, setPeriod] = useState<"day" | "month">("day");
  const [salesLoading, setSalesLoading] = useState(false);

  const [supplier, setSupplier] = useState("");
  const [warehouseId, setWarehouseId] = useState("");
  const [purchaseBatch, setPurchaseBatch] = useState("");
  const [purchaseDiscount, setPurchaseDiscount] = useState("");
  const [importer, setImporter] = useState("");
  const [purchaseRows, setPurchaseRows] = useState<
    { variantId: string; quantity: string; unitCost: string }[]
  >([{ variantId: "", quantity: "1", unitCost: "" }]);
  const [purchaseMsg, setPurchaseMsg] = useState<string | null>(null);
  const [purchaseError, setPurchaseError] = useState<string | null>(null);
  const [purchasing, setPurchasing] = useState(false);

  const toLogin = useCallback(() => router.replace(`${process.env.NEXT_PUBLIC_ADMIN_PATH || "/hole-quan-tri-7f3k"}/login`), [router]);

  const loadSales = useCallback(
    async (p: "day" | "month") => {
      setSalesLoading(true);
      try {
        setSales(await apiFetch(`/admin/reports/sales/?period=${p}`));
      } catch (err) {
        if (is401(err)) return toLogin();
        setBanner(err instanceof Error ? err.message : "Không tải được báo cáo doanh thu.");
      } finally {
        setSalesLoading(false);
      }
    },
    [toLogin],
  );

  // Pure fetch (no setState) + apply-in-callback, so the mount effect does
  // not set state synchronously.
  const fetchAll = useCallback(async () => {
    let meData: Row;
    try {
      const data = await apiFetch<Row>("/auth/me/");
      meData = data && typeof data === "object" ? data : {};
    } catch (err) {
      return {
        unauthorized: is401(err),
        fatal: is401(err)
          ? null
          : err instanceof Error
            ? err.message
            : "Không kiểm tra được phiên đăng nhập.",
        me: null as Row | null,
        orders: null as Row[] | null,
        inventory: null as Row[] | null,
        staffRows: [] as Row[],
        warehouseRows: [] as Row[],
        purchases: null as Row[] | null,
        problems: [] as string[],
      };
    }

    const [ordersRes, inventoryRes, staffRes, warehousesRes, purchasesRes] =
      await Promise.allSettled([
        apiFetch<unknown>("/admin/orders/"),
        apiFetch<unknown>("/admin/inventory/"),
        // Optional ops endpoints: 404 just means "not implemented yet".
        apiFetch<unknown>("/admin/staff/"),
        apiFetch<unknown>("/admin/warehouses/"),
        apiFetch<unknown>("/admin/purchases/"),
      ]);
    const problems: string[] = [];
    let ordersList: Row[] | null = null;
    let inventoryList: Row[] | null = null;
    let unauthorized = false;

    if (ordersRes.status === "fulfilled") ordersList = asList<Row>(ordersRes.value);
    else if (is401(ordersRes.reason)) unauthorized = true;
    else problems.push(`Đơn hàng: ${(ordersRes.reason as Error).message}`);

    if (inventoryRes.status === "fulfilled")
      inventoryList = asList<Row>(inventoryRes.value);
    else if (is401(inventoryRes.reason)) unauthorized = true;
    else problems.push(`Tồn kho: ${(inventoryRes.reason as Error).message}`);

    const optionalList = (res: PromiseSettledResult<unknown>): Row[] => {
      if (res.status === "fulfilled") return asList<Row>(res.value);
      if (is401(res.reason)) unauthorized = true;
      return [];
    };
    return {
      unauthorized,
      fatal: null as string | null,
      me: meData as Row | null,
      orders: ordersList,
      inventory: inventoryList,
      staffRows: optionalList(staffRes),
      warehouseRows: optionalList(warehousesRes),
      purchases:
        purchasesRes.status === "fulfilled"
          ? asList<Row>(purchasesRes.value)
          : (optionalList(purchasesRes), null),
      problems,
    };
  }, []);

  const applyAll = useCallback(
    (r: Awaited<ReturnType<typeof fetchAll>>) => {
      if (r.unauthorized) return toLogin();
      if (r.fatal) {
        setBanner(r.fatal);
        setBooting(false);
        return;
      }
      setMe(r.me);
      if (r.orders) {
        setOrders(r.orders);
        setDrafts(
          Object.fromEntries(r.orders.map((o) => [String(o.id), draftFromOrder(o)])),
        );
      }
      if (r.inventory) setInventory(r.inventory);
      setStaffRows(r.staffRows);
      setWarehouseRows(r.warehouseRows);
      setPurchases(r.purchases);
      setBanner(r.problems.length ? r.problems.join(" · ") : null);
      setBooting(false);
      void loadSales("day");
    },
    [loadSales, toLogin],
  );

  const loadAll = useCallback(
    () => fetchAll().then(applyAll),
    [fetchAll, applyAll],
  );

  useEffect(() => {
    let cancelled = false;
    fetchAll().then((r) => {
      if (!cancelled) applyAll(r);
    });
    return () => {
      cancelled = true;
    };
  }, [fetchAll, applyAll]);

  const logout = async () => {
    try {
      await apiFetch("/auth/logout/", { method: "POST" });
    } catch {
      /* session may already be gone */
    }
    toLogin();
  };

  const staffByName = (name: string) => staff.find((s) => s.name === name);

  const saveOrder = async (order: Row) => {
    const id = String(order.id);
    const draft = drafts[id] ?? draftFromOrder(order);
    setSavingId(id);
    setOrderMsg(null);
    const cashHolder = staffByName(draft.cashHolder);
    const delivery = staffByName(draft.deliveryStaff);
    try {
      const updated = await apiFetch<Row>(`/admin/orders/${order.id}/`, {
        method: "PATCH",
        body: JSON.stringify({
          ...(draft.status ? { order_status_code: draft.status } : {}),
          internal_note: draft.note,
          ...(draft.cashHolder
            ? {
                cash_holder_name: draft.cashHolder,
                ...(cashHolder?.id ? { cash_holder_id: cashHolder.id } : {}),
              }
            : {}),
          ...(draft.deliveryStaff
            ? {
                delivery_staff_name: draft.deliveryStaff,
                ...(delivery?.id ? { delivery_staff_id: delivery.id } : {}),
              }
            : {}),
          ...(draft.shippingFee.trim() !== ""
            ? { shipping_fee: Number(draft.shippingFee) }
            : {}),
          ...(draft.customerPoints.trim() !== ""
            ? { customer_points: Number(draft.customerPoints) }
            : {}),
        }),
      });
      setOrders((prev) =>
        prev.map((o) =>
          String(o.id) === id
            ? {
                ...o,
                ...(updated && typeof updated === "object" ? updated : {}),
                order_status_code: draft.status || orderStatusCode(o),
                internal_note: draft.note,
                cash_holder_name: draft.cashHolder || cashHolderName(o),
                delivery_staff_name: draft.deliveryStaff || deliveryStaffName(o),
                ...(draft.shippingFee.trim() !== ""
                  ? { shipping_fee: Number(draft.shippingFee) }
                  : {}),
                ...(draft.customerPoints.trim() !== ""
                  ? { customer_points: Number(draft.customerPoints) }
                  : {}),
              }
            : o,
        ),
      );
      setOrderMsg(`Đã cập nhật đơn ${textOf(order.order_no ?? order.id)}.`);
    } catch (err) {
      if (is401(err)) return toLogin();
      setOrderMsg(err instanceof Error ? err.message : "Cập nhật đơn thất bại.");
    } finally {
      setSavingId(null);
    }
  };

  const toggleFlag = async (
    order: Row,
    flag: "confirmed" | "delivered" | "fundTransferred",
    label: string,
  ) => {
    const id = String(order.id);
    const current = orderFlags(order)[flag];
    const body = flagPatchBody(order, flag, !current);
    setTogglingId(`${id}-${flag}`);
    setOrderMsg(null);
    try {
      const updated = await apiFetch<Row>(`/admin/orders/${order.id}/`, {
        method: "PATCH",
        body: JSON.stringify(body),
      });
      // Only reflect the toggle after the backend accepts it.
      setOrders((prev) =>
        prev.map((o) =>
          String(o.id) === id
            ? {
                ...o,
                ...(updated && typeof updated === "object" ? updated : {}),
                ...body,
              }
            : o,
        ),
      );
      setOrderMsg(
        `Đơn ${textOf(order.order_no ?? order.id)}: ${label} → ${!current ? "BẬT" : "TẮT"}.`,
      );
    } catch (err) {
      if (is401(err)) return toLogin();
      setOrderMsg(
        err instanceof Error
          ? `Không cập nhật được ${label}: ${err.message}`
          : `Không cập nhật được ${label}.`,
      );
    } finally {
      setTogglingId(null);
    }
  };

  const submitPurchase = async (e: FormEvent) => {
    e.preventDefault();
    setPurchaseMsg(null);
    setPurchaseError(null);
    const items = purchaseRows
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
      setPurchaseError(
        "Mỗi dòng nhập cần: biến thể hợp lệ, số lượng nguyên dương và giá vốn ≥ 0.",
      );
      return;
    }
    setPurchasing(true);
    try {
      const importerStaff = staffByName(importer);
      const warehouseStaff = staff.find(
        (s) => s.warehouseId !== null && String(s.warehouseId) === warehouseId,
      );
      await apiFetch("/admin/purchases/", {
        method: "POST",
        body: JSON.stringify({
          ...(supplier.trim() ? { supplier_name: supplier.trim() } : {}),
          ...(warehouseId.trim() ? { warehouse_id: Number(warehouseId) } : {}),
          ...(warehouseStaff ? { warehouse_name: warehouseStaff.name } : {}),
          ...(purchaseBatch.trim()
            ? { batch_code: purchaseBatch.trim(), purchase_batch: purchaseBatch.trim() }
            : {}),
          ...(purchaseDiscount.trim() !== ""
            ? { discount_amount: Number(purchaseDiscount) }
            : {}),
          ...(importer
            ? {
                imported_by_name: importer,
                ...(importerStaff?.id ? { imported_by_id: importerStaff.id } : {}),
              }
            : {}),
          items,
        }),
      });
      setPurchaseMsg("Đã ghi nhận phiếu nhập hàng. Tồn kho đã được làm mới.");
      setPurchaseRows([{ variantId: "", quantity: "1", unitCost: "" }]);
      setPurchaseBatch("");
      setPurchaseDiscount("");
      const inv = await apiFetch<unknown>("/admin/inventory/").catch(() => null);
      if (inv) setInventory(asList<Row>(inv));
    } catch (err) {
      if (is401(err)) return toLogin();
      setPurchaseError(err instanceof Error ? err.message : "Nhập hàng thất bại.");
    } finally {
      setPurchasing(false);
    }
  };

  const staff: StaffMember[] = buildStaffDirectory({
    staffRows,
    warehouseRows,
    inventory,
    orders,
  });

  /** Customer history keyed by phone: order count, spend, latest points. */
  const customerByPhone = useMemo(() => {
    const map = new Map<string, { orders: number; spend: number; points: number | null }>();
    for (const o of orders) {
      const phone = String(o.customer_phone ?? "").replace(/\D/g, "");
      if (!phone) continue;
      const entry = map.get(phone) ?? { orders: 0, spend: 0, points: null };
      entry.orders += 1;
      entry.spend += toNumber(pick(o, ["total_amount", "grand_total", "total", "amount"]) ?? 0);
      const pts = pick(o, ["customer_points", "points", "loyalty_points"]);
      if (pts !== undefined) entry.points = toNumber(pts);
      map.set(phone, entry);
    }
    return map;
  }, [orders]);

  const visibleOrders = useMemo(() => {
    const q = orderQuery.trim().toLowerCase();
    if (!q) return orders;
    return orders.filter((o) =>
      [o.order_no, o.customer_name, o.customer_phone, orderStatusCode(o)]
        .map((v) => String(v ?? "").toLowerCase())
        .join(" ")
        .includes(q),
    );
  }, [orders, orderQuery]);

  const visibleInventory = useMemo(() => {
    const q = inventoryQuery.trim().toLowerCase();
    return inventory.filter((r) => {
      if (inventoryOwner && warehouseNameOf(r) !== inventoryOwner) return false;
      if (!q) return true;
      return JSON.stringify(r).toLowerCase().includes(q);
    });
  }, [inventory, inventoryQuery, inventoryOwner]);

  const inventoryByPerson = staff.map((s) => {
    const rows = inventory.filter((r) => warehouseNameOf(r) === s.name);
    return {
      staff: s,
      rows: rows.length,
      qty: rows.reduce((sum, r) => sum + inventoryQty(r), 0),
    };
  });

  const variantChoices = useMemo(
    () =>
      inventory
        .map((r) => ({ id: variantIdOf(r), row: r }))
        .filter((c): c is { id: number; row: Row } => c.id !== null),
    [inventory],
  );

  const salesSummary = useMemo(() => {
    if (!sales || typeof sales !== "object" || Array.isArray(sales)) return [];
    return Object.entries(sales as Row).filter(
      ([, v]) => v === null || ["string", "number"].includes(typeof v),
    );
  }, [sales]);

  const salesRows = useMemo<Row[]>(() => {
    const list = asList<Row>(sales);
    if (list.length) return list;
    if (sales && typeof sales === "object") {
      const o = sales as Row;
      for (const k of ["breakdown", "by_period", "daily", "monthly"]) {
        if (Array.isArray(o[k])) return o[k] as Row[];
      }
    }
    return [];
  }, [sales]);

  if (booting) {
    return (
      <main className="min-h-screen bg-[#06120b]">
        <Loading label="Đang tải trang quản trị…" />
      </main>
    );
  }

  const tabs: { id: Tab; label: string; icon: typeof ClipboardList }[] = [
    { id: "orders", label: `Đơn hàng (${orders.length})`, icon: ClipboardList },
    { id: "inventory", label: `Tồn kho (${inventory.length})`, icon: Boxes },
    { id: "transfer", label: "Chia hàng", icon: ArrowRightLeft },
    { id: "purchase", label: "Nhập hàng", icon: PackagePlus },
    { id: "catalog", label: "Sản phẩm", icon: Package },
    { id: "masterdata", label: "Masterdata", icon: Database },
    { id: "recipes", label: "Công thức", icon: Martini },
    { id: "sales", label: "Báo cáo & Money Bag", icon: BarChart3 },
  ];

  return (
    <main className="min-h-screen bg-[#06120b] text-emerald-50">
      <header className="sticky top-0 z-40 border-b border-emerald-400/15 bg-[#06120b]/90 backdrop-blur">
        <div className="mx-auto flex h-16 max-w-7xl items-center justify-between gap-4 px-4 sm:px-6 lg:px-8">
          <Link href="/" className="flex items-center gap-2.5">
            <span className="flex size-10 items-center justify-center rounded-full bg-orange-500 text-emerald-950">
              <Leaf className="size-5" aria-hidden />
            </span>
            <span className="leading-tight">
              <span className="block font-serif text-lg font-bold text-orange-50">HoLe</span>
              <span className="block text-[10px] font-semibold tracking-[0.3em] text-orange-400 uppercase">
                Hold The Spirit, Own The Night · Quản trị
              </span>
            </span>
          </Link>
          <div className="flex items-center gap-3">
            {me && (
              <span className="hidden text-sm text-emerald-100/65 sm:inline">
                Xin chào,{" "}
                <strong className="text-emerald-50">
                  {textOf(me.username ?? me.email ?? me.name ?? "admin")}
                </strong>
              </span>
            )}
            <button
              type="button"
              onClick={() => void loadAll()}
              className="inline-flex h-10 items-center gap-2 rounded-full border border-emerald-100/25 px-4 text-sm font-semibold transition hover:bg-white/5"
            >
              <RefreshCw className="size-4" aria-hidden /> Làm mới
            </button>
            <button
              type="button"
              onClick={() => void logout()}
              className="inline-flex h-10 items-center gap-2 rounded-full bg-orange-500 px-4 text-sm font-semibold text-emerald-950 transition hover:bg-orange-400"
            >
              <LogOut className="size-4" aria-hidden /> Đăng xuất
            </button>
          </div>
        </div>
      </header>

      <div className="mx-auto max-w-7xl px-4 py-8 sm:px-6 lg:px-8">
        <h1 className="text-3xl font-black tracking-tight text-white uppercase italic">Bảng điều khiển</h1>
        <p className="mt-1.5 text-sm text-emerald-100/60">
          Hùng Lê · Quang Hùng · Tiến Phát — tồn kho theo từng người, chốt đơn, giao hàng,
          chuyển quỹ và Money Bag.
        </p>

        {banner && (
          <p
            role="alert"
            className="mt-5 flex gap-2 rounded-2xl border border-red-400/40 bg-red-400/10 px-4 py-3 text-sm text-red-200"
          >
            <CircleAlert className="mt-0.5 size-4 shrink-0" aria-hidden /> {banner}
          </p>
        )}

        <div className="mt-6 flex flex-wrap gap-2" role="tablist" aria-label="Khu vực quản trị">
          {tabs.map((t) => (
            <button
              key={t.id}
              type="button"
              role="tab"
              aria-selected={tab === t.id}
              onClick={() => setTab(t.id)}
              className={`inline-flex h-11 items-center gap-2 rounded-full px-5 text-sm font-semibold transition ${
                tab === t.id
                  ? "bg-orange-500 text-emerald-950"
                  : "border border-emerald-100/20 text-emerald-50 hover:bg-white/5"
              }`}
            >
              <t.icon className="size-4" aria-hidden /> {t.label}
            </button>
          ))}
        </div>

        {tab === "orders" && (
          <section className="mt-7">
            <label className="relative block max-w-md">
              <span className="sr-only">Tìm đơn hàng</span>
              <Search
                className="pointer-events-none absolute top-1/2 left-3.5 size-5 -translate-y-1/2 text-emerald-100/45"
                aria-hidden
              />
              <input
                value={orderQuery}
                onChange={(e) => setOrderQuery(e.target.value)}
                placeholder="Tìm theo mã đơn, tên, số điện thoại…"
                className={`${inputCls} h-12 rounded-full pl-11`}
              />
            </label>
            {orderMsg && (
              <p className="mt-4 rounded-xl border border-emerald-400/30 bg-emerald-400/10 px-4 py-3 text-sm text-emerald-100">
                {orderMsg}
              </p>
            )}
            {visibleOrders.length === 0 ? (
              <p className="mt-8 rounded-3xl border border-dashed border-emerald-100/20 py-14 text-center text-emerald-100/60">
                Chưa có đơn hàng nào.
              </p>
            ) : (
              <ul className="mt-6 space-y-4">
                {visibleOrders.map((o) => {
                  const id = String(o.id);
                  const draft = drafts[id] ?? draftFromOrder(o);
                  const flags = orderFlags(o);
                  const customer = customerByPhone.get(
                    String(o.customer_phone ?? "").replace(/\D/g, ""),
                  );
                  const statusKnown = STATUS_OPTIONS.some((s) => s.code === draft.status);
                  const items = Array.isArray(o.items) ? (o.items as Row[]) : [];
                  return (
                    <li
                      key={id}
                      className="rounded-3xl border border-emerald-400/15 bg-[#0b1f13] p-5"
                    >
                      <div className="flex flex-wrap items-start justify-between gap-3">
                        <div>
                          <p className="font-serif text-lg font-bold text-orange-50">
                            {textOf(o.order_no ?? `#${id}`)}
                          </p>
                          <p className="mt-0.5 text-sm text-emerald-100/65">
                            {textOf(o.customer_name)} · {textOf(o.customer_phone)} ·{" "}
                            {formatDate(o.created_at)}
                          </p>
                          {customer && (
                            <p className="mt-1 inline-flex flex-wrap gap-2 text-xs">
                              <span className="rounded-full bg-orange-500/15 px-2.5 py-1 font-bold text-orange-300">
                                Khách theo SĐT: {customer.orders} đơn · {formatVND(customer.spend)}
                              </span>
                              {customer.points !== null && (
                                <span className="rounded-full bg-emerald-400/15 px-2.5 py-1 font-bold text-emerald-300">
                                  Điểm tích lũy: {customer.points.toLocaleString("vi-VN")}
                                </span>
                              )}
                            </p>
                          )}
                          <p className="mt-1 text-sm text-emerald-100/55">
                            {textOf(o.shipping_address)}
                          </p>
                          {items.length > 0 && (
                            <p className="mt-2 text-sm text-emerald-100/75">
                              {items
                                .map(
                                  (i) =>
                                    `${textOf(i.product_name ?? i.name ?? i.sku ?? "Sản phẩm")} × ${textOf(i.quantity ?? 1)}`,
                                )
                                .join(" · ")}
                            </p>
                          )}
                          {Boolean(o.customer_note) && (
                            <p className="mt-1 text-sm text-emerald-100/55 italic">
                              Khách ghi: {textOf(o.customer_note)}
                            </p>
                          )}
                        </div>
                        <p className="text-lg font-bold text-orange-300">
                          {formatVND(pick(o, ["total_amount", "grand_total", "total", "amount"]) ?? 0)}
                        </p>
                      </div>

                      <div className="mt-4 flex flex-wrap gap-2" aria-label="Cờ trạng thái đơn">
                        {(
                          [
                            { key: "confirmed", label: "CHỐT ĐƠN", value: flags.confirmed },
                            { key: "delivered", label: "ĐÃ GIAO", value: flags.delivered },
                            {
                              key: "fundTransferred",
                              label: "ĐÃ CHUYỂN QUỸ",
                              value: flags.fundTransferred,
                            },
                          ] as const
                        ).map((f) => (
                          <button
                            key={f.key}
                            type="button"
                            role="switch"
                            aria-checked={f.value}
                            disabled={togglingId === `${id}-${f.key}`}
                            onClick={() => void toggleFlag(o, f.key, f.label)}
                            className={`inline-flex h-10 items-center gap-2 rounded-full border-2 px-4 text-xs font-black tracking-wider uppercase italic transition disabled:opacity-50 ${
                              f.value
                                ? "border-orange-500 bg-orange-500 text-black"
                                : "border-emerald-100/25 text-emerald-100/60 hover:border-orange-500/60 hover:text-orange-300"
                            }`}
                          >
                            {togglingId === `${id}-${f.key}` ? (
                              <LoaderCircle className="size-4 animate-spin" aria-hidden />
                            ) : (
                              <span
                                aria-hidden
                                className={`size-2.5 rounded-full ${f.value ? "bg-black" : "bg-emerald-100/40"}`}
                              />
                            )}
                            {f.label}
                          </button>
                        ))}
                      </div>

                      <div className="mt-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
                        <label className={labelCls}>
                          Người giữ tiền
                          <select
                            value={draft.cashHolder}
                            onChange={(e) =>
                              setDrafts((d) => ({
                                ...d,
                                [id]: { ...draft, cashHolder: e.target.value },
                              }))
                            }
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
                        <label className={labelCls}>
                          Nhân viên giao hàng
                          <select
                            value={draft.deliveryStaff}
                            onChange={(e) =>
                              setDrafts((d) => ({
                                ...d,
                                [id]: { ...draft, deliveryStaff: e.target.value },
                              }))
                            }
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
                        <label className={labelCls}>
                          Phí ship (VNĐ)
                          <input
                            value={draft.shippingFee}
                            onChange={(e) =>
                              setDrafts((d) => ({
                                ...d,
                                [id]: { ...draft, shippingFee: e.target.value },
                              }))
                            }
                            placeholder="0 = free ship 3km"
                            inputMode="numeric"
                            className={`${inputCls} mt-1.5`}
                          />
                        </label>
                        <label className={labelCls}>
                          Điểm khách (theo SĐT)
                          <input
                            value={draft.customerPoints}
                            onChange={(e) =>
                              setDrafts((d) => ({
                                ...d,
                                [id]: { ...draft, customerPoints: e.target.value },
                              }))
                            }
                            placeholder="Điểm tích lũy"
                            inputMode="numeric"
                            className={`${inputCls} mt-1.5`}
                          />
                        </label>
                      </div>

                      <div className="mt-4 grid gap-3 md:grid-cols-[220px_1fr_auto] md:items-end">
                        <label className={labelCls}>
                          Trạng thái
                          <select
                            value={draft.status}
                            onChange={(e) =>
                              setDrafts((d) => ({
                                ...d,
                                [id]: { ...draft, status: e.target.value },
                              }))
                            }
                            className={`${inputCls} mt-1.5`}
                          >
                            {!statusKnown && draft.status && (
                              <option value={draft.status}>{draft.status}</option>
                            )}
                            {STATUS_OPTIONS.map((s) => (
                              <option key={s.code} value={s.code}>
                                {s.label} ({s.code})
                              </option>
                            ))}
                          </select>
                        </label>
                        <label className={labelCls}>
                          Ghi chú nội bộ
                          <input
                            value={draft.note}
                            onChange={(e) =>
                              setDrafts((d) => ({
                                ...d,
                                [id]: { ...draft, note: e.target.value },
                              }))
                            }
                            placeholder="Ghi chú cho nhân viên…"
                            className={`${inputCls} mt-1.5`}
                          />
                        </label>
                        <button
                          type="button"
                          disabled={savingId === id}
                          onClick={() => void saveOrder(o)}
                          className="inline-flex h-11 items-center justify-center gap-2 rounded-full bg-orange-500 px-5 font-semibold whitespace-nowrap text-emerald-950 transition hover:bg-orange-400 disabled:opacity-50"
                        >
                          {savingId === id && (
                            <LoaderCircle className="size-4 animate-spin" aria-hidden />
                          )}
                          Lưu
                        </button>
                      </div>
                    </li>
                  );
                })}
              </ul>
            )}
          </section>
        )}

        {tab === "inventory" && (
          <section className="mt-7">
            <div className="mb-6 grid gap-4 sm:grid-cols-3">
              {inventoryByPerson.map(({ staff: s, rows, qty }) => (
                <button
                  key={s.name}
                  type="button"
                  aria-pressed={inventoryOwner === s.name}
                  onClick={() =>
                    setInventoryOwner((cur) => (cur === s.name ? "" : s.name))
                  }
                  className={`rounded-3xl border-2 p-5 text-left transition ${
                    inventoryOwner === s.name
                      ? "border-orange-500 bg-orange-500/10"
                      : "border-emerald-400/15 bg-[#0b1f13] hover:border-orange-500/50"
                  }`}
                >
                  <p className="text-lg font-black tracking-tight text-white uppercase italic">
                    Kho {s.name}
                  </p>
                  <p className="mt-1 text-sm text-emerald-100/65">
                    {rows} dòng tồn · {qty.toLocaleString("vi-VN")} sản phẩm
                    {s.warehouseId ? ` · kho #${s.warehouseId}` : ""}
                  </p>
                </button>
              ))}
            </div>
            {inventoryOwner && (
              <p className="mb-4 text-sm text-emerald-100/70">
                Đang xem kho của <strong className="text-orange-300">{inventoryOwner}</strong>.{" "}
                <button
                  type="button"
                  onClick={() => setInventoryOwner("")}
                  className="font-semibold text-orange-300 underline-offset-4 hover:underline"
                >
                  Xem tất cả
                </button>
              </p>
            )}
            <label className="relative block max-w-md">
              <span className="sr-only">Tìm tồn kho</span>
              <Search
                className="pointer-events-none absolute top-1/2 left-3.5 size-5 -translate-y-1/2 text-emerald-100/45"
                aria-hidden
              />
              <input
                value={inventoryQuery}
                onChange={(e) => setInventoryQuery(e.target.value)}
                placeholder="Tìm sản phẩm, SKU, kho…"
                className={`${inputCls} h-12 rounded-full pl-11`}
              />
            </label>
            <div className="mt-6 overflow-x-auto rounded-3xl border border-emerald-400/15 bg-[#0b1f13]">
              <table className="w-full min-w-[720px] text-left text-sm">
                <thead>
                  <tr className="border-b border-emerald-400/15 text-xs tracking-widest text-orange-400 uppercase">
                    <th className="px-5 py-4 font-semibold">Sản phẩm</th>
                    <th className="px-5 py-4 font-semibold">SKU / Biến thể</th>
                    <th className="px-5 py-4 font-semibold">Kho</th>
                    <th className="px-5 py-4 text-right font-semibold">Tồn</th>
                    <th className="px-5 py-4 text-right font-semibold">Giá vốn TB</th>
                  </tr>
                </thead>
                <tbody>
                  {visibleInventory.length === 0 ? (
                    <tr>
                      <td colSpan={5} className="px-5 py-12 text-center text-emerald-100/55">
                        Chưa có dữ liệu tồn kho.
                      </td>
                    </tr>
                  ) : (
                    visibleInventory.map((r, idx) => {
                      const qty = toNumber(
                        pick(r, [
                          "quantity_on_hand",
                          "on_hand",
                          "quantity",
                          "stock",
                          "available_quantity",
                        ]) ?? 0,
                      );
                      const cost = pick(r, ["average_cost", "avg_cost", "unit_cost", "cost_price"]);
                      return (
                        <tr key={String(r.id ?? idx)} className="border-b border-white/5 last:border-0">
                          <td className="px-5 py-4 font-medium text-emerald-50">
                            {textOf(
                              pick(r, ["product_name", "product", "name", "variant_name"]) ??
                                (r.variant as Row | undefined)?.product_name,
                            )}
                          </td>
                          <td className="px-5 py-4 text-emerald-100/70">
                            {textOf(
                              pick(r, ["sku", "variant_sku"]) ??
                                (r.variant as Row | undefined)?.sku ??
                                (variantIdOf(r) ? `#${variantIdOf(r)}` : undefined),
                            )}
                          </td>
                          <td className="px-5 py-4 text-emerald-100/70">
                            {warehouseNameOf(r) || textOf(pick(r, ["warehouse_id"]))}
                          </td>
                          <td
                            className={`px-5 py-4 text-right font-bold ${qty <= 0 ? "text-red-300" : qty <= 5 ? "text-orange-300" : "text-emerald-300"}`}
                          >
                            {qty.toLocaleString("vi-VN")}
                          </td>
                          <td className="px-5 py-4 text-right text-emerald-100/70">
                            {cost !== undefined ? formatVND(cost) : "—"}
                          </td>
                        </tr>
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>
          </section>
        )}

        {tab === "transfer" && (
          <TransferTab
            staff={staff}
            inventory={inventory}
            onUnauthorized={toLogin}
            onTransferred={() => void loadAll()}
          />
        )}

        {tab === "purchase" && (
          <section className="mt-7 max-w-3xl rounded-3xl border border-emerald-400/15 bg-[#0b1f13] p-6">
            <h2 className="text-2xl font-black tracking-tight text-white uppercase italic">Phiếu nhập hàng</h2>
            <form onSubmit={submitPurchase} noValidate className="mt-6 space-y-5">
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
                      Backend chưa trả warehouse_id theo nhân viên — phiếu nhập sẽ không gắn kho.
                    </span>
                  )}
                </label>
                <label className={labelCls}>
                  Đợt nhập / batch
                  <input
                    value={purchaseBatch}
                    onChange={(e) => setPurchaseBatch(e.target.value)}
                    placeholder="VD: Đợt 12/2026"
                    className={`${inputCls} mt-1.5`}
                  />
                </label>
                <label className={labelCls}>
                  Chiết khấu (VNĐ)
                  <input
                    value={purchaseDiscount}
                    onChange={(e) => setPurchaseDiscount(e.target.value)}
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
                {purchaseRows.map((row, idx) => (
                  <div key={idx} className="grid gap-3 sm:grid-cols-[1fr_120px_160px_auto] sm:items-end">
                    <label className={labelCls}>
                      Biến thể sản phẩm *
                      {variantChoices.length > 0 ? (
                        <select
                          value={row.variantId}
                          onChange={(e) =>
                            setPurchaseRows((rows) =>
                              rows.map((r, i) => (i === idx ? { ...r, variantId: e.target.value } : r)),
                            )
                          }
                          className={`${inputCls} mt-1.5`}
                        >
                          <option value="">— Chọn biến thể —</option>
                          {variantChoices.map((c) => (
                            <option key={c.id} value={c.id}>
                              #{c.id} ·{" "}
                              {textOf(pick(c.row, ["product_name", "product", "name"]))} ·{" "}
                              {textOf(pick(c.row, ["sku", "variant_sku"]) ?? "")}
                            </option>
                          ))}
                        </select>
                      ) : (
                        <input
                          value={row.variantId}
                          onChange={(e) =>
                            setPurchaseRows((rows) =>
                              rows.map((r, i) => (i === idx ? { ...r, variantId: e.target.value } : r)),
                            )
                          }
                          placeholder="product_variant_id"
                          inputMode="numeric"
                          className={`${inputCls} mt-1.5`}
                        />
                      )}
                    </label>
                    <label className={labelCls}>
                      Số lượng *
                      <input
                        value={row.quantity}
                        onChange={(e) =>
                          setPurchaseRows((rows) =>
                            rows.map((r, i) => (i === idx ? { ...r, quantity: e.target.value } : r)),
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
                          setPurchaseRows((rows) =>
                            rows.map((r, i) => (i === idx ? { ...r, unitCost: e.target.value } : r)),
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
                      disabled={purchaseRows.length === 1}
                      onClick={() =>
                        setPurchaseRows((rows) => rows.filter((_, i) => i !== idx))
                      }
                      className="flex h-11 items-center justify-center rounded-full border border-emerald-100/20 px-3 text-emerald-100/70 transition hover:bg-white/5 hover:text-red-300 disabled:opacity-30"
                    >
                      <Trash2 className="size-4" aria-hidden />
                    </button>
                  </div>
                ))}
                <button
                  type="button"
                  onClick={() =>
                    setPurchaseRows((rows) => [
                      ...rows,
                      { variantId: "", quantity: "1", unitCost: "" },
                    ])
                  }
                  className="inline-flex h-10 items-center gap-2 rounded-full border border-emerald-100/25 px-4 text-sm font-semibold transition hover:bg-white/5"
                >
                  <Plus className="size-4" aria-hidden /> Thêm dòng
                </button>
              </div>

              {purchaseError && (
                <p role="alert" className="flex gap-2 rounded-xl border border-red-400/40 bg-red-400/10 px-3.5 py-3 text-sm text-red-200">
                  <CircleAlert className="mt-0.5 size-4 shrink-0" aria-hidden /> {purchaseError}
                </p>
              )}
              {purchaseMsg && (
                <p className="rounded-xl border border-emerald-400/30 bg-emerald-400/10 px-3.5 py-3 text-sm text-emerald-100">
                  {purchaseMsg}
                </p>
              )}

              <button
                type="submit"
                disabled={purchasing}
                className="flex h-12 w-full items-center justify-center gap-2 rounded-full bg-orange-500 font-semibold text-emerald-950 transition hover:bg-orange-400 disabled:opacity-50"
              >
                {purchasing && <LoaderCircle className="size-5 animate-spin" aria-hidden />}
                {purchasing ? "Đang ghi phiếu…" : "Ghi nhận nhập hàng"}
              </button>
            </form>
          </section>
        )}

        {tab === "catalog" && <CatalogTab onUnauthorized={toLogin} />}

        {tab === "masterdata" && <MasterdataTab onUnauthorized={toLogin} />}

        {tab === "recipes" && <RecipesTab onUnauthorized={toLogin} />}

        {tab === "sales" && (
          <section className="mt-7">
            <div className="flex flex-wrap items-center gap-3">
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
                  {p === "day" ? "Theo ngày" : "Theo tháng"}
                </button>
              ))}
              {salesLoading && (
                <span className="inline-flex items-center gap-2 text-sm text-emerald-100/60">
                  <LoaderCircle className="size-4 animate-spin" aria-hidden /> Đang tải…
                </span>
              )}
            </div>
            <ReportsExtra
              staff={staff}
              orders={orders}
              inventory={inventory}
              purchases={purchases}
            />
            <h3 className="mt-12 text-2xl font-black tracking-tight text-white uppercase italic">
              Doanh thu theo kỳ (API)
            </h3>

            {salesSummary.length > 0 && (
              <div className="mt-6 grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
                {salesSummary.map(([key, value]) => (
                  <div
                    key={key}
                    className="rounded-3xl border border-emerald-400/15 bg-[#0b1f13] p-5"
                  >
                    <p className="text-xs font-semibold tracking-widest text-orange-400 uppercase">
                      {key.replaceAll("_", " ")}
                    </p>
                    <p className="mt-2 text-2xl font-bold text-orange-50">
                      {typeof value === "number" ||
                      (typeof value === "string" && /^-?\d+(\.\d+)?$/.test(value))
                        ? /revenue|total|amount|sales|value|profit|cost/i.test(key)
                          ? formatVND(value)
                          : toNumber(value).toLocaleString("vi-VN")
                        : textOf(value)}
                    </p>
                  </div>
                ))}
              </div>
            )}

            {salesRows.length > 0 ? (
              <div className="mt-6 overflow-x-auto rounded-3xl border border-emerald-400/15 bg-[#0b1f13]">
                <table className="w-full min-w-[640px] text-left text-sm">
                  <thead>
                    <tr className="border-b border-emerald-400/15 text-xs tracking-widest text-orange-400 uppercase">
                      {Object.keys(salesRows[0])
                        .slice(0, 8)
                        .map((k) => (
                          <th key={k} className="px-5 py-4 font-semibold">
                            {k.replaceAll("_", " ")}
                          </th>
                        ))}
                    </tr>
                  </thead>
                  <tbody>
                    {salesRows.map((r, idx) => (
                      <tr key={idx} className="border-b border-white/5 last:border-0">
                        {Object.keys(salesRows[0])
                          .slice(0, 8)
                          .map((k) => (
                            <td key={k} className="px-5 py-3.5 text-emerald-100/80">
                              {/revenue|total|amount|sales|value|profit|cost/i.test(k)
                                ? formatVND(r[k])
                                : textOf(r[k])}
                            </td>
                          ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : (
              !salesLoading &&
              salesSummary.length === 0 && (
                <p className="mt-8 rounded-3xl border border-dashed border-emerald-100/20 py-14 text-center text-emerald-100/60">
                  Chưa có dữ liệu doanh thu cho kỳ này.
                </p>
              )
            )}
          </section>
        )}
      </div>
    </main>
  );
}
