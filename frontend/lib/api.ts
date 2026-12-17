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
  category?: { name?: string } | string | null;
  variants?: ProductVariant[];
  images?: ProductImage[];
  isSample?: boolean;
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
  return Number.isNaN(d.getTime())
    ? value
    : d.toLocaleString("vi-VN", { dateStyle: "short", timeStyle: "short" });
}

/**
 * Fallback catalogue mirroring the shop's real printed menu (prices in VND),
 * shown only when the API is unreachable / empty. Items are flagged isSample
 * because their variant IDs are local placeholders — ordering stays blocked
 * until the backend catalogue loads, even though prices are the real menu.
 */
let sampleSeq = 0;
function sample(
  name: string,
  category: string,
  priceK: number,
  opts: { volume_ml?: number; description?: string; brand?: string } = {},
): Product {
  sampleSeq += 1;
  const id = -sampleSeq;
  return {
    id,
    name,
    slug: `menu-${sampleSeq}`,
    short_description: opts.description,
    brand: { name: opts.brand ?? "HoLe The Spirits" },
    category: { name: category },
    isSample: true,
    variants: [
      {
        id: id * 100 - 1,
        sku: `MENU-${sampleSeq}`,
        volume_ml: opts.volume_ml ?? null,
        sale_price: priceK * 1000,
        is_active: true,
      },
    ],
    images: [],
  };
}

export const SAMPLE_PRODUCTS: Product[] = [
  {
    id: -1000,
    name: "Jagermeister",
    slug: "jagermeister",
    short_description:
      "56 loại thảo mộc, uống lạnh sâu -18°C.",
    brand: { name: "Jagermeister" },
    category: { name: "Jagermeister" },
    isSample: true,
    variants: [
      { id: -1001, sku: "JAGER-20", volume_ml: 20, sale_price: 55000, is_active: true },
      { id: -1002, sku: "JAGER-200-LTD", volume_ml: 200, sale_price: 290000, is_active: true },
      { id: -1003, sku: "JAGER-700", volume_ml: 700, sale_price: 400000, is_active: true },
      { id: -1004, sku: "JAGER-1000", volume_ml: 1000, sale_price: 500000, is_active: true },
    ],
    images: [],
  },
  // Combo
  sample("Combo 1", "Combo", 420, { description: "1 Jagermeister 700ml + 1 ly rock.", brand: "Jagermeister" }),
  sample("Combo 2", "Combo", 520, { description: "1 Jagermeister 1000ml + 1 ly rock.", brand: "Jagermeister" }),
  sample("Combo 3", "Combo", 465, { description: "1 Jagermeister 700ml + 1 vòi đầu hươu.", brand: "Jagermeister" }),
  sample("Combo 4", "Combo", 565, { description: "1 Jagermeister 1000ml + 1 vòi đầu hươu.", brand: "Jagermeister" }),
  sample("Combo 5", "Combo", 485, { description: "1 Jagermeister 700ml + 1 vòi đầu hươu + 1 ly rock.", brand: "Jagermeister" }),
  sample("Combo 6", "Combo", 585, { description: "1 Jagermeister 1000ml + 1 vòi đầu hươu + 1 ly rock.", brand: "Jagermeister" }),
  // Gift Box
  sample("Gift Box 1", "Gift Box", 730, { description: "1 chai 700ml + 1 chai 20ml + 1 vòi rót đầu hươu + 1 ly shot Jagermeister trắng.", brand: "Jagermeister" }),
  sample("Gift Box 2", "Gift Box", 620, { description: "1 chai 700ml + 1 vòi rót đầu hươu + 1 ly rock vân kim cương đế xoay.", brand: "Jagermeister" }),
  sample("Gift Box 3", "Gift Box", 680, { description: "1 chai 700ml + 1 vòi rót đầu hươu + 1 ly shot Jagermeister trắng.", brand: "Jagermeister" }),
  sample("Gift Box 4", "Gift Box", 605, { description: "1 chai 700ml + 1 chai 20ml + 1 ly rock vân kim cương đế xoay.", brand: "Jagermeister" }),
  sample("Gift Box 5", "Gift Box", 665, { description: "1 chai 700ml + 1 chai 20ml + 1 ly shot Jagermeister trắng.", brand: "Jagermeister" }),
  sample("Gift Box 6", "Gift Box", 830, { description: "1 chai 1000ml + 1 chai 20ml + 1 vòi rót đầu hươu + 1 ly shot Jagermeister trắng.", brand: "Jagermeister" }),
  sample("Gift Box 7", "Gift Box", 720, { description: "1 chai 1000ml + 1 vòi rót đầu hươu + 1 ly rock vân kim cương đế xoay.", brand: "Jagermeister" }),
  sample("Gift Box 8", "Gift Box", 780, { description: "1 chai 1000ml + 1 vòi rót đầu hươu + 1 ly shot Jagermeister trắng.", brand: "Jagermeister" }),
  sample("Gift Box 9", "Gift Box", 705, { description: "1 chai 1000ml + 1 chai 20ml + 1 ly rock vân kim cương đế xoay.", brand: "Jagermeister" }),
  sample("Gift Box 10", "Gift Box", 765, { description: "1 chai 1000ml + 1 chai 20ml + 1 ly shot Jagermeister trắng.", brand: "Jagermeister" }),
  // Special
  sample("Yego Hunter", "Special", 680, { volume_ml: 700, brand: "Jagermeister" }),
  sample("Jagermeister CoolPack", "Special", 900, { volume_ml: 350, brand: "Jagermeister" }),
  sample("Jagermeister Scharf", "Special", 1100, { volume_ml: 700, brand: "Jagermeister" }),
  sample("Jagermeister Coldbrew", "Special", 1200, { volume_ml: 700, brand: "Jagermeister" }),
  sample("Jagermeister Spice", "Special", 1300, { volume_ml: 700, brand: "Jagermeister" }),
  sample("Jagermeister Manifest", "Special", 2300, { volume_ml: 1000, brand: "Jagermeister" }),
  // Mix
  sample("Starter Pack", "Mix", 69, { description: "Jagermeister 20ml + Red Bull.", brand: "Jagermeister" }),
  sample("Red Bull", "Mix", 15),
  sample("Rượu Baileys", "Mix", 550, { brand: "Baileys" }),
  sample("Rượu Malibu", "Mix", 450, { brand: "Malibu" }),
  sample("Gin Gordon", "Mix", 400, { brand: "Gordon's" }),
  sample("Gin Bombay", "Mix", 450, { brand: "Bombay" }),
  sample("Jack Daniel No7", "Mix", 600, { brand: "Jack Daniel's" }),
  // Accessories
  sample("Ly shot Jagermeister (trắng)", "Accessories", 100, { brand: "Jagermeister" }),
  sample("Ly rock vân kim cương đế xoay", "Accessories", 40),
  sample("Vòi rót đầu hươu (vàng, bạc, đen)", "Accessories", 70),
];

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

export function isComboProduct(product: Product): boolean {
  return (
    /combo/i.test(nameOf(product.category)) || /^combo\b/i.test(product.name.trim())
  );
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
