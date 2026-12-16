"use client";

import { Leaf } from "lucide-react";

export default function Categories({
  categories,
  active,
  onSelect,
}: {
  categories: string[];
  active: string;
  onSelect: (category: string) => void;
}) {
  if (categories.length === 0) return null;
  const all = ["Tất cả", ...categories];
  return (
    <section id="danh-muc" className="scroll-mt-20 bg-[#04170d]"><div className="mx-auto max-w-7xl px-4 pt-14 sm:px-6 lg:px-8">
      <h2 className="text-3xl font-extrabold tracking-tight text-white uppercase">Danh mục</h2>
      <p className="mt-1 text-sm text-emerald-100/60">Chọn nhóm hương vị bạn yêu thích.</p>
      <div className="mt-6 grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5">
        {all.map((c) => {
          const isActive = active === c || (c === "Tất cả" && active === "");
          return (
            <button
              key={c}
              type="button"
              onClick={() => onSelect(c === "Tất cả" ? "" : c)}
              aria-pressed={isActive}
              className={`flex min-h-36 w-full flex-col rounded-2xl border p-5 text-left transition focus-visible:ring-2 focus-visible:ring-orange-300 focus-visible:outline-none ${
                isActive
                  ? "border-orange-400/70 bg-orange-400/15"
                  : "border-emerald-400/15 bg-[#0b1f13] hover:border-emerald-400/40 hover:bg-[#10291a]"
              }`}
            >
              <Leaf className={`size-6 ${isActive ? "text-orange-300" : "text-emerald-400"}`} aria-hidden />
              <span className="mt-3 line-clamp-2 block min-h-12 font-semibold leading-6 text-emerald-50">{c}</span>
            </button>
          );
        })}
      </div>
    </div>
    </section>
  );
}
