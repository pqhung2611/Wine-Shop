"use client";

import { Flame, Gift, ShoppingBag, Snowflake } from "lucide-react";
import BottlePlaceholder from "@/components/common/BottlePlaceholder";
import Reveal from "@/components/common/Reveal";
import {
  activeVariants,
  formatVND,
  toNumber,
  type Product,
  type ProductVariant,
} from "@/lib/api";
import { PROMO_NOTE } from "@/lib/contact";

type Offer = {
  key: string;
  title: string;
  tagline: string;
  badge?: string;
  variant: ProductVariant;
  quantity: number;
  totalPrice: number;
  volumeLabel: string;
};

function buildOffers(product: Product, hasCombos: boolean): Offer[] {
  const variants = activeVariants(product);
  if (variants.length === 0) return [];

  const describe = (v: ProductVariant): { title: string; tagline: string; badge?: string } => {
    if (v.volume_ml && v.volume_ml >= 1000)
      return {
        title: "Jager 1000ml",
        tagline: "Chai lớn cho cả hội — càng đông càng vui.",
        badge: "Cho hội bạn",
      };
    if (v.volume_ml === 700)
      return {
        title: "Jager 700ml",
        tagline: "Dung tích chuẩn, để tủ đông là uống ngay.",
        badge: "Bán chạy nhất",
      };
    if (v.volume_ml === 200)
      return {
        title: "Jager 200ml",
        tagline: "Bản Limited nhỏ gọn, mang đi tiệc cực tiện.",
        badge: "Limited",
      };
    if (v.volume_ml === 20)
      return {
        title: "Jager 20ml",
        tagline: "Chai mini dùng thử hoặc mix Starter Pack.",
        badge: "Dùng thử",
      };
    if (v.volume_ml)
      return { title: `Chai ${v.volume_ml}ml`, tagline: "Để tủ đông, uống lạnh -18°C." };
    return { title: v.sku ?? "Phiên bản đặc biệt", tagline: "Lựa chọn được yêu thích." };
  };

  const offers: Offer[] = variants.slice(0, 4).map((v) => ({
    key: `v-${v.id}`,
    ...describe(v),
    variant: v,
    quantity: 1,
    totalPrice: toNumber(v.sale_price),
    volumeLabel: v.volume_ml ? `${v.volume_ml}ml` : (v.sku ?? ""),
  }));

  // No combo products in the catalogue: surface a 2-bottle combo at exactly
  // 2 × the bottle price (no invented discount).
  if (!hasCombos && offers.length < 3) {
    const base = variants[variants.length - 1];
    offers.push({
      key: `combo-${base.id}`,
      title: `Combo 2 chai ${base.volume_ml ? `${base.volume_ml}ml` : ""}`.trim(),
      tagline: "Một chai uống ngay, một chai dự phòng trong tủ đông.",
      badge: "Combo",
      variant: base,
      quantity: 2,
      totalPrice: toNumber(base.sale_price) * 2,
      volumeLabel: base.volume_ml ? `2 × ${base.volume_ml}ml` : "2 chai",
    });
  }
  return offers;
}

