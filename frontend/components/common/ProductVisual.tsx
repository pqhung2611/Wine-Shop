"use client";

import Image from "next/image";
import { nameOf, type Product } from "@/lib/api";

/**
 * Photorealistic product imagery approved by the shop owner.
 * Bottles are shown fully inside their frame (object-contain on a matching
 * dark backdrop) so nothing is cropped at the head or base.
 */

function imageFor(name: string, category: string): string {
  const text = `${name} ${category}`.toLowerCase();
  if (/gift box|hộp quà/.test(text)) return "/images/products/gift-box.webp";
  if (/combo/.test(text)) {
    return /đầu hươu/.test(text)
      ? "/images/products/combo-stag-rock.webp"
      : "/images/products/combo-rock.webp";
  }
  if (/starter|red bull/.test(text)) return "/images/products/combo-rock.webp";
  if (/ly rock|ly shot|vòi rót|đầu hươu/.test(text))
    return "/images/products/stag-bar.webp";
  if (/baileys|malibu|gin|gordon|bombay|jack daniel/.test(text))
    return "/images/products/other-spirits.webp";
  if (/special|coolpack|scharf|coldbrew|spice|manifest|yego/.test(text))
    return "/images/products/stag-bar.webp";
  return "/images/products/hero-bottle.webp";
}

export default function ProductVisual({
  product,
  name,
  category,
  className = "",
  label,
}: {
  product?: Product | null;
  name?: string;
  category?: string;
  volume?: number | null;
  className?: string;
  label?: string;
}) {
  const productName = name ?? product?.name ?? "Jagermeister";
  const productCategory = category ?? (product ? nameOf(product.category) : "");
  const tints = ["hue-rotate-0","hue-rotate-[18deg]","hue-rotate-[-14deg]","saturate-125","brightness-110","contrast-105"];
  const tint = tints[[...productName].reduce((a,c)=>a+c.charCodeAt(0),0)%tints.length];
  return (
    <div
      className={`relative isolate overflow-hidden bg-[#04170d] ${className}`}
      role="img"
      aria-label={label ?? `Hình ảnh ${productName}`}
    >
      <Image
        src={imageFor(productName, productCategory)}
        alt=""
        fill
        sizes="(max-width: 640px) 100vw, (max-width: 1024px) 50vw, 33vw"
        className={`object-contain p-2 transition ${tint} duration-500 group-hover:scale-[1.03] motion-reduce:transition-none motion-reduce:group-hover:scale-100`}
      />
    </div>
  );
}

export function BrandMark({ className = "size-11" }: { className?: string }) {
  return (
    <span
      className={`relative inline-flex shrink-0 items-center justify-center overflow-hidden rounded-full border border-orange-400/45 bg-black shadow-lg shadow-black/40 ${className}`}
      aria-hidden="true"
    >
      <Image
        src="/images/shop/logo.png"
        alt=""
        fill
        sizes="64px"
        className="object-contain p-0.5"
      />
    </span>
  );
}

export function LoungeVisual({ className = "" }: { className?: string }) {
  return (
    <div
      className={`relative isolate overflow-hidden bg-[#04170d] ${className}`}
      role="img"
      aria-label="Jagermeister 4 dung tích tại HoLe The Spirits"
    >
      <Image
        src="/images/products/party-banner.webp"
        alt=""
        fill
        sizes="(max-width: 1024px) 100vw, 50vw"
        className="object-cover"
      />
    </div>
  );
}
