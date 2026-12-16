"use client";

import { ShoppingBag, Snowflake } from "lucide-react";
import { BrandMark } from "@/components/common/ProductVisual";
import Navbar from "./Navbar";

export default function Header({
  cartCount,
  onCartOpen,
}: {
  cartCount: number;
  onCartOpen: () => void;
}) {
  return (
    <header className="sticky top-0 z-40 border-b border-white/8 bg-black/85 backdrop-blur">
      <div className="mx-auto flex h-16 max-w-7xl items-center justify-between gap-4 px-4 sm:px-6 lg:px-8">
        <a href="#trang-chu" className="flex items-center gap-2.5" aria-label="HoLe The Spirits">
          <BrandMark className="size-11" />
          <span className="leading-none">
            <span className="block text-xl font-extrabold tracking-tight text-white uppercase">
              HoLe
            </span>
            <span className="mt-0.5 block text-[10px] font-semibold tracking-[0.42em] text-orange-400 uppercase">
              The Spirits
            </span>
          </span>
          <span className="ml-1 hidden items-center gap-1 rounded-full bg-sky-300/15 px-2.5 py-1 text-[11px] font-extrabold text-sky-200 sm:inline-flex">
            <Snowflake className="size-3.5" aria-hidden /> -18°C
          </span>
        </a>

        <Navbar />

        <button
          type="button"
          onClick={onCartOpen}
          className="btn-primary btn-nav relative min-w-12 sm:min-w-40"
          aria-label={`Giỏ hàng, ${cartCount} sản phẩm`}
        >
          <ShoppingBag className="size-5 shrink-0" aria-hidden />
          <span className="hidden sm:inline">Giỏ hàng</span>
          {cartCount > 0 && (
            <span className="absolute -top-1.5 -right-1.5 flex size-6 items-center justify-center rounded-full bg-emerald-500 text-[11px] font-semibold text-black ring-2 ring-black">
              {cartCount}
            </span>
          )}
        </button>
      </div>
    </header>
  );
}
