"use client";

import { ShoppingBag, Snowflake } from "lucide-react";
import StagMark from "@/components/common/StagMark";
import { CONTACT_PHONE, CONTACT_PHONE_HREF } from "@/lib/contact";
import Navbar from "./Navbar";

export default function Header({
  cartCount,
  onCartOpen,
}: {
  cartCount: number;
  onCartOpen: () => void;
}) {
  return (
    <header className="sticky top-0 z-40 border-b-2 border-orange-500/60 bg-black/92 backdrop-blur">
      <div className="mx-auto flex h-16 max-w-7xl items-center justify-between gap-4 px-4 sm:px-6 lg:px-8">
        <a href="#trang-chu" className="flex items-center gap-2.5" aria-label="HoLe The Spirits">
          <StagMark className="size-10 text-orange-500" />
          <span className="leading-none">
            <span className="block text-xl font-black tracking-tight text-white uppercase italic">
              HoLe
            </span>
            <span className="mt-0.5 block text-[10px] font-black tracking-[0.32em] text-orange-500 uppercase">
              The Spirits
            </span>
          </span>
          <span className="ml-1 hidden items-center gap-1 rounded-full bg-sky-300/15 px-2.5 py-1 text-[11px] font-black text-sky-200 sm:inline-flex">
            <Snowflake className="size-3.5" aria-hidden /> -18°C
          </span>
        </a>

        <Navbar />

        <div className="flex items-center gap-3">
          {CONTACT_PHONE && CONTACT_PHONE_HREF && (
            <a
              href={CONTACT_PHONE_HREF}
              className="hidden text-sm font-black tracking-wide text-orange-400 italic hover:text-orange-300 xl:block"
            >
              {CONTACT_PHONE}
            </a>
          )}
          <button
            type="button"
            onClick={onCartOpen}
            className="relative inline-flex h-11 items-center gap-2 rounded-full bg-orange-500 px-4 font-black tracking-wide text-black uppercase italic transition hover:bg-orange-400 focus-visible:ring-2 focus-visible:ring-orange-300 focus-visible:outline-none"
            aria-label={`Giỏ hàng, ${cartCount} sản phẩm`}
          >
            <ShoppingBag className="size-5" aria-hidden />
            <span className="hidden sm:inline">Giỏ hàng</span>
            {cartCount > 0 && (
              <span className="absolute -top-1.5 -right-1.5 flex size-6 items-center justify-center rounded-full bg-emerald-500 text-xs font-black text-black ring-2 ring-black">
                {cartCount}
              </span>
            )}
          </button>
        </div>
      </div>
    </header>
  );
}
