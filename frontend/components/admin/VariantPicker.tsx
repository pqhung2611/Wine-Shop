"use client";

/**
 * Search-and-pick one product variant from admin products (server search
 * ?q=&is_bundle=false, one bounded page at a time). Used for bundle
 * components and purchase lines.
 */

import { useEffect, useRef, useState } from "react";
import { LoaderCircle, Search, X } from "lucide-react";
import { apiFetch, formatVND, parsePaginated, toNumber } from "@/lib/api";
import { pick, textOf, type Row } from "@/lib/adminOps";
import { errorText, inputCls, is401 } from "./adminUi";

export type VariantOption = {
  variantId: number;
  label: string;
  price: number;
};

function optionsFromProducts(products: Row[]): VariantOption[] {
  const out: VariantOption[] = [];
  for (const p of products) {
    if (p.is_bundle === true) continue;
    const variants = Array.isArray(p.variants) ? (p.variants as Row[]) : [];
    for (const v of variants) {
      const id = toNumber(v.id);
      if (!id || v.is_active === false) continue;
      const volume = v.volume_ml ? ` ${textOf(v.volume_ml)}ml` : "";
      const sku = pick(v, ["sku"]) ? ` · ${textOf(v.sku)}` : "";
      out.push({
        variantId: id,
        label: `${textOf(p.name)}${volume}${sku}`,
        price: toNumber(v.sale_price),
      });
    }
  }
  return out;
}

export default function VariantPicker({
  value,
  label,
  onChange,
  onUnauthorized,
  placeholder = "Tìm sản phẩm / SKU để chọn biến thể…",
}: {
  value: string;
  label: string;
  onChange: (variantId: string, label: string) => void;
  onUnauthorized: () => void;
  placeholder?: string;
}) {
  const [query, setQuery] = useState("");
  const [options, setOptions] = useState<VariantOption[]>([]);
  const [open, setOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const boxRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    const t = window.setTimeout(() => {
      setLoading(true);
      const params = new URLSearchParams({
        page: "1",
        page_size: "20",
        is_bundle: "false",
        is_active: "true",
      });
      if (query.trim()) params.set("q", query.trim());
      apiFetch<unknown>(`/admin/products/?${params.toString()}`)
        .then((data) => {
          if (cancelled) return;
          setOptions(optionsFromProducts(parsePaginated<Row>(data).rows));
          setError(null);
          setLoading(false);
        })
        .catch((err: unknown) => {
          if (cancelled) return;
          if (is401(err)) return onUnauthorized();
          setError(errorText(err, "Không tìm được sản phẩm."));
          setLoading(false);
        });
    }, 300);
    return () => {
      cancelled = true;
      window.clearTimeout(t);
    };
  }, [open, query, onUnauthorized]);

  useEffect(() => {
    const onDocClick = (e: MouseEvent) => {
      if (boxRef.current && !boxRef.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("mousedown", onDocClick);
    return () => document.removeEventListener("mousedown", onDocClick);
  }, []);

  if (value) {
    return (
      <div className="flex h-11 items-center gap-2 rounded-xl border border-orange-500/40 bg-orange-500/10 px-3.5 text-sm text-emerald-50">
        <span className="min-w-0 flex-1 truncate" title={label}>
          {label || `Biến thể #${value}`}
        </span>
        <button
          type="button"
          aria-label="Bỏ chọn biến thể"
          onClick={() => onChange("", "")}
          className="flex size-8 shrink-0 items-center justify-center rounded-full hover:bg-white/10 hover:text-red-300"
        >
          <X className="size-4" aria-hidden />
        </button>
      </div>
    );
  }

  return (
    <div ref={boxRef} className="relative">
      <Search
        className="pointer-events-none absolute top-1/2 left-3.5 size-4 -translate-y-1/2 text-emerald-100/45"
        aria-hidden
      />
      <input
        value={query}
        onChange={(e) => {
          setQuery(e.target.value);
          setOpen(true);
        }}
        onFocus={() => setOpen(true)}
        placeholder={placeholder}
        className={`${inputCls} pl-10`}
      />
      {open && (
        <div className="absolute right-0 left-0 z-30 mt-2 max-h-72 overflow-y-auto rounded-2xl border border-emerald-400/20 bg-[#081a10] p-2 shadow-2xl shadow-black/60">
          {loading ? (
            <p className="flex items-center gap-2 px-3 py-3 text-sm text-emerald-100/65">
              <LoaderCircle className="size-4 animate-spin" aria-hidden /> Đang tìm…
            </p>
          ) : error ? (
            <p className="px-3 py-3 text-sm text-red-300">{error}</p>
          ) : options.length === 0 ? (
            <p className="px-3 py-3 text-sm text-emerald-100/60">
              Không thấy biến thể nào khớp. Thử từ khóa khác.
            </p>
          ) : (
            options.map((o) => (
              <button
                key={o.variantId}
                type="button"
                onClick={() => {
                  onChange(String(o.variantId), o.label);
                  setOpen(false);
                  setQuery("");
                }}
                className="flex w-full items-center justify-between gap-3 rounded-xl px-3 py-2.5 text-left text-sm text-emerald-50 transition hover:bg-white/5"
              >
                <span className="min-w-0 truncate">{o.label}</span>
                <span className="shrink-0 font-semibold text-orange-300">
                  {formatVND(o.price)}
                </span>
              </button>
            ))
          )}
        </div>
      )}
    </div>
  );
}
