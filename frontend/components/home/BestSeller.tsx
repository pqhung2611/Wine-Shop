"use client";

import { ShoppingBag } from "lucide-react";
import Reveal from "@/components/common/Reveal";
import { activeVariants, formatVND, type Product, type ProductVariant } from "@/lib/api";
import { productImage, SIZE_NOTES } from "@/lib/productImages";

const SIZES = [20, 200, 700, 1000];

export default function BestSeller({ mainProduct, comboProducts, loading, onBuy }: {
  mainProduct: Product | null;
  comboProducts: Product[];
  loading: boolean;
  onBuy: (product: Product, variant: ProductVariant, quantity: number) => void;
}) {
  const variants = activeVariants(mainProduct);
  const offers = SIZES.map((size) => variants.find((v) => v.volume_ml === size)).filter(Boolean) as ProductVariant[];
  const shown = offers.length ? offers : variants.slice(0, 4);

  return (
    <section id="best-seller" className="relative scroll-mt-20 overflow-hidden bg-[#020a05]">
      <div aria-hidden className="pointer-events-none absolute inset-0 bg-[radial-gradient(ellipse_at_50%_-10%,rgba(16,90,50,0.45),transparent_60%)]" />
      <div className="relative mx-auto max-w-7xl px-4 py-20 sm:px-6 lg:px-8 lg:py-24">
        <Reveal className="text-center">
          <p className="text-[11px] font-semibold tracking-[0.42em] text-orange-400 uppercase">Best Seller</p>
          <h2 className="mt-4 text-4xl font-extrabold tracking-tight text-white uppercase sm:text-5xl">Chọn chai của bạn</h2>
          <p className="mx-auto mt-4 max-w-xl font-light text-emerald-50/65">Jagermeister đủ 4 dung tích — để tủ đông, uống lạnh -18°C.</p>
        </Reveal>

        {loading ? (
          <p className="py-16 text-center text-emerald-50/60">Đang tải…</p>
        ) : shown.length === 0 ? (
          <p className="mx-auto mt-10 max-w-md rounded-3xl border border-dashed border-white/15 py-12 text-center text-emerald-50/60">Sản phẩm đang được cập nhật. Vui lòng quay lại sau.</p>
        ) : (
          <>
            <div className="mt-14 grid gap-6 sm:grid-cols-2 xl:grid-cols-4">
              {shown.map((variant, i) => {
                const size = variant.volume_ml ?? 0;
                const featured = size === 700;
                return (
                  <Reveal key={variant.id} delay={i * 0.08}>
                    <article className={`group relative flex h-full flex-col overflow-hidden rounded-[1.75rem] border bg-white/[0.03] backdrop-blur transition duration-300 hover:-translate-y-1.5 ${featured ? "border-orange-500/70 shadow-2xl shadow-orange-950/50" : "border-white/10 hover:border-orange-500/50"}`}>
                      {featured && <span className="absolute top-4 left-4 z-10 rounded-full bg-orange-500 px-3 py-1 text-[11px] font-bold tracking-widest text-black uppercase">Bán chạy nhất</span>}
                      {size === 200 && <span className="absolute top-4 left-4 z-10 rounded-full border border-white/25 bg-black/50 px-3 py-1 text-[11px] font-semibold tracking-widest text-white uppercase">Limited</span>}
                      <div className="relative h-72 overflow-hidden bg-[radial-gradient(ellipse_at_50%_85%,rgba(34,197,94,0.28),transparent_65%)]">
                        {/* eslint-disable-next-line @next/next/no-img-element */}
                        <img src={mainProduct ? productImage(mainProduct, size) : ""} alt={`Jagermeister ${size}ml`} loading="lazy" className="h-full w-full object-cover object-center transition duration-500 group-hover:scale-[1.04]" />
                        <div aria-hidden className="absolute inset-x-0 bottom-0 h-20 bg-gradient-to-t from-[#04120a] to-transparent" />
                      </div>
                      <div className="flex flex-1 flex-col p-6 pt-2 text-center">
                        <h3 className="text-xl font-bold tracking-wide text-white uppercase">Jagermeister {size}ml</h3>
                        <p className="mt-2 text-sm font-light text-emerald-50/65">{SIZE_NOTES[size] ?? "Để tủ đông, uống lạnh -18°C"}</p>
                        <p className="mt-5 text-3xl font-light tracking-wide text-white">{formatVND(variant.sale_price)}</p>
                        <button type="button" onClick={() => mainProduct && onBuy(mainProduct, variant, 1)} className="btn-primary mt-6 w-full">
                          <ShoppingBag className="size-5" aria-hidden /> Mua ngay
                        </button>
                      </div>
                    </article>
                  </Reveal>
                );
              })}
            </div>

            {comboProducts.length > 0 && (
              <div id="combo" className="scroll-mt-24">
                <Reveal className="mt-24 text-center">
                  <p className="text-[11px] font-semibold tracking-[0.42em] text-orange-400 uppercase">Combo</p>
                  <h3 className="mt-4 text-3xl font-extrabold tracking-tight text-white uppercase sm:text-4xl">Combo Jagermeister</h3>
                  <p className="mt-3 font-light text-emerald-50/65">Chai Jagermeister kèm ly rock / vòi rót đầu hươu — đủ bộ để uống chuẩn.</p>
                </Reveal>
                <div className="mt-10 grid gap-6 sm:grid-cols-2 lg:grid-cols-3">
                  {comboProducts.map((combo, i) => {
                    const variant = activeVariants(combo)[0];
                    if (!variant) return null;
                    const comboImg = /ly rock/i.test(combo.short_description ?? "") && !/đầu hươu/i.test(combo.short_description ?? "")
                      ? "/images/shop/ly-rock.jpg"
                      : /đầu hươu/i.test(combo.short_description ?? "") && !/ly rock/i.test(combo.short_description ?? "")
                        ? "/images/shop/voi-rot-dau-huou.jpg"
                        : "/images/shop/chai-dau-huou.jpg";
                    return (
                      <Reveal key={combo.id} delay={(i % 3) * 0.08}>
                        <article className="group flex h-full flex-col overflow-hidden rounded-[1.75rem] border border-white/10 bg-white/[0.03] transition duration-300 hover:-translate-y-1 hover:border-orange-500/50">
                          <div className="relative h-52 overflow-hidden">
                            {/* eslint-disable-next-line @next/next/no-img-element */}
                            <img src={comboImg} alt={`${combo.name} Jagermeister`} loading="lazy" className="h-full w-full object-cover transition duration-500 group-hover:scale-[1.04]" />
                            <span className="absolute top-4 left-4 rounded-full bg-orange-500 px-3 py-1 text-[11px] font-bold tracking-widest text-black uppercase">Combo</span>
                          </div>
                          <div className="flex flex-1 flex-col p-6">
                            <h4 className="text-xl font-bold tracking-wide text-white uppercase">{combo.name}</h4>
                            <p className="mt-2 flex-1 text-sm leading-relaxed font-light text-emerald-50/65">{(combo.short_description ?? "Combo Jagermeister kèm phụ kiện.").replace(/Jager(?=\s|\d)/g, "Jagermeister")}</p>
                            <div className="mt-6 flex items-end justify-between gap-3">
                              <p className="text-2xl font-light tracking-wide text-white">{formatVND(variant.sale_price)}</p>
                              <button type="button" onClick={() => onBuy(combo, variant, 1)} className="btn-primary !px-5 !py-3 text-sm">
                                <ShoppingBag className="size-4" aria-hidden /> Mua ngay
                              </button>
                            </div>
                          </div>
                        </article>
                      </Reveal>
                    );
                  })}
                </div>
              </div>
            )}
          </>
        )}
      </div>
    </section>
  );
}
