export const API_BASE = (
  process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:8000/api"
).replace(/\/+$/, "");

export type ProductVariant = {
  id: number;
  sku?: string;
  volume_ml?: number | null;
  sale_price: number | string;
  is_active?: boolean;
};

export type ProductImage = {
  id?: number;
  image_url?: string;
  url?: string;
  image?: string;
  alt_text?: string;
  is_thumbnail?: boolean;
  display_order?: number;
};

export type Product = {
  id: number;
  name: string;
  slug?: string;
  short_description?: string;
  description?: string;
  brand?: { name?: string } | string | null;
  category?: { name?: string; slug?: string; code?: string } | string | null;
  category_slug?: string;
  category_code?: string;
  category_name?: string;
  variants?: ProductVariant[];
  images?: ProductImage[];
  image_url?: string | null;
  is_bundle?: boolean;
  is_active?: boolean;
  is_featured?: boolean;
  price?: number | string | null;
  components?: ProductComponent[];
  isSample?: boolean;
};

export type ProductComponent = {
  variant_id?: number;
  component_variant_id?: number;
  product_name?: string | null;
  sku?: string | null;
  volume_ml?: number | null;
  quantity?: number | string;
};

export type CartItem = {
  productId: number;
  productName: string;
  variantId: number;
  sku?: string;
  volume_ml?: number | null;
  unitPrice: number;
  quantity: number;
  isSample?: boolean;
};

export class ApiError extends Error {
  status: number;
  data: unknown;
  constructor(status: number, message: string, data?: unknown) {
    super(message);
    this.status = status;
    this.data = data;
  }
}

function flattenError(data: unknown): string {
  if (!data) return "";
  if (typeof data === "string") return data;
  if (Array.isArray(data)) return data.map(flattenError).filter(Boolean).join(" ");
  if (typeof data === "object") {
    const obj = data as Record<string, unknown>;
    const preferred = obj.detail ?? obj.message ?? obj.error ?? obj.non_field_errors;
    if (preferred) return flattenError(preferred);
    return Object.entries(obj)
      .map(([k, v]) => `${k}: ${flattenError(v)}`)
      .join(" · ");
  }
  return String(data);
}

function csrfToken(): string | null {
  if (typeof document === "undefined") return null;
  const match = document.cookie.match(/(?:^|;\s*)csrftoken=([^;]+)/);
  return match ? decodeURIComponent(match[1]) : null;
}

export async function apiFetch<T = unknown>(
  path: string,
  init: RequestInit = {},
): Promise<T> {
  const method = (init.method ?? "GET").toUpperCase();
  const headers = new Headers(init.headers);
  // FormData uploads must keep the browser-generated multipart boundary,
  // so never force a JSON Content-Type on them.
  const isFormData =
    typeof FormData !== "undefined" && init.body instanceof FormData;
  if (init.body && !isFormData && !headers.has("Content-Type")) {
    headers.set("Content-Type", "application/json");
  }
  if (!["GET", "HEAD", "OPTIONS"].includes(method)) {
    const token = csrfToken();
    if (token && !headers.has("X-CSRFToken")) headers.set("X-CSRFToken", token);
  }

  let res: Response;
  try {
    res = await fetch(`${API_BASE}${path.startsWith("/") ? path : `/${path}`}`, {
      ...init,
      method,
      headers,
      credentials: "include",
    });
  } catch {
    throw new ApiError(0, `Không kết nối được tới máy chủ (${API_BASE}). Vui lòng kiểm tra backend và thử lại.`);
  }

  const text = await res.text();
  let data: unknown = null;
  if (text) {
    try {
      data = JSON.parse(text);
    } catch {
      data = text;
    }
  }
  if (!res.ok) {
    throw new ApiError(
      res.status,
      flattenError(data) || `Yêu cầu thất bại (${res.status}).`,
      data,
    );
  }
  return data as T;
}

/**
 * Unwrap the backend envelope {success, message, data[, pagination]}.
 * Bare payloads (no envelope) pass through unchanged.
 */
export function unwrapEnvelope<T = unknown>(data: unknown): T {
  if (data && typeof data === "object" && !Array.isArray(data)) {
    const obj = data as Record<string, unknown>;
    if ("data" in obj && ("success" in obj || "message" in obj)) {
      return obj.data as T;
    }
  }
  return data as T;
}

/** Accepts a bare list, {results:[...]}, {data:[...]} or {items:[...]}. */
export function asList<T>(data: unknown): T[] {
  if (Array.isArray(data)) return data as T[];
  if (data && typeof data === "object") {
    const obj = data as Record<string, unknown>;
    for (const key of ["results", "data", "items", "rows"]) {
      if (Array.isArray(obj[key])) return obj[key] as T[];
    }
  }
  return [];
}

export type PaginatedResult<T> = {
  rows: T[];
  count: number;
  page: number;
  pageSize: number;
  totalPages: number;
  hasNext: boolean;
  hasPrevious: boolean;
};

/**
 * Parse a server-paginated list response in any of the backend shapes:
 * envelope {success,message,data:[...],pagination:{...},count,page,
 * page_size,results:[...]}, bare {results,count}, or a plain array.
 */
