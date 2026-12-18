import { toNumber } from "./api";

export type Row = Record<string, unknown>;

export const FALLBACK_STAFF = ["Hùng Lê", "Quang Hùng", "Tiến Phát"] as const;

export type StaffMember = {
  /** Backend staff/user id when known, else null (name-only fallback). */
  id: number | null;
  /** Warehouse id for this person when known (stock is per person). */
  warehouseId: number | null;
  name: string;
};

export function pick(row: Row, keys: string[]): unknown {
  for (const k of keys) {
    const v = row[k];
    if (v !== undefined && v !== null && v !== "") return v;
  }
  return undefined;
}

export function textOf(value: unknown): string {
  if (value === undefined || value === null || value === "") return "—";
  if (typeof value === "object") {
    const o = value as Row;
    return textOf(o.name ?? o.full_name ?? o.username ?? o.code ?? o.label ?? o.id);
  }
  return String(value);
}

export function idOf(value: unknown): number | null {
  if (value === undefined || value === null || value === "") return null;
  if (typeof value === "object") return idOf((value as Row).id);
  const n = toNumber(value);
  return n > 0 ? n : null;
}

export function nameOfPerson(value: unknown): string {
  if (!value) return "";
  if (typeof value === "object") {
    const o = value as Row;
    return String(o.name ?? o.full_name ?? o.username ?? "");
  }
  // A bare numeric value is an id, not a name.
  return /^\d+$/.test(String(value)) ? "" : String(value);
}

const normalizeName = (s: string) =>
  s
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/đ/g, "d")
    .trim();

/**
 * Staff directory merged from whatever the API exposes (staff/users/
 * warehouses lists, warehouse fields on inventory rows, staff fields on
 * orders), always including the 3 known staff as name-only fallbacks.
 */
export function buildStaffDirectory(sources: {
  staffRows?: Row[];
  warehouseRows?: Row[];
  inventory?: Row[];
  orders?: Row[];
}): StaffMember[] {
  const byKey = new Map<string, StaffMember>();
  const upsert = (name: string, id: number | null, warehouseId: number | null) => {
    const clean = name.trim();
    if (!clean) return;
    const key = normalizeName(clean);
    const existing = byKey.get(key);
    if (existing) {
      existing.id = existing.id ?? id;
      existing.warehouseId = existing.warehouseId ?? warehouseId;
    } else {
      byKey.set(key, { id, warehouseId, name: clean });
    }
  };

  for (const name of FALLBACK_STAFF) upsert(name, null, null);

  for (const r of sources.staffRows ?? []) {
    upsert(
      String(pick(r, ["full_name", "name", "username", "display_name"]) ?? ""),
      idOf(r.id),
      idOf(pick(r, ["warehouse_id", "warehouse"])),
    );
  }
  for (const r of sources.warehouseRows ?? []) {
    const ownerName = nameOfPerson(pick(r, ["manager_staff_name", "manager_staff", "owner", "staff", "manager", "user"]));
    const warehouseName = String(pick(r, ["name", "warehouse_name"]) ?? "");
    // Warehouse-per-person: the warehouse is named after / owned by staff.
    upsert(ownerName || warehouseName.replace(/^Kho\s+/i, ""), idOf(pick(r, ["manager_staff_id", "owner_id", "staff_id", "user_id"])), idOf(r.id));
  }
  for (const r of sources.inventory ?? []) {
    const warehouseName = nameOfPerson(pick(r, ["warehouse_name", "warehouse", "owner_name", "staff_name"]));
    if (warehouseName) {
      upsert(warehouseName, idOf(pick(r, ["staff_id", "owner_id"])), idOf(pick(r, ["warehouse_id", "warehouse"])));
    }
  }
  for (const r of sources.orders ?? []) {
    for (const keys of [
      ["cash_holder_name", "cash_holder"],
      ["delivery_staff_name", "delivery_staff", "shipper_name", "shipper", "assigned_to_name", "assigned_to"],
    ]) {
      const name = nameOfPerson(pick(r, keys));
      if (name) upsert(name, null, null);
    }
  }

  // Known staff first, in menu order; extras after.
  const rank = (name: string) => {
    const i = FALLBACK_STAFF.findIndex((s) => normalizeName(s) === normalizeName(name));
    return i === -1 ? FALLBACK_STAFF.length : i;
  };
  const seenWarehouse = new Set<number>();
  return Array.from(byKey.values())
    .sort((a, b) => rank(a.name) - rank(b.name))
    .filter((m) => {
      if (m.warehouseId === null) return true;
      if (seenWarehouse.has(m.warehouseId)) return false;
      seenWarehouse.add(m.warehouseId);
      return true;
    });
}

