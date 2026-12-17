"use client";

import { useMemo, useState } from "react";
import { Check, ShoppingBag } from "lucide-react";
import Link from "next/link";
import ProductVisual from "@/components/common/ProductVisual";
import {
  formatVND,
  nameOf,
  productSlug,
  type Product,
  type ProductVariant,
} from "@/lib/api";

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
  const brand = nameOf(product.brand);
  const category = nameOf(product.category);

  const add = () => {
    if (!variant) return;
    onAdd(product, variant);
    setAdded(true);
    window.setTimeout(() => setAdded(false), 1400);
  };

  return (
    <article className="group flex h-full flex-col overflow-hidden rounded-3xl border border-emerald-400/15 bg-[#062b18] transition hover:-translate-y-1 hover:border-orange-500/70 hover:shadow-xl hover:shadow-black/50 motion-reduce:transition-none motion-reduce:hover:translate-y-0">
      <div className="relative shrink-0 overflow-hidden bg-[#04120a]">
        {product.isSample && (
          <span className="absolute top-3 left-3 z-10 rounded-full bg-orange-500 px-2.5 py-1 text-[11px] font-bold tracking-wide text-emerald-950 uppercase">
            Theo menu
          </span>
        )}
        {category && (
          <span className="absolute top-3 right-3 z-10 rounded-full border border-emerald-300/25 bg-black/30 px-2.5 py-1 text-[11px] font-medium text-emerald-100">
            {category}
          </span>
        )}
        <Link href={`/san-pham/${productSlug(product)}`} aria-label={`Xem chi tiết ${product.name}`}>
          <ProductVisual product={product} volume={variant?.volume_ml} label={`Hình ảnh ${product.name}`} className="aspect-[4/3] w-full" />
        </Link>
      </div>

      <div className="flex flex-1 flex-col p-6">
        {brand && brand !== product.name && (
          <p className="text-xs font-semibold tracking-[0.2em] text-orange-400 uppercase">{brand}</p>
        )}
        <h3 className="mt-1.5 min-h-14 text-xl leading-7 font-black tracking-tight text-white"><Link href={`/san-pham/${productSlug(product)}`} className="transition hover:text-orange-300">{product.name}</Link></h3>
        <p className="mt-2 line-clamp-3 min-h-[3.75rem] text-sm leading-5 text-emerald-100/65">
          {product.short_description ?? "Sản phẩm HoLe The Spirits, phục vụ lạnh sâu và giao nhanh."}
        </p>

        <div className="mt-auto pt-5">
          {variants.length > 1 && (
            <label className="mb-3 block text-xs font-medium text-emerald-100/60">
              Dung tích
              <select
                value={variant?.id}
                onChange={(e) => setVariantId(Number(e.target.value))}
                className="mt-1.5 h-12 w-full rounded-full border border-emerald-100/20 bg-[#06120b] px-3 text-sm text-emerald-50 focus:border-orange-400 focus:outline-none"
              >
                {variants.map((v) => (
                  <option key={v.id} value={v.id}>
                    {v.volume_ml ? `${v.volume_ml} ml` : "Tiêu chuẩn"} —{" "}
                    {formatVND(v.sale_price)}
                  </option>
                ))}
              </select>
            </label>
          )}

          <div className="flex min-h-14 items-end justify-between gap-3">
            <div>
              <p className="text-2xl font-black tracking-tight text-orange-400">
                {variant ? formatVND(variant.sale_price) : "Liên hệ"}
              </p>
              <p className="text-xs text-emerald-100/50">
                {product.isSample
                  ? "Giá theo menu"
                  : variant?.volume_ml
                    ? `${variant.volume_ml} ml`
                    : ""}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={add}
            disabled={!variant}
            className="btn-primary btn-card mt-4 disabled:cursor-not-allowed disabled:opacity-40"
          >
            {added ? <Check className="size-5 shrink-0" aria-hidden /> : <ShoppingBag className="size-5 shrink-0" aria-hidden />}
            {added ? "Đã thêm vào giỏ" : "Thêm vào giỏ"}
          </button>
        </div>
      </div>
    </article>
  );
}
