"use client";

import { ArrowDown, Snowflake, Zap } from "lucide-react";
import BottlePlaceholder from "@/components/common/BottlePlaceholder";
import { QuickContactLinks } from "@/components/common/QuickContactButtons";
import StagMark from "@/components/common/StagMark";
import { activeVariants, formatVND, toNumber, type Product } from "@/lib/api";
import { FREE_SHIP_NOTE, PROMO_NOTE, SLOGAN } from "@/lib/contact";

export default function Hero({ mainProduct }: { mainProduct: Product | null }) {
  const variants = activeVariants(mainProduct);
  const heroVariant =
    variants.find((v) => v.volume_ml === 700) ?? variants[variants.length - 1];
  const fromPrice = heroVariant ? toNumber(heroVariant.sale_price) : null;
  const isJager = /j[aä]germeister/i.test(
    `${mainProduct?.name ?? ""} ${typeof mainProduct?.brand === "object" ? (mainProduct?.brand?.name ?? "") : ""}`,
  );


  return (
    <section id="trang-chu" className="relative overflow-hidden bg-black">
      {/* deep-forest glow + frost haze */}
      <div
        aria-hidden
        className="pointer-events-none absolute inset-0 bg-[radial-gradient(ellipse_at_75%_20%,rgba(255,106,0,0.20),transparent_50%),radial-gradient(ellipse_at_15%_90%,rgba(10,80,45,0.55),transparent_60%),radial-gradient(ellipse_at_85%_95%,rgba(125,211,252,0.12),transparent_45%)]"
      />
      <StagMark
        className="pointer-events-none absolute -right-10 top-6 size-[26rem] text-emerald-400/10"
      />
      <p
        aria-hidden
        className="text-outline pointer-events-none absolute -bottom-4 left-0 text-[19vw] leading-none font-black tracking-tighter whitespace-nowrap uppercase opacity-25 select-none"
      >
        Ice Cold
      </p>

      <div className="relative mx-auto grid max-w-7xl items-center gap-10 px-4 pt-14 pb-24 sm:px-6 lg:grid-cols-[1.15fr_0.85fr] lg:px-8 lg:pt-20">
        <div>
          <p
            className="fade-up inline-flex items-center gap-2 rounded-full border border-sky-300/40 bg-sky-300/10 px-4 py-1.5 text-xs font-black tracking-[0.25em] text-sky-200 uppercase"
          >
            <Snowflake className="size-4" aria-hidden /> {SLOGAN} · Uống lạnh sâu -18°C
          </p>

          <h1 style={{ animationDelay: "0.08s" }}
            className="fade-up mt-6 text-6xl leading-[0.92] font-black tracking-tight text-white uppercase italic sm:text-7xl xl:text-8xl"
          >
            {isJager || !mainProduct ? (
              <>
                Jäger
                <span className="block text-orange-500">meister</span>
              </>
            ) : (
              <span className="block text-orange-500">{mainProduct.name}</span>
            )}
          </h1>

          <p style={{ animationDelay: "0.16s" }}
            className="fade-up mt-6 max-w-xl text-lg leading-relaxed text-emerald-50/80"
          >
            <strong className="text-white">56 loại thảo mộc.</strong> Một ngụm lạnh buốt ở{" "}
            <strong className="text-sky-300">-18°C</strong> — đậm, ấm và bùng nổ hậu vị.
            {PROMO_NOTE}. {FREE_SHIP_NOTE}, kiểm tra 18+ khi nhận.
          </p>

          <div className="fade-up mt-7 flex flex-wrap gap-2.5" style={{ animationDelay: "0.24s" }}>
            {["56 thảo mộc", "-18°C ice cold", "35% ABV", "20ml · 200ml · 700ml · 1000ml"].map((b) => (
              <span
                key={b}
                className="rounded-full border border-emerald-300/25 bg-emerald-950/70 px-3.5 py-1.5 text-sm font-bold text-emerald-100"
              >
                {b}
              </span>
            ))}
          </div>

          <div className="fade-up mt-9" style={{ animationDelay: "0.32s" }}>
            <div className="flex flex-wrap items-center gap-4">
              <a
                href="#best-seller"
                className="inline-flex h-14 items-center gap-2 rounded-full bg-orange-500 px-8 text-lg font-black tracking-wide text-black uppercase italic shadow-xl shadow-orange-950/60 transition hover:bg-orange-400"
              >
                <Zap className="size-5" aria-hidden /> Đặt ngay
              </a>
              {fromPrice !== null && (
                <p className="leading-tight">
                  <span className="block text-xs font-bold tracking-widest text-emerald-100/60 uppercase">
                    Chai 700ml{mainProduct?.isSample ? " · giá theo menu" : ""}
                  </span>
                  <span className="text-3xl font-black text-orange-400">
                    {formatVND(fromPrice)}
                  </span>
                </p>
              )}
            </div>
            <QuickContactLinks className="mt-5" />
            <a
              href="#best-seller"
              className="mt-6 inline-flex items-center gap-1.5 text-sm font-semibold text-emerald-100/70 underline-offset-4 hover:text-orange-300 hover:underline"
            >
              Xem các dung tích bán chạy <ArrowDown className="size-4" aria-hidden />
            </a>
          </div>
        </div>

        <div className="fade-scale relative mx-auto" style={{ animationDelay: "0.15s" }}>
          <div
            aria-hidden
            className="absolute inset-0 scale-90 rounded-full bg-emerald-500/25 blur-3xl"
          />
          {/* rotating badge */}
          <div
            aria-hidden
            className="absolute -top-2 -left-4 z-10 size-28 sm:-left-10 sm:size-32"
          >
            <svg viewBox="0 0 100 100" className="size-full animate-[spin_18s_linear_infinite] motion-reduce:animate-none">
              <defs>
                <path id="hole-circle" d="M50 50 m-38 0 a38 38 0 1 1 76 0 a38 38 0 1 1 -76 0" />
              </defs>
              <circle cx="50" cy="50" r="49" fill="#ff6a00" />
              <text fontSize="10.5" fontWeight="900" letterSpacing="2.5" fill="#000">
                <textPath href="#hole-circle">ICE COLD -18°C • 56 HERBS •</textPath>
              </text>
            </svg>
            <Snowflake className="absolute inset-0 m-auto size-8 text-black" aria-hidden />
          </div>

          <div className="float-y relative">
            <BottlePlaceholder
              label={isJager || !mainProduct ? "Jägermeister" : "HoLe"}
              className="h-[26rem] w-auto drop-shadow-[0_35px_45px_rgba(0,0,0,0.8)] sm:h-[32rem]"
            />
          </div>

          <p className="relative mt-2 text-center">
            <span className="inline-block -rotate-2 rounded-lg bg-sky-300 px-3 py-1 text-sm font-black tracking-wide text-emerald-950 uppercase italic">
              Để tủ đông · Uống ở -18°C
            </span>
          </p>
          <p className="mt-3 text-center text-[11px] tracking-widest text-emerald-100/40 uppercase">
            Hình minh họa
          </p>
        </div>
      </div>
    </section>
  );
}