export type OrderFlags = {
  confirmed: boolean;
  delivered: boolean;
  fundTransferred: boolean;
  /** Which representation the API used, so PATCH can mirror it. */
  source: "boolean" | "status" | "none";
};

const FLAG_KEYS = {
  confirmed: ["is_confirmed", "confirmed", "is_chot_don", "chot_don"],
  delivered: ["is_delivered", "delivered", "is_da_giao", "da_giao"],
  fundTransferred: [
    "is_cash_remitted",
    "is_fund_transferred",
    "fund_transferred",
    "is_da_chuyen_quy",
    "da_chuyen_quy",
    "is_settled",
  ],
} as const;

export function orderStatusCode(row: Row): string {
  const v = pick(row, ["order_status_code", "status_code", "order_status", "status"]);
  if (v && typeof v === "object") {
    const o = v as Row;
    return String(o.code ?? o.name ?? "").toUpperCase();
  }
  return v ? String(v).toUpperCase() : "";
}

export function orderFlags(row: Row): OrderFlags {
  const bool = (keys: readonly string[]): boolean | null => {
    for (const k of keys) {
      if (typeof row[k] === "boolean") return row[k] as boolean;
    }
    return null;
  };
  const confirmed = bool(FLAG_KEYS.confirmed);
  const delivered = bool(FLAG_KEYS.delivered);
  const fund = bool(FLAG_KEYS.fundTransferred);
  const status = orderStatusCode(row);
  const statusDelivered = ["DELIVERED", "COMPLETED"].includes(status);
  const statusConfirmed =
    statusDelivered ||
    ["CONFIRMED", "PREPARING", "SHIPPING"].includes(status);
  const hasBool = confirmed !== null || delivered !== null || fund !== null;
  return {
    confirmed: confirmed ?? statusConfirmed,
    delivered: delivered ?? statusDelivered,
    fundTransferred: fund ?? false,
    source: hasBool ? "boolean" : status ? "status" : "none",
  };
}

/** PATCH body for toggling one flag, using the backend contract:
 * is_confirmed / is_delivered / is_cash_remitted booleans (status follows
 * server-side), plus status_code kept in sync for the first two. */
export function flagPatchBody(
  row: Row,
  flag: "confirmed" | "delivered" | "fundTransferred",
  value: boolean,
): Row {
  const body: Row = {};
  if (flag === "fundTransferred") {
    body.is_cash_remitted = value;
    return body;
  }
  body[flag === "confirmed" ? "is_confirmed" : "is_delivered"] = value;
  if (orderStatusCode(row)) {
    body.status_code = !value
      ? flag === "delivered"
        ? "SHIPPING"
        : "NEW"
      : flag === "delivered"
        ? "DELIVERED"
        : "CONFIRMED";
  }
  return body;
}

export function orderTotal(row: Row): number {
  return toNumber(pick(row, ["order_total", "total_amount", "grand_total", "total", "amount"]) ?? 0);
}

export function cashHolderName(row: Row): string {
  return nameOfPerson(pick(row, ["cash_holder_name", "cash_holder", "money_holder_name", "money_holder"]));
}

export function deliveryStaffName(row: Row): string {
  return nameOfPerson(
    pick(row, [
      "delivery_staff_name",
      "delivery_staff",
      "shipper_name",
      "shipper",
      "assigned_to_name",
      "assigned_to",
      "delivered_by_name",
      "delivered_by",
    ]),
  );
}

export function warehouseNameOf(row: Row): string {
  return nameOfPerson(pick(row, ["warehouse_name", "warehouse", "owner_name", "staff_name"]));
}

export function inventoryQty(row: Row): number {
  return toNumber(
    pick(row, ["quantity_on_hand", "on_hand", "quantity", "stock", "available_quantity"]) ?? 0,
  );
}

export function inventorySalePrice(row: Row): number | null {
  const v = pick(row, ["sale_price", "selling_price", "price", "unit_price"]);
  if (v !== undefined) return toNumber(v);
  const variant = row.variant;
  if (variant && typeof variant === "object") {
    const vv = pick(variant as Row, ["sale_price", "selling_price", "price"]);
    if (vv !== undefined) return toNumber(vv);
  }
  const product = row.product;
  if (product && typeof product === "object") {
    const pv = pick(product as Row, ["sale_price", "price"]);
    if (pv !== undefined) return toNumber(pv);
  }
  return null;
}

export function inventoryCost(row: Row): number | null {
  const v = pick(row, ["average_cost", "avg_cost", "unit_cost", "cost_price", "cost"]);
  return v === undefined ? null : toNumber(v);
}

export type PersonMoney = {
  name: string;
  cashHeld: number;
  fundTransferred: number;
  purchases: number | null;
  profit: number | null;
  ordersHeld: number;
  ordersDelivered: number;
};

