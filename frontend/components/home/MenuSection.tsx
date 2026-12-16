"use client";

import { useCallback, useEffect, useState } from "react";
import Image from "next/image";
import { ChevronLeft, ChevronRight, Expand, X } from "lucide-react";
import Reveal from "@/components/common/Reveal";

const MENUS = [
  {
    src: "/images/menu/menu-2.jpg",
    title: "Menu bán lẻ",
    caption: "Jägermeister · Accessories · Mix · Special · Combo",
    alt: "Bảng giá bán lẻ HoLe The Spirits: Jägermeister, phụ kiện, mix, special và combo",
  },
  {
    src: "/images/menu/menu-1.png",
    title: "Menu Gift Box",
    caption: "Gift Box 1 – 10 cho quà tặng",
    alt: "Bảng giá Gift Box 1 đến 10 của HoLe The Spirits",
  },
];

export default function MenuSection() {
  const [openIndex, setOpenIndex] = useState<number | null>(null);

  const close = useCallback(() => setOpenIndex(null), []);
  const step = useCallback(
    (dir: 1 | -1) =>
      setOpenIndex((i) =>
        i === null ? i : (i + dir + MENUS.length) % MENUS.length,
      ),
    [],
  );

  useEffect(() => {
    if (openIndex === null) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") close();
      if (e.key === "ArrowRight") step(1);
      if (e.key === "ArrowLeft") step(-1);
    };
    document.addEventListener("keydown", onKey);
    document.body.style.overflow = "hidden";
    return () => {
      document.removeEventListener("keydown", onKey);
      document.body.style.overflow = "";
    };
  }, [openIndex, close, step]);

  const current = openIndex !== null ? MENUS[openIndex] : null;

  return (
    <section id="menu" className="scroll-mt-20 bg-black">
      <div className="mx-auto max-w-7xl px-4 py-16 sm:px-6 lg:px-8 lg:py-20">
        <Reveal className="text-center">
          <p className="text-xs font-black tracking-[0.35em] text-orange-500 uppercase">
            Bảng giá chính thức
          </p>
          <h2 className="mt-3 text-4xl font-black tracking-tight text-white uppercase italic sm:text-5xl">
            Menu HoLe <span className="text-orange-500">The Spirits</span>
          </h2>
          <p className="mx-auto mt-3 max-w-xl text-emerald-100/70">
            Giá niêm yết rõ ràng theo menu của shop. Bấm vào ảnh để phóng to xem chi tiết.
          </p>
        </Reveal>

        <div className="mx-auto mt-12 grid max-w-4xl gap-6 sm:grid-cols-2">
          {MENUS.map((m, i) => (
            <Reveal key={m.src} delay={i * 0.1}>
              <figure>
                <button
                  type="button"
                  onClick={() => setOpenIndex(i)}
                  aria-label={`Phóng to ${m.title}`}
                  className="group relative block w-full overflow-hidden rounded-[1.75rem] border-2 border-emerald-400/20 transition hover:border-orange-500 focus-visible:ring-2 focus-visible:ring-orange-400 focus-visible:outline-none"
                >
                  <Image
                    src={m.src}
                    alt={m.alt}
                    width={1024}
                    height={1536}
                    sizes="(max-width: 640px) 100vw, 448px"
                    className="h-auto w-full transition duration-500 group-hover:scale-[1.02] motion-reduce:transition-none motion-reduce:group-hover:scale-100"
                  />
                  <span className="absolute right-4 bottom-4 inline-flex items-center gap-1.5 rounded-full bg-black/80 px-3.5 py-2 text-xs font-black tracking-wide text-orange-400 uppercase italic">
                    <Expand className="size-4" aria-hidden /> Phóng to
                  </span>
                </button>
                <figcaption className="mt-4 text-center">
                  <span className="block text-lg font-black tracking-tight text-white uppercase italic">
                    {m.title}
                  </span>
                  <span className="mt-0.5 block text-sm text-emerald-100/60">{m.caption}</span>
                </figcaption>
              </figure>
            </Reveal>
          ))}
        </div>
      </div>

      {current && (
        <div
          className="fixed inset-0 z-[95] flex items-center justify-center bg-black/92 p-4 backdrop-blur-sm"
          role="dialog"
          aria-modal="true"
          aria-label={current.title}
          onClick={close}
        >
          <button
            type="button"
            onClick={close}
            aria-label="Đóng ảnh menu"
            className="absolute top-4 right-4 z-10 flex size-12 items-center justify-center rounded-full bg-orange-500 text-black transition hover:bg-orange-400"
          >
            <X className="size-6" aria-hidden />
          </button>
          <button
            type="button"
            aria-label="Ảnh menu trước"
            onClick={(e) => {
              e.stopPropagation();
              step(-1);
            }}
            className="absolute left-3 z-10 flex size-12 items-center justify-center rounded-full border border-emerald-100/30 bg-black/70 text-white transition hover:border-orange-500 hover:text-orange-400 sm:left-6"
          >
            <ChevronLeft className="size-6" aria-hidden />
          </button>
          <button
            type="button"
            aria-label="Ảnh menu tiếp theo"
            onClick={(e) => {
              e.stopPropagation();
              step(1);
            }}
            className="absolute right-3 z-10 flex size-12 items-center justify-center rounded-full border border-emerald-100/30 bg-black/70 text-white transition hover:border-orange-500 hover:text-orange-400 sm:right-6"
          >
            <ChevronRight className="size-6" aria-hidden />
          </button>

          <figure
            className="max-h-full"
            onClick={(e) => e.stopPropagation()}
          >
            <Image
              src={current.src}
              alt={current.alt}
              width={1024}
              height={1536}
              sizes="100vw"
              className="mx-auto max-h-[88vh] w-auto rounded-2xl object-contain"
              priority
            />
            <figcaption className="mt-3 text-center text-sm font-bold text-emerald-100/80">
              {current.title} · {(openIndex ?? 0) + 1}/{MENUS.length}
            </figcaption>
          </figure>
        </div>
      )}
    </section>
  );
}
