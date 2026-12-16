import { MapPin, MessageCircle, Navigation, Phone } from "lucide-react";
import { BrandMark } from "@/components/common/ProductVisual";
import { FACEBOOK_PAGES, FREE_SHIP_NOTE, phoneHref, SLOGAN, STORES, ZALO_URL } from "@/lib/contact";

export default function Footer() {
  return (
    <footer id="lien-he" className="border-t border-white/8 bg-black">
      <div className="mx-auto max-w-7xl px-4 py-16 sm:px-6 lg:px-8">
        <div className="grid gap-12 lg:grid-cols-[1fr_1.6fr]">
          <div>
            <div className="flex items-center gap-4">
              <BrandMark className="size-16" />
              <span className="leading-none">
                <span className="block text-2xl font-extrabold tracking-tight text-white uppercase">HoLe</span>
                <span className="mt-1 block text-[10px] font-semibold tracking-[0.42em] text-orange-400 uppercase">The Spirits</span>
              </span>
            </div>
            <p className="mt-6 max-w-sm text-sm leading-relaxed font-light text-emerald-50/65">
              {SLOGAN}. Jagermeister lạnh sâu -18°C, {FREE_SHIP_NOTE.toLowerCase()}.
              Chỉ phục vụ khách hàng từ 18 tuổi trở lên.
            </p>
            <div className="mt-7 flex items-center gap-3" aria-label="Mạng xã hội HoLe The Spirits">
              {FACEBOOK_PAGES.map((page) => (
                <a
                  key={page.url}
                  href={page.url}
                  target="_blank"
                  rel="noopener noreferrer"
                  aria-label={page.label}
                  title={page.label}
                  className="inline-flex size-12 shrink-0 items-center justify-center rounded-full border border-white/15 bg-white/[0.03] text-emerald-50 transition hover:-translate-y-0.5 hover:border-[#1877f2] hover:bg-[#1877f2] hover:text-white focus-visible:ring-2 focus-visible:ring-orange-300 focus-visible:outline-none motion-reduce:transition-none motion-reduce:hover:translate-y-0"
                >
                  <svg viewBox="0 0 24 24" className="size-6" fill="currentColor" aria-hidden="true" focusable="false">
                    <path d="M13.5 21v-7h2.4l.4-3h-2.8V9.1c0-.9.3-1.5 1.6-1.5h1.3V4.9c-.3 0-1.1-.1-2-.1-2 0-3.4 1.2-3.4 3.5V11H8.5v3H11v7h2.5Z" />
                  </svg>
                </a>
              ))}
              {ZALO_URL && (
                <a
                  href={ZALO_URL}
                  target="_blank"
                  rel="noopener noreferrer"
                  aria-label="Chat Zalo với HoLe The Spirits"
                  title="Chat Zalo với HoLe The Spirits"
                  className="inline-flex size-12 shrink-0 items-center justify-center rounded-full border border-white/15 bg-white/[0.03] text-emerald-50 transition hover:-translate-y-0.5 hover:border-[#0068ff] hover:bg-[#0068ff] hover:text-white focus-visible:ring-2 focus-visible:ring-orange-300 focus-visible:outline-none motion-reduce:transition-none motion-reduce:hover:translate-y-0"
                >
                  <MessageCircle className="size-6" aria-hidden />
                </a>
              )}
            </div>
            <nav aria-label="Khám phá" className="mt-9 flex flex-wrap gap-x-6 gap-y-2 text-sm text-emerald-50/65">
              <a className="transition hover:text-orange-300" href="#best-seller">Best Seller</a>
              <a className="transition hover:text-orange-300" href="#combo">Combo</a>
              <a className="transition hover:text-orange-300" href="#gift-box">Gift Box</a>
              <a className="transition hover:text-orange-300" href="#ruou-khac">Rượu khác</a>
              <a className="transition hover:text-orange-300" href="#faq">Câu hỏi thường gặp</a>
            </nav>
          </div>

          <div>
            <h3 className="text-[11px] font-semibold tracking-[0.42em] text-orange-400 uppercase">Hệ thống cửa hàng</h3>
            <ul className="mt-6 grid items-stretch gap-4 sm:grid-cols-3">
              {STORES.map((store) => (
                <li key={store.mapsUrl} className="flex h-full flex-col rounded-3xl border border-white/10 bg-white/[0.03] p-5">
                  <p className="flex min-h-[3.5rem] gap-2 leading-snug font-semibold text-white"><MapPin className="mt-0.5 size-4 shrink-0 text-orange-400" aria-hidden />{store.name}</p>
                  <p className="mt-2 min-h-10 text-sm leading-relaxed font-light text-emerald-50/60">{store.area}</p>
                  <a href={phoneHref(store.phone)} className="mt-auto flex items-center gap-2 pt-4 font-semibold text-orange-300 transition hover:text-orange-200">
                    <Phone className="size-4" aria-hidden /> {store.phone}
                  </a>
                  <a href={store.mapsUrl} target="_blank" rel="noopener noreferrer"
                    className="mt-3 inline-flex items-center gap-1.5 text-sm font-medium text-emerald-50/80 underline-offset-4 transition hover:text-orange-300 hover:underline">
                    <Navigation className="size-4" aria-hidden /> Chỉ đường
                  </a>
                </li>
              ))}
            </ul>
          </div>
        </div>
      </div>
      <div className="border-t border-white/6 py-6 text-center text-xs font-light text-emerald-50/45">
        © {new Date().getFullYear()} HoLe The Spirits · Hold The Spirit, Own The Night · 18+ · Người dưới 18 tuổi không được uống rượu, bia. Đã uống rượu bia thì không lái xe.
      </div>
    </footer>
  );
}