/** Per-person money derived from orders (+ purchases when the API lists them). */
export function perPersonMoney(
  staff: StaffMember[],
  orders: Row[],
  purchases: Row[] | null,
): PersonMoney[] {
  const names = new Set<string>(staff.map((s) => s.name));
  for (const o of orders) {
    const h = cashHolderName(o);
    const d = deliveryStaffName(o);
    if (h) names.add(h);
    if (d) names.add(d);
  }
  return Array.from(names).map((name) => {
    const key = normalizeName(name);
    let cashHeld = 0;
    let fundTransferred = 0;
    let ordersHeld = 0;
    let ordersDelivered = 0;
    let profit: number | null = null;
    for (const o of orders) {
      const flags = orderFlags(o);
      const total = orderTotal(o);
      if (normalizeName(cashHolderName(o)) === key) {
        ordersHeld += 1;
        if (flags.fundTransferred) fundTransferred += total;
        else if (flags.confirmed || flags.delivered) cashHeld += total;
        const p = pick(o, ["profit", "gross_profit", "order_profit"]);
        if (p !== undefined) profit = (profit ?? 0) + toNumber(p);
      }
      if (normalizeName(deliveryStaffName(o)) === key && flags.delivered) {
        ordersDelivered += 1;
      }
    }
    let purchaseTotal: number | null = null;
    if (purchases) {
      purchaseTotal = 0;
      for (const p of purchases) {
        const importer = nameOfPerson(
          pick(p, ["imported_by_name", "imported_by", "importer_name", "importer", "created_by_name", "created_by"]),
        );
        if (normalizeName(importer) !== key) continue;
        const total = pick(p, ["total_amount", "grand_total", "total", "amount"]);
        if (total !== undefined) {
          purchaseTotal += toNumber(total);
        } else if (Array.isArray(p.items)) {
          for (const i of p.items as Row[]) {
            purchaseTotal += toNumber(i.quantity ?? 0) * toNumber(i.unit_cost ?? 0);
          }
        }
        const discount = pick(p, ["discount_amount", "discount"]);
        if (discount !== undefined && total !== undefined) {
          // total may already be net; only subtract when a gross field exists.
          if (pick(p, ["subtotal", "gross_total"]) !== undefined) {
            purchaseTotal -= toNumber(discount);
          }
        }
      }
    }
    return {
      name,
      cashHeld,
      fundTransferred,
      purchases: purchaseTotal,
      profit,
      ordersHeld,
      ordersDelivered,
    };
  });
}

export function qtyByMonthProduct(orders: Row[]): { month: string; product: string; qty: number }[] {
  const map = new Map<string, { month: string; product: string; qty: number }>();
  for (const o of orders) {
    const flags = orderFlags(o);
    if (!flags.confirmed && !flags.delivered) continue;
    const created = String(pick(o, ["created_at", "ordered_at", "date"]) ?? "");
    const month = /^\d{4}-\d{2}/.test(created) ? created.slice(0, 7) : "—";
    const items = Array.isArray(o.items) ? (o.items as Row[]) : [];
    for (const i of items) {
      const product = textOf(
        pick(i, ["product_name", "name", "sku", "variant_name"]) ??
          (i.product_variant as Row | undefined)?.sku,
      );
      const key = `${month}|${product}`;
      const entry = map.get(key) ?? { month, product, qty: 0 };
      entry.qty += toNumber(i.quantity ?? 0);
      map.set(key, entry);
    }
  }
  return Array.from(map.values()).sort(
    (a, b) => b.month.localeCompare(a.month) || b.qty - a.qty,
  );
}

export function revenueByYear(orders: Row[]): { year: string; revenue: number; orders: number }[] {
  const map = new Map<string, { year: string; revenue: number; orders: number }>();
  for (const o of orders) {
    const flags = orderFlags(o);
    if (!flags.confirmed && !flags.delivered) continue;
    const created = String(pick(o, ["created_at", "ordered_at", "date"]) ?? "");
    const year = /^\d{4}/.test(created) ? created.slice(0, 4) : "—";
    const entry = map.get(year) ?? { year, revenue: 0, orders: 0 };
    entry.revenue += orderTotal(o);
    entry.orders += 1;
    map.set(year, entry);
  }
  return Array.from(map.values()).sort((a, b) => b.year.localeCompare(a.year));
}

export function variantIdOf(row: Row): number | null {
  const direct = pick(row, ["product_variant_id", "variant_id"]);
  if (direct !== undefined) return idOf(direct);
  const variant = row.variant;
  if (variant && typeof variant === "object") return idOf((variant as Row).id);
  return null;
}
