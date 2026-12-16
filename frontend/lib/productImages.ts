import { nameOf, type Product } from "@/lib/api";

/** Local illustration per product (shop photos + sourced product shots). */
const BY_VOLUME: Record<number, string> = {
  20: "/images/products/jagermeister-20ml.jpg",
  200: "/images/products/jagermeister-200ml.jpg",
  700: "/images/products/jagermeister-700ml.jpg",
  1000: "/images/products/jagermeister-1000ml.jpg",
};

const BY_NAME: [RegExp, string][] = [
  [/gift box/i, "/images/products/gift-box.jpg"],
  [/combo/i, "/images/shop/chai-dau-huou.jpg"],
  [/yego/i, "/images/products/yego-hunter.jpg"],
  [/coolpack/i, "/images/products/jagermeister-coolpack.jpg"],
  [/scharf/i, "/images/products/jagermeister-scharf.jpg"],
  [/coldbrew/i, "/images/products/jagermeister-coldbrew.jpg"],
  [/spice/i, "/images/products/jagermeister-spice.jpg"],
  [/manifest/i, "/images/products/jagermeister-manifest.jpg"],
  [/baileys/i, "/images/products/baileys.jpg"],
  [/malibu/i, "/images/products/malibu.jpg"],
  [/gordon/i, "/images/products/gin-gordon.jpg"],
  [/bombay/i, "/images/products/gin-bombay.jpg"],
  [/jack daniel/i, "/images/products/jack-daniels-no7.jpg"],
  [/red bull/i, "/images/products/red-bull.jpg"],
  [/starter/i, "/images/shop/ly-shot-mini.jpg"],
  [/ly rock/i, "/images/shop/ly-rock.jpg"],
  [/ly shot/i, "/images/shop/ly-shot.jpg"],
  [/vòi rót|voi rot|đầu hươu/i, "/images/shop/voi-rot-dau-huou.jpg"],
];

export function productImage(product: Product, volumeMl?: number | null): string {
  const img = product.images?.find((i) => i.is_thumbnail) ?? product.images?.[0];
  const url = img?.image_url ?? img?.url;
  if (url && /^https?:\/\//.test(url)) return url;
  if (url && url.startsWith("/images/")) return url;
  for (const [re, src] of BY_NAME) if (re.test(product.name)) return src;
  if (volumeMl && BY_VOLUME[volumeMl]) return BY_VOLUME[volumeMl];
  const v = product.variants?.find((x) => x.volume_ml && BY_VOLUME[x.volume_ml]);
  if (v?.volume_ml) return BY_VOLUME[v.volume_ml];
  if (/special/i.test(nameOf(product.category))) return "/images/shop/chai-dau-huou.jpg";
  return "/images/shop/chai-mat-truoc.jpg";
}

export const SIZE_NOTES: Record<number, string> = {
  20: "Chai mini dùng thử",
  200: "Tiện lợi mang theo mọi nơi",
  700: "Dung tích chuẩn phù hợp chill chill",
  1000: "Chai lớn cho cả hội, càng đông càng vui",
};
