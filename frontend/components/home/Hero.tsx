"use client";

import { ArrowDown, ArrowRight } from "lucide-react";
import { QuickContactLinks } from "@/components/common/QuickContactButtons";
import { activeVariants, formatVND, toNumber, type Product } from "@/lib/api";
import { SLOGAN } from "@/lib/contact";
import ProductVisual from "@/components/common/ProductVisual";
import StagMark from "@/components/common/StagMark";

export default function Hero({ mainProduct }: { mainProduct: Product | null }) {
  const variants = activeVariants(mainProduct);
  const heroVariant = variants.find((v) => v.volume_ml === 1000) ?? variants[variants.length - 1];
  const fromPrice = heroVariant ? toNumber(heroVariant.sale_price) : null;
  const volumeText = variants
    .map((v) => v.volume_ml)
    .filter((v): v is number => Boolean(v))
    .map((v) => `${v}ml`)
    .join(" · ");
  return (
    <section id="trang-chu" className="relative overflow-hidden bg-black">
      <div aria-hidden className="absolute inset-0 bg-[radial-gradient(circle_at_78%_22%,rgba(249,115,22,0.3),transparent_30%),radial-gradient(ellipse_at_18%_92%,rgba(34,197,94,0.28),transparent_52%),linear-gradient(135deg,#020a05,#062b18_52%,#000)]" />
      <div aria-hidden className="absolute inset-0 opacity-30 [background-image:linear-gradient(rgba(255,255,255,0.05)_1px,transparent_1px),linear-gradient(90deg,rgba(255,255,255,0.04)_1px,transparent_1px)] [background-size:76px_76px]" />
      <StagMark className="pointer-events-none absolute -right-16 top-10 size-[28rem] text-emerald-200/[0.06]" />
      <div aria-hidden className="absolute inset-0 bg-[linear-gradient(100deg,rgba(0,0,0,0.94)_0%,rgba(2,20,11,0.86)_45%,rgba(0,0,0,0.35)_100%)]" />
      <div aria-hidden className="absolute inset-x-0 bottom-0 h-40 bg-gradient-to-t from-black to-transparent" />
      <div className="relative mx-auto grid max-w-7xl items-center gap-12 px-4 pt-16 pb-20 sm:px-6 lg:grid-cols-[1.1fr_0.9fr] lg:px-8 lg:pt-24 lg:pb-28">
        <div>
          <p className="fade-up flex items-center gap-3 text-[11px] font-semibold tracking-[0.42em] text-orange-400 uppercase">
            <span className="h-px w-10 bg-orange-500" aria-hidden /> Ice Cold · -18°C · 56 Herbs
          </p>
          <h1 style={{ animationDelay: "0.08s" }} className="fade-up mt-6 text-6xl leading-[0.95] font-extrabold tracking-tight text-white uppercase sm:text-7xl xl:text-[6.5rem]">
            Jager<span className="block bg-gradient-to-r from-orange-400 to-amber-500 bg-clip-text text-transparent">meister</span>
          </h1>
          <p className="fade-up mt-5 text-2xl font-extrabold tracking-wide text-orange-400 uppercase sm:text-3xl" style={{ animationDelay: "0.12s" }}>{SLOGAN}</p>
          <p style={{ animationDelay: "0.16s" }} className="fade-up mt-5 max-w-xl text-lg leading-relaxed font-light text-emerald-50/85">
            <strong className="font-semibold text-white">56 loại thảo mộc.</strong> Di sản hương vị từ nước Đức, đậm đà và cân bằng qua từng tầng hương — ngon nhất khi uống lạnh sâu ở <strong className="font-semibold text-white">-18°C</strong>.
          </p>
          <div className="fade-up mt-8 flex flex-wrap gap-x-8 gap-y-3 text-sm text-emerald-50/70" style={{ animationDelay: "0.24s" }}>
            {["56 thảo mộc", "35% ABV", ...(volumeText ? [volumeText] : [])].map((b) => (
              <span key={b} className="flex items-center gap-2"><span className="size-1 rounded-full bg-orange-500" aria-hidden />{b}</span>
            ))}
          </div>
          <div className="fade-up mt-10" style={{ animationDelay: "0.32s" }}>
            <div className="action-grid max-w-xl items-stretch">
              <a href="#best-seller" className="btn-primary">Đặt ngay <ArrowRight className="size-5 shrink-0" aria-hidden /></a>
              {fromPrice !== null && (
                <p className="flex min-h-14 flex-col items-center justify-center rounded-full border border-white/12 bg-white/[0.04] px-6 py-2 text-center leading-tight">
                  <span className="block text-[10px] font-medium tracking-[0.25em] text-emerald-50/55 uppercase">Chai {heroVariant?.volume_ml ?? 1000}ml{heroVariant?.volume_ml === 1000 ? " · Bán chạy nhất" : ""}</span>
                  <span className="text-2xl font-light tracking-wide text-white">{formatVND(fromPrice)}</span>
                </p>
              )}
            </div>
            <QuickContactLinks className="mt-3 max-w-xl" />
            <a href="#best-seller" className="mt-7 inline-flex items-center gap-1.5 text-sm text-emerald-50/65 underline-offset-4 transition hover:text-orange-300 hover:underline">
              Xem các dung tích bán chạy <ArrowDown className="size-4" aria-hidden />
            </a>
          </div>
        </div>
        <div className="fade-scale relative mx-auto w-full max-w-md" style={{ animationDelay: "0.15s" }}>
          <div aria-hidden className="absolute -inset-8 rounded-full bg-orange-500/15 blur-3xl" />
          <figure className="relative overflow-hidden rounded-[2rem] border border-white/10 shadow-2xl shadow-black/70">
            <ProductVisual
              product={mainProduct}
              name="Jagermeister"
              volume={1000}
              label="Hình minh họa chai Jagermeister 1000ml nằm trọn trong khung"
              className="aspect-[3/4] w-full [&_svg]:p-5 [&_svg]:pb-24"
            />
            <figcaption className="absolute inset-x-0 bottom-0 flex items-center justify-between bg-gradient-to-t from-black/85 to-transparent px-6 pt-14 pb-5">
              <span className="text-xs font-semibold tracking-[0.3em] text-white/85 uppercase">Ice Cold · -18°C</span>
              <span className="text-xs tracking-[0.3em] text-orange-400 uppercase">56 Herbs</span>
            </figcaption>
          </figure>
        </div>
      </div>
    </section>
  );
}
