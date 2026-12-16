import { ThumbsUp, MapPin, MessageCircle, Navigation, Phone } from "lucide-react";
import { FACEBOOK_PAGES, FREE_SHIP_NOTE, phoneHref, SLOGAN, STORES, ZALO_URL } from "@/lib/contact";

export default function Footer() {
  return (
    <footer id="lien-he" className="border-t border-white/8 bg-black">
      <div className="mx-auto max-w-7xl px-4 py-16 sm:px-6 lg:px-8">
        <div className="grid gap-12 lg:grid-cols-[1fr_1.6fr]">
          <div>
            <div className="flex items-center gap-4">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src="/images/shop/logo.png" alt="Logo HoLe The Spirits" className="size-16 rounded-full bg-white object-cover" />
              <span className="leading-none">
                <span className="block text-2xl font-extrabold tracking-tight text-white uppercase">HoLe</span>
                <span className="mt-1 block text-[10px] font-semibold tracking-[0.42em] text-orange-400 uppercase">The Spirits</span>
              </span>
            </div>
            <p className="mt-6 max-w-sm text-sm leading-relaxed font-light text-emerald-50/65">
              {SLOGAN}. Jagermeister lạnh sâu -18°C, {FREE_SHIP_NOTE.toLowerCase()}.
              Chỉ phục vụ khách hàng từ 18 tuổi trở lên.
            </p>
            <div className="mt-7 flex flex-wrap gap-3">
              {FACEBOOK_PAGES.map((page, i) => (
                <a key={page.url} href={page.url} target="_blank" rel="noopener noreferrer" aria-label={page.label}
                  className="inline-flex items-center gap-2 rounded-full border border-white/15 px-4 py-2.5 text-sm font-medium text-emerald-50/85 transition hover:border-orange-500/60 hover:text-orange-300">
                  <ThumbsUp className="size-4" aria-hidden /> Facebook {i + 1}
                </a>
              ))}
              {ZALO_URL && (
                <a href={ZALO_URL} target="_blank" rel="noopener noreferrer"
                  className="inline-flex items-center gap-2 rounded-full border border-white/15 px-4 py-2.5 text-sm font-medium text-emerald-50/85 transition hover:border-orange-500/60 hover:text-orange-300">
                  <MessageCircle className="size-4" aria-hidden /> Chat Zalo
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
            <ul className="mt-6 grid gap-4 sm:grid-cols-3">
              {STORES.map((store) => (
                <li key={store.mapsUrl} className="rounded-3xl border border-white/10 bg-white/[0.03] p-5">
                  <p className="flex gap-2 font-semibold text-white"><MapPin className="mt-0.5 size-4 shrink-0 text-orange-400" aria-hidden />{store.name}</p>
                  <p className="mt-2 text-sm leading-relaxed font-light text-emerald-50/60">{store.area}</p>
                  <a href={phoneHref(store.phone)} className="mt-4 flex items-center gap-2 font-semibold text-orange-300 transition hover:text-orange-200">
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
        © {new Date().getFullYear()} HoLe The Spirits · Fire in the HoLe · 18+ · Người dưới 18 tuổi không được uống rượu, bia. Đã uống rượu bia thì không lái xe.
      </div>
    </footer>
  );
}
