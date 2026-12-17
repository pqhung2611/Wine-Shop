"use client";

import { use, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { ArrowLeft, Check, Minus, Plus, ShieldCheck, ShoppingBag, Truck } from "lucide-react";
import Header from "@/components/layout/Header";
import Footer from "@/components/layout/Footer";
import ProductVisual from "@/components/common/ProductVisual";
import ProductCard from "@/components/shop/ProductCard";
import {
  activeVariants,
  apiFetch,
  asList,
  formatVND,
  nameOf,
  SAMPLE_PRODUCTS,
  type CartItem,
  type Product,
  type ProductVariant,
} from "@/lib/api";

const CART_KEY = "hole-cart-v1";

export default function ProductDetailPage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = use(params);
  const [product, setProduct] = useState<Product | null>(null);
  const [related, setRelated] = useState<Product[]>([]);
  const [loading, setLoading] = useState(true);
  const [variantId, setVariantId] = useState<number | null>(null);
  const [quantity, setQuantity] = useState(1);
  const [added, setAdded] = useState(false);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const data = await apiFetch<Product>(`/products/${encodeURIComponent(slug)}/`);
        if (!cancelled && data?.id) {
          setProduct(data);
          const list = asList<Product>(await apiFetch("/products/?page_size=100"));
          if (!cancelled)
            setRelated(list.filter((p) => p.id !== data.id && nameOf(p.category) === nameOf(data.category)).slice(0, 4));
          return;
        }
        throw new Error("not found");
      } catch {
        if (!cancelled) {
          const sample = SAMPLE_PRODUCTS.find((p) => p.slug === slug) ?? null;
          setProduct(sample);
          setRelated(SAMPLE_PRODUCTS.filter((p) => sample && p.id !== sample.id && nameOf(p.category) === nameOf(sample.category)).slice(0, 4));
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => { cancelled = true; };
  }, [slug]);

  const variants = useMemo(() => activeVariants(product), [product]);
  const variant = variants.find((v) => v.id === variantId) ?? variants[0];

  const addToCart = (p: Product, v: ProductVariant, qty = 1) => {
    try {
      const raw = localStorage.getItem(CART_KEY);
      const cart: CartItem[] = raw ? JSON.parse(raw) : [];
      const found = cart.find((i) => i.variantId === v.id);
      if (found) found.quantity += qty;
      else cart.push({ productId: p.id, productName: p.name, variantId: v.id, volume_ml: v.volume_ml, unitPrice: Number(v.sale_price), quantity: qty, isSample: p.isSample });
      localStorage.setItem(CART_KEY, JSON.stringify(cart));
    } catch { /* ignore */ }
    setAdded(true);
    window.setTimeout(() => setAdded(false), 1600);
  };

  return (
    <div className="min-h-screen bg-black text-white">
      <Header cartCount={0} onCartOpen={() => { window.location.href = "/"; }} />
      <main className="mx-auto max-w-7xl px-4 py-10 sm:px-6 lg:px-8 lg:py-14">
        <Link href="/" className="inline-flex items-center gap-2 text-sm text-emerald-50/70 transition hover:text-orange-300">
          <ArrowLeft className="size-4" aria-hidden /> Quay lại trang chủ
        </Link>

        {loading ? (
          <p className="py-24 text-center text-emerald-50/60">Đang tải sản phẩm…</p>
        ) : !product ? (
          <div className="py-24 text-center">
            <h1 className="text-3xl font-extrabold uppercase">Không tìm thấy sản phẩm</h1>
            <Link href="/" className="btn-primary mt-8 inline-flex">Về trang chủ</Link>
          </div>
        ) : (
          <>
            <div className="mt-8 grid items-start gap-10 lg:grid-cols-2">
              <div className="group relative overflow-hidden rounded-[2rem] border border-white/10">
                <ProductVisual product={product} volume={variant?.volume_ml} className="aspect-[4/5] w-full sm:aspect-square" />
                {variant?.volume_ml === 1000 && (
                  <span className="absolute top-5 left-5 rounded-full bg-orange-500 px-3 py-1 text-[11px] font-bold tracking-widest text-black uppercase">Bán chạy nhất</span>
                )}
              </div>

              <div className="p-0 lg:p-6">
                <p className="text-[11px] font-semibold tracking-[0.42em] text-orange-400 uppercase">
                  {nameOf(product.category) || "HoLe The Spirits"}
                </p>
                <h1 className="mt-3 text-4xl leading-tight font-extrabold tracking-tight uppercase sm:text-5xl">{product.name}</h1>
                <p className="mt-5 text-base leading-relaxed font-light text-emerald-50/75">
                  {product.description || product.short_description || "Jagermeister 56 loại thảo mộc từ Đức, ngon nhất khi uống lạnh sâu -18°C. HoLe The Spirits giao hỏa tốc, xác nhận đơn trước khi giao."}
                </p>

                {variants.length > 0 && (
                  <div className="mt-8">
                    <p className="text-sm font-semibold tracking-wide text-emerald-50/70 uppercase">Dung tích</p>
                    <div className="mt-3 flex flex-wrap gap-3">
                      {variants.map((v) => (
                        <button
                          key={v.id}
                          type="button"
                          onClick={() => setVariantId(v.id)}
                          className={`min-h-12 min-w-28 rounded-full border px-5 py-2 text-sm font-bold transition ${variant?.id === v.id ? "border-orange-500 bg-orange-500 text-black" : "border-white/20 bg-white/[0.03] text-white hover:border-orange-400"}`}
                        >
                          {v.volume_ml ? `${v.volume_ml}ml` : "Tiêu chuẩn"}
                        </button>
                      ))}
                    </div>
                  </div>
                )}

                <p className="mt-8 text-4xl font-light tracking-wide">{variant ? formatVND(variant.sale_price) : "Liên hệ"}</p>

                <div className="mt-6 flex flex-wrap items-stretch gap-3">
                  <div className="flex min-h-14 items-center gap-1 rounded-full border border-white/20 px-2">
                    <button type="button" aria-label="Giảm số lượng" onClick={() => setQuantity((q) => Math.max(1, q - 1))} className="flex size-10 items-center justify-center rounded-full hover:bg-white/10"><Minus className="size-4" /></button>
                    <span className="min-w-8 text-center font-bold">{quantity}</span>
                    <button type="button" aria-label="Tăng số lượng" onClick={() => setQuantity((q) => Math.min(99, q + 1))} className="flex size-10 items-center justify-center rounded-full hover:bg-white/10"><Plus className="size-4" /></button>
                  </div>
                  <button
                    type="button"
                    disabled={!variant}
                    onClick={() => variant && addToCart(product, variant, quantity)}
                    className="btn-primary min-w-56 flex-1 disabled:opacity-40"
                  >
                    {added ? <Check className="size-5" aria-hidden /> : <ShoppingBag className="size-5" aria-hidden />}
                    {added ? "Đã thêm vào giỏ" : "Thêm vào giỏ"}
                  </button>
                </div>
                {added && (
                  <Link href="/" className="mt-4 inline-block text-sm font-semibold text-orange-300 underline-offset-4 hover:underline">
                    Về trang chủ để xem giỏ và đặt hàng →
                  </Link>
                )}

                <ul className="mt-10 grid gap-3 text-sm text-emerald-50/75 sm:grid-cols-2">
                  <li className="flex gap-3 rounded-2xl border border-white/10 bg-white/[0.03] p-5"><Truck className="size-5 shrink-0 text-orange-400" aria-hidden /> Free ship hỏa tốc 3km từ vòng xoay Tam Hiệp</li>
                  <li className="flex gap-3 rounded-2xl border border-white/10 bg-white/[0.03] p-5"><ShieldCheck className="size-5 shrink-0 text-orange-400" aria-hidden /> Xác nhận trước khi giao · Tuân thủ 18+</li>
                </ul>

                <div className="mt-10 space-y-4 border-t border-white/10 pt-8 text-sm leading-relaxed font-light text-emerald-50/70">
                  <p><strong className="font-semibold text-white">Cách thưởng thức:</strong> để chai trong tủ đông, rót shot lạnh -18°C, hoặc mix cùng Red Bull, soda chanh và đá.</p>
                  <p><strong className="font-semibold text-white">Bảo quản:</strong> đậy kín sau khi mở, tránh nắng gắt và nhiệt độ cao.</p>
                  <p><strong className="font-semibold text-white">Lưu ý:</strong> chỉ phục vụ khách từ 18 tuổi. Đã uống rượu bia thì không lái xe.</p>
                </div>
              </div>
            </div>

            {related.length > 0 && (
              <section className="mt-20">
                <h2 className="text-3xl font-extrabold tracking-tight uppercase">Sản phẩm liên quan</h2>
                <div className="mt-8 grid gap-6 sm:grid-cols-2 lg:grid-cols-4">
                  {related.map((p) => (
                    <ProductCard key={p.id} product={p} onAdd={(prod, v) => addToCart(prod, v, 1)} />
                  ))}
                </div>
              </section>
            )}
          </>
        )}
      </main>
      <Footer />
    </div>
  );
}