export function parsePaginated<T>(data: unknown): PaginatedResult<T> {
  const rows = asList<T>(data);
  const obj =
    data && typeof data === "object" && !Array.isArray(data)
      ? (data as Record<string, unknown>)
      : {};
  const pagination =
    obj.pagination && typeof obj.pagination === "object"
      ? (obj.pagination as Record<string, unknown>)
      : {};
  const num = (...values: unknown[]): number | null => {
    for (const v of values) {
      const n = Number(v);
      if (v !== undefined && v !== null && v !== "" && Number.isFinite(n)) return n;
    }
    return null;
  };
  const count = num(obj.count, pagination.count, pagination.total_records) ?? rows.length;
  const page = num(obj.page, pagination.page) ?? 1;
  const pageSize = num(obj.page_size, pagination.page_size) ?? (rows.length || 20);
  const totalPages =
    num(pagination.total_pages) ??
    (pageSize > 0 ? Math.max(1, Math.ceil(count / pageSize)) : 1);
  return {
    rows,
    count,
    page,
    pageSize,
    totalPages,
    hasNext:
      typeof pagination.has_next === "boolean" ? pagination.has_next : page < totalPages,
    hasPrevious:
      typeof pagination.has_previous === "boolean"
        ? pagination.has_previous
        : page > 1,
  };
}

/**
 * Turn a backend media path into a loadable URL. Absolute URLs pass through;
 * relative backend paths ("/media/...", "media/...") get the API origin
 * (API_BASE minus the trailing "/api", e.g. http://localhost:8000) prefixed.
 * Other root-relative paths are frontend public assets and stay as-is.
 */
export function resolveMediaUrl(value: unknown): string {
  if (!value || typeof value !== "string") return "";
  const url = value.trim();
  if (!url) return "";
  if (/^(https?:|data:|blob:)/i.test(url) || url.startsWith("//")) return url;
  const origin = API_BASE.replace(/\/api\/?$/, "");
  if (url.startsWith("/media/") || url === "/media") return `${origin}${url}`;
  if (url.startsWith("media/")) return `${origin}/${url}`;
  if (url.startsWith("/")) return url;
  return `${origin}/${url}`;
}

export function nameOf(value: Product["brand"]): string {
  if (!value) return "";
  return typeof value === "string" ? value : (value.name ?? "");
}

export function toNumber(value: unknown): number {
  const n = typeof value === "string" ? Number(value.replace(/[^\d.-]/g, "")) : Number(value);
  return Number.isFinite(n) ? n : 0;
}

export function formatVND(value: unknown): string {
  return new Intl.NumberFormat("vi-VN", {
    style: "currency",
    currency: "VND",
    maximumFractionDigits: 0,
  }).format(toNumber(value));
}

export function formatDate(value: unknown): string {
  if (!value || typeof value !== "string") return "—";
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return value;
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${pad(d.getDate())}/${pad(d.getMonth() + 1)}/${d.getFullYear()} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/** The shop's hero product: the plain Jagermeister bottle (not combo/gift/
 * special editions that merely carry the brand), else the first product. */
export function findMainProduct(products: Product[]): Product | null {
  if (products.length === 0) return null;
  const normalize = (s: string) =>
    s
      .toLowerCase()
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "")
      .replace(/ä/g, "a");
  const isJager = (p: Product) =>
    normalize(`${p.name} ${nameOf(p.brand)} ${p.slug ?? ""}`).includes("jagermeister");
  return (
    products.find(
      (p) => normalize(p.name).trim() === "jagermeister" && (p.variants?.length ?? 0) > 1,
    ) ??
    products.find(
      (p) =>
        isJager(p) &&
        !/combo|gift|special/i.test(nameOf(p.category)) &&
        !/combo|gift box/i.test(p.name),
    ) ??
    products[0]
  );
}

/** Category label across shapes: nested object, flat *_name/_slug/_code. */
export function categoryText(product: Product): string {
  const cat = product.category;
  const nested =
    cat && typeof cat === "object"
      ? [cat.name, cat.slug, cat.code].filter(Boolean).join(" ")
      : (cat ?? "");
  return [nested, product.category_name, product.category_slug, product.category_code]
    .filter(Boolean)
    .join(" ");
}

export function isComboProduct(product: Product): boolean {
  return /combo/i.test(categoryText(product)) || /^combo\b/i.test(product.name.trim());
}

export function isGiftBoxProduct(product: Product): boolean {
  return /gift[-_ ]?box/i.test(categoryText(product)) || /^gift box/i.test(product.name.trim());
}

export function activeVariants(product: Product | null): ProductVariant[] {
  if (!product) return [];
  return (product.variants ?? [])
    .filter((v) => v.is_active !== false)
    .slice()
    .sort((a, b) => (a.volume_ml ?? 0) - (b.volume_ml ?? 0));
}

export function productSlug(product: Product): string {
  if (product.slug) return product.slug;
  return product.name.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g,"").replace(/ä/g,"a").replace(/[^a-z0-9]+/g,"-").replace(/^-|-$/g,"");
}