export default function BestSeller({
  mainProduct,
  comboProducts,
  loading,
  onBuy,
}: {
  mainProduct: Product | null;
  comboProducts: Product[];
  loading: boolean;
  onBuy: (product: Product, variant: ProductVariant, quantity: number) => void;
}) {
  const offers = mainProduct ? buildOffers(mainProduct, comboProducts.length > 0) : [];

  return (
    <section id="best-seller" className="relative scroll-mt-20 overflow-hidden bg-black">
      <div
        aria-hidden
        className="pointer-events-none absolute inset-0 bg-[radial-gradient(ellipse_at_50%_0%,rgba(10,80,45,0.5),transparent_60%)]"
      />
      <div className="relative mx-auto max-w-7xl px-4 py-16 sm:px-6 lg:px-8 lg:py-20">
        <Reveal className="text-center">
          <p className="inline-flex items-center gap-2 text-xs font-black tracking-[0.35em] text-orange-500 uppercase">
            <Flame className="size-4" aria-hidden /> Best Seller
          </p>
          <h2 className="mt-3 text-4xl font-black tracking-tight text-white uppercase italic sm:text-5xl">
            Chọn chai của bạn
          </h2>
          <p className="mx-auto mt-3 max-w-xl text-emerald-100/70">
            Jägermeister 20ml · 200ml Limited · 700ml · 1000ml và Combo 1–6.
            Để tủ đông, uống lạnh -18°C.
          </p>
          <p className="mx-auto mt-5 inline-flex items-center gap-2 rounded-full bg-orange-500 px-5 py-2.5 text-sm font-black tracking-wide text-black uppercase italic">
            <Gift className="size-5" aria-hidden /> {PROMO_NOTE}
          </p>
        </Reveal>

        {loading ? (
          <p className="py-16 text-center text-emerald-100/60">Đang tải…</p>
        ) : offers.length === 0 ? (
          <p className="mx-auto mt-10 max-w-md rounded-3xl border border-dashed border-emerald-100/20 py-12 text-center text-emerald-100/60">
            Sản phẩm đang được cập nhật. Vui lòng quay lại sau.
          </p>
        ) : (
          <>
            <div className="mt-12 grid gap-6 sm:grid-cols-2 xl:grid-cols-4">
              {offers.map((offer, i) => {
                const featured = offer.variant.volume_ml === 700;
                return (
                  <Reveal key={offer.key} delay={i * 0.08}>
                    <article
                      className={`relative flex h-full flex-col overflow-hidden rounded-[2rem] border-2 bg-[#062b18] transition hover:-translate-y-1.5 motion-reduce:transition-none motion-reduce:hover:translate-y-0 ${
                        featured
                          ? "border-orange-500 shadow-2xl shadow-orange-950/60"
                          : "border-emerald-400/20 hover:border-orange-500/60"
                      }`}
                    >
                      {offer.badge && (
                        <span className="absolute top-4 left-4 z-10 -rotate-3 rounded-md bg-orange-500 px-2.5 py-1 text-[11px] font-black tracking-wide text-black uppercase italic">
                          {offer.badge}
                        </span>
                      )}
                      <span className="absolute top-4 right-4 z-10 inline-flex items-center gap-1 rounded-full bg-sky-300/15 px-2.5 py-1 text-[11px] font-black text-sky-200">
                        <Snowflake className="size-3.5" aria-hidden /> -18°C
                      </span>

                      <div className="relative flex h-64 items-end justify-center bg-[radial-gradient(ellipse_at_50%_80%,rgba(34,197,94,0.35),transparent_65%)] pt-8">
                        <BottlePlaceholder
                          label="Jägermeister"
                          className={`${featured ? "h-64" : "h-56"} w-auto drop-shadow-[0_25px_30px_rgba(0,0,0,0.75)]`}
                        />
                        {offer.quantity > 1 && (
                          <span className="absolute right-6 bottom-6 flex size-14 rotate-6 items-center justify-center rounded-full bg-orange-500 text-lg font-black text-black italic">
                            ×{offer.quantity}
                          </span>
                        )}
                      </div>

                      <div className="flex flex-1 flex-col p-6 pt-4 text-center">
                        <h3 className="text-2xl font-black tracking-tight text-white uppercase italic">
                          {offer.title}
                        </h3>
                        <p className="mt-1.5 text-sm text-emerald-100/65">{offer.tagline}</p>
                        <p className="mt-4 text-4xl font-black tracking-tight text-orange-400">
                          {formatVND(offer.totalPrice)}
                        </p>
                        <p className="mt-1 text-xs font-semibold tracking-widest text-emerald-100/50 uppercase">
                          {offer.volumeLabel} · tặng 1 ly shot thường
                        </p>
                        <button
                          type="button"
                          onClick={() =>
                            mainProduct && onBuy(mainProduct, offer.variant, offer.quantity)
                          }
                          className="mt-6 inline-flex w-full items-center justify-center gap-2 rounded-full bg-orange-500 px-6 py-3.5 text-base font-black tracking-wide text-black uppercase italic transition hover:bg-orange-400 focus-visible:ring-2 focus-visible:ring-orange-300 focus-visible:outline-none"
                        >
                          <ShoppingBag className="size-5" aria-hidden /> Mua ngay
                        </button>
                      </div>
                    </article>
                  </Reveal>
                );
              })}
            </div>

            {comboProducts.length > 0 && (
              <>
                <Reveal className="mt-16 text-center">
                  <h3 className="text-3xl font-black tracking-tight text-white uppercase italic sm:text-4xl">
                    Combo <span className="text-orange-500">1 – 6</span>
                  </h3>
                  <p className="mt-2 text-emerald-100/65">
                    Chai Jager kèm ly rock / vòi đầu hươu — đủ bộ để uống chuẩn.
                  </p>
                </Reveal>
                <div className="mt-8 grid gap-5 sm:grid-cols-2 lg:grid-cols-3">
                  {comboProducts.map((combo, i) => {
                    const variant = activeVariants(combo)[0];
                    if (!variant) return null;
                    return (
                      <Reveal key={combo.id} delay={(i % 3) * 0.08}>
                        <article className="flex h-full flex-col rounded-[1.75rem] border border-emerald-400/20 bg-[#062b18] p-6 transition hover:-translate-y-1 hover:border-orange-500/70 motion-reduce:transition-none motion-reduce:hover:translate-y-0">
                          <div className="flex items-start justify-between gap-3">
                            <h4 className="text-2xl font-black tracking-tight text-white uppercase italic">
                              {combo.name}
                            </h4>
                            <span className="-rotate-3 rounded-md bg-orange-500 px-2 py-0.5 text-[11px] font-black text-black uppercase italic">
                              Combo
                            </span>
                          </div>
                          <p className="mt-2 flex-1 text-sm leading-relaxed text-emerald-100/70">
                            {combo.short_description ?? "Combo Jägermeister kèm phụ kiện."}
                          </p>
                          <div className="mt-5 flex items-end justify-between gap-3">
                            <p className="text-3xl font-black tracking-tight text-orange-400">
                              {formatVND(variant.sale_price)}
                            </p>
                            <button
                              type="button"
                              onClick={() => onBuy(combo, variant, 1)}
                              className="inline-flex items-center gap-2 rounded-full bg-orange-500 px-5 py-3 text-sm font-black tracking-wide text-black uppercase italic transition hover:bg-orange-400 focus-visible:ring-2 focus-visible:ring-orange-300 focus-visible:outline-none"
                            >
                              <ShoppingBag className="size-4" aria-hidden /> Mua ngay
                            </button>
                          </div>
                        </article>
                      </Reveal>
                    );
                  })}
                </div>
              </>
            )}
          </>
        )}
      </div>
    </section>
  );
}
