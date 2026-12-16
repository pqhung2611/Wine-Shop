"use client";

import { CircleAlert, RefreshCw, Search } from "lucide-react";
import ProductCard from "@/components/shop/ProductCard";
import { Skeleton } from "@/components/ui/skeleton";
import type { Product, ProductVariant } from "@/lib/api";

export default function Featured({
  id = "san-pham",
  eyebrow = "Ngoài best seller",
  title = "Sản phẩm khác",
  subtitle = "Thêm lựa chọn spirits cho tủ lạnh của bạn, ngoài chai Jagermeister chủ lực.",
  products,
  loading,
  isFallback,
  error,
  query,
  onQueryChange,
  onRetry,
  onAdd,
}: {
  id?: string;
  eyebrow?: string;
  title?: string;
  subtitle?: string;
  products: Product[];
  loading: boolean;
  isFallback: boolean;
  error: string | null;
  query: string;
  onQueryChange: (q: string) => void;
  onRetry: () => void;
  onAdd: (product: Product, variant: ProductVariant) => void;
}) {
  return (
    <section id={id} className="scroll-mt-20 bg-[#04170d]"><div className="mx-auto max-w-7xl px-4 py-16 sm:px-6 lg:px-8">
      <div className="flex flex-wrap items-end justify-between gap-5">
        <div>
          <p className="text-xs font-semibold tracking-[0.3em] text-orange-400 uppercase">
            {eyebrow}
          </p>
          <h2 className="mt-2 text-4xl font-extrabold tracking-tight text-white uppercase">{title}</h2>
          <p className="mt-2 max-w-lg text-sm font-light text-emerald-50/60">{subtitle}</p>
        </div>
        <label className="relative block w-full max-w-sm">
          <span className="sr-only">Tìm sản phẩm</span>
          <Search
            className="pointer-events-none absolute top-1/2 left-3.5 size-5 -translate-y-1/2 text-emerald-100/45"
            aria-hidden
          />
          <input
            value={query}
            onChange={(e) => onQueryChange(e.target.value)}
            placeholder="Tìm theo tên, thương hiệu…"
            className="h-12 w-full rounded-full border border-emerald-100/20 bg-[#0b1f13] pr-4 pl-11 text-emerald-50 placeholder:text-emerald-100/40 focus:border-orange-400 focus:outline-none"
          />
        </label>
      </div>

      {isFallback && !loading && (
        <div className="mt-7 flex flex-wrap items-center gap-3 rounded-2xl border border-orange-400/35 bg-orange-400/10 px-4 py-3 text-sm text-orange-100">
          <CircleAlert className="size-5 shrink-0 text-orange-300" aria-hidden />
          <p className="min-w-0 flex-1">
            Chưa kết nối được máy chủ đặt hàng{error ? ` (${error})` : ""}. Đang hiển thị{" "}
            <strong>menu của shop với giá niêm yết thật</strong> — đặt hàng online sẽ mở khi
            kết nối lại, hoặc gọi/Zalo cho shop để đặt ngay.
          </p>
          <button
            type="button"
            onClick={onRetry}
            className="inline-flex items-center gap-1.5 rounded-full border border-orange-300/50 px-3.5 py-1.5 font-semibold transition hover:bg-orange-400/15"
          >
            <RefreshCw className="size-4" aria-hidden /> Thử lại
          </button>
        </div>
      )}

      {loading ? (
        <div className="mt-9 grid gap-6 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4" aria-label="Đang tải sản phẩm">
          {Array.from({ length: 8 }).map((_, i) => (
            <div key={i} className="overflow-hidden rounded-3xl border border-emerald-400/10 bg-[#0b1f13]">
              <Skeleton className="h-60 w-full rounded-none bg-emerald-100/10" />
              <div className="space-y-3 p-5">
                <Skeleton className="h-4 w-1/3 bg-emerald-100/10" />
                <Skeleton className="h-6 w-3/4 bg-emerald-100/10" />
                <Skeleton className="h-10 w-full bg-emerald-100/10" />
              </div>
            </div>
          ))}
        </div>
      ) : products.length === 0 ? (
        <p className="mt-12 rounded-3xl border border-dashed border-emerald-100/20 py-16 text-center text-emerald-100/60">
          Không tìm thấy sản phẩm phù hợp. Thử từ khóa hoặc danh mục khác nhé.
        </p>
      ) : (
        <div className="mt-9 grid gap-6 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
          {products.map((p) => (
            <ProductCard key={p.id} product={p} onAdd={onAdd} />
          ))}
        </div>
      )}
    </div>
    </section>
  );
}
