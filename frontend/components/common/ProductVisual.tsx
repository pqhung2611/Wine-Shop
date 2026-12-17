"use client";

import { useState } from "react";
import Image from "next/image";
import { nameOf, resolveMediaUrl, type Product } from "@/lib/api";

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
  volume,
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
  const seed = `${productName}-${volume ?? ""}`;
  const tint = tints[[...seed].reduce((a,c)=>a+c.charCodeAt(0),0)%tints.length];
  // The four Jagermeister sizes share the approved bottle photo, so give
  // each size its own colour wash over the backdrop instead of four
  // identical cards. The bottle itself stays full-frame and uncropped.
  const sizeStyles: Record<number, { backdrop: string; wash: string }> = {
    20: {
      backdrop: "bg-[#04231c]",
      wash: "bg-[radial-gradient(circle_at_50%_30%,rgba(45,212,191,0.34),transparent_64%)]",
    },
    200: {
      backdrop: "bg-[#1c0f02]",
      wash: "bg-[radial-gradient(circle_at_76%_26%,rgba(249,115,22,0.38),transparent_62%)]",
    },
    700: {
      backdrop: "bg-[#062b18]",
      wash: "bg-[radial-gradient(circle_at_24%_28%,rgba(34,197,94,0.36),transparent_62%)]",
    },
    1000: {
      backdrop: "bg-[#241103]",
      wash: "bg-[radial-gradient(circle_at_50%_22%,rgba(245,158,11,0.44),transparent_64%)]",
    },
  };
  const sizeStyle = volume ? sizeStyles[volume] : undefined;
  // A real uploaded/linked photo (admin Catalog tab) always wins over the
  // bundled artwork: the thumbnail-flagged image first, else images[0].
  // Plain <img> on purpose: admin-entered URLs can be any domain and
  // next.config has no remotePatterns, so next/image would reject them;
  // relative backend paths ("/media/...") get the API origin prefixed.
  const uploaded = product?.images?.find((i) => i.is_thumbnail) ?? product?.images?.[0];
  const uploadedSrc = resolveMediaUrl(
    uploaded?.image_url ?? uploaded?.url ?? uploaded?.image,
  );
  const [failedSrc, setFailedSrc] = useState<string | null>(null);
  const showUploaded = uploadedSrc !== "" && failedSrc !== uploadedSrc;
  return (
    <div
      className={`relative isolate overflow-hidden bg-[#04170d] ${sizeStyle?.backdrop ?? ""} ${className}`}
      role="img"
      aria-label={label ?? `Hình ảnh ${productName}`}
    >
      {showUploaded ? (
        // eslint-disable-next-line @next/next/no-img-element -- arbitrary admin-entered image domains; see note above
        <img
          src={uploadedSrc}
          alt=""
          loading="lazy"
          onError={() => setFailedSrc(uploadedSrc)}
          className="absolute inset-0 h-full w-full object-contain p-2 transition duration-500 group-hover:scale-[1.03] motion-reduce:transition-none motion-reduce:group-hover:scale-100"
        />
      ) : (
        <Image
          src={imageFor(productName, productCategory)}
          alt=""
          fill
          sizes="(max-width: 640px) 100vw, (max-width: 1024px) 50vw, 33vw"
          className={`object-contain p-2 transition ${tint} group-hover:scale-[1.03] duration-500 motion-reduce:transition-none motion-reduce:group-hover:scale-100`}
        />
      )}
      {sizeStyle && (
        <span aria-hidden className={`pointer-events-none absolute inset-0 mix-blend-screen ${sizeStyle.wash}`} />
      )}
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
