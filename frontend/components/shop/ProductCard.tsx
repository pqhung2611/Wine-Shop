"use client";

import { useMemo, useState } from "react";
import { Check, ShoppingBag } from "lucide-react";
import BottlePlaceholder from "@/components/common/BottlePlaceholder";
import {
  API_BASE,
  formatVND,
  nameOf,
  type Product,
  type ProductVariant,
} from "@/lib/api";

function imageSrc(product: Product): string | null {
  const img =
    product.images?.find((i) => i.is_thumbnail) ?? product.images?.[0];
  const url = img?.image_url ?? img?.url;
  if (!url) return null;
  if (/^https?:\/\//.test(url)) return url;
  const origin = API_BASE.replace(/\/api$/, "");
  return `${origin}${url.startsWith("/") ? "" : "/"}${url}`;
}

export default function ProductCard({
  product,
  onAdd,
}: {
  product: Product;
  onAdd: (product: Product, variant: ProductVariant) => void;
}) {
  const variants = useMemo(
    () => (product.variants ?? []).filter((v) => v.is_active !== false),
    [product.variants],
  );
  const [variantId, setVariantId] = useState<number | null>(null);
  const [added, setAdded] = useState(false);
  const variant = variants.find((v) => v.id === variantId) ?? variants[0];
  const src = imageSrc(product);
  const brand = nameOf(product.brand);
  const category = nameOf(product.category);

  const add = () => {
    if (!variant) return;
    onAdd(product, variant);
    setAdded(true);
    window.setTimeout(() => setAdded(false), 1400);
  };

  return (
    <article className="group flex flex-col overflow-hidden rounded-3xl border border-emerald-400/15 bg-[#062b18] transition hover:-translate-y-1 hover:border-orange-500/70 hover:shadow-xl hover:shadow-black/50 motion-reduce:transition-none motion-reduce:hover:translate-y-0">
      <div className="relative flex h-60 items-center justify-center bg-[radial-gradient(ellipse_at_center,rgba(34,197,94,0.22),transparent_65%)] p-4">
        {product.isSample && (
          <span className="absolute top-3 left-3 rounded-full bg-orange-500 px-2.5 py-1 text-[11px] font-bold tracking-wide text-emerald-950 uppercase">
            Theo menu
          </span>
        )}
        {category && (
          <span className="absolute top-3 right-3 rounded-full border border-emerald-300/25 bg-black/30 px-2.5 py-1 text-[11px] font-medium text-emerald-100">
            {category}
          </span>
        )}
        {src ? (
          // Backend image hosts are deployment-specific, so plain <img> avoids
          // hard-coding next/image remotePatterns.
          // eslint-disable-next-line @next/next/no-img-element
          <img
            src={src}
            alt={product.images?.[0]?.alt_text || product.name}
            className="max-h-full w-auto object-contain"
            loading="lazy"
          />
        ) : (
          <BottlePlaceholder className="h-52 w-auto transition group-hover:scale-[1.03]" />
        )}
      </div>

      <div className="flex flex-1 flex-col p-5">
        {brand && (
          <p className="text-xs font-semibold tracking-[0.2em] text-orange-400 uppercase">{brand}</p>
        )}
        <h3 className="mt-1.5 text-xl font-black tracking-tight text-white">{product.name}</h3>
        {product.short_description && (
          <p className="mt-2 line-clamp-3 text-sm leading-relaxed text-emerald-100/65">
            {product.short_description}
          </p>
        )}

        <div className="mt-auto pt-5">
          {variants.length > 1 && (
            <label className="mb-3 block text-xs font-medium text-emerald-100/60">
              Dung tích
              <select
                value={variant?.id}
                onChange={(e) => setVariantId(Number(e.target.value))}
                className="mt-1.5 h-10 w-full rounded-xl border border-emerald-100/20 bg-[#06120b] px-3 text-sm text-emerald-50 focus:border-orange-400 focus:outline-none"
              >
                {variants.map((v) => (
                  <option key={v.id} value={v.id}>
                    {v.volume_ml ? `${v.volume_ml} ml` : (v.sku ?? `Biến thể ${v.id}`)} —{" "}
                    {formatVND(v.sale_price)}
                  </option>
                ))}
              </select>
            </label>
          )}

          <div className="flex items-end justify-between gap-3">
            <div>
              <p className="text-2xl font-black tracking-tight text-orange-400">
                {variant ? formatVND(variant.sale_price) : "Liên hệ"}
              </p>
              <p className="text-xs text-emerald-100/50">
                {product.isSample
                  ? "Giá theo menu"
                  : variant?.volume_ml
                    ? `${variant.volume_ml} ml`
                    : (variant?.sku ?? "")}
              </p>
            </div>
            <button
              type="button"
              onClick={add}
              disabled={!variant}
              className="inline-flex h-11 items-center gap-2 rounded-full bg-orange-500 px-4 text-sm font-semibold whitespace-nowrap text-emerald-950 transition hover:bg-orange-400 disabled:cursor-not-allowed disabled:opacity-40"
            >
              {added ? <Check className="size-4" aria-hidden /> : <ShoppingBag className="size-4" aria-hidden />}
              {added ? "Đã thêm" : "Thêm vào giỏ"}
            </button>
          </div>
        </div>
      </div>
    </article>
  );
}
