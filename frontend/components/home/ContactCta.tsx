import { Zap } from "lucide-react";
import Reveal from "@/components/common/Reveal";
import { QuickContactLinks } from "@/components/common/QuickContactButtons";
import StagMark from "@/components/common/StagMark";
import { CONTACT_PHONES, FREE_SHIP_NOTE, phoneHref, PROMO_NOTE } from "@/lib/contact";

export default function ContactCta() {
  return (
    <section className="relative overflow-hidden bg-[#04170d]">
      <div className="mx-auto max-w-7xl px-4 pb-20 sm:px-6 lg:px-8">
        <Reveal>
          <div className="relative overflow-hidden rounded-[2.5rem] border-2 border-orange-500/70 bg-gradient-to-br from-[#0a3d22] via-[#062b18] to-black px-6 py-14 text-center sm:px-12">
            <StagMark className="pointer-events-none absolute -top-8 -right-6 size-56 text-orange-500/15" />
            <p className="text-xs font-black tracking-[0.35em] text-sky-300 uppercase">
              Ice cold · -18°C · 56 herbs
            </p>
            <h2 className="mx-auto mt-4 max-w-2xl text-4xl font-black tracking-tight text-white uppercase italic sm:text-5xl">
              Chai của bạn đang <span className="text-orange-500">chờ trong tủ đông</span>
            </h2>
            <p className="mx-auto mt-4 max-w-xl text-emerald-100/75">
              {PROMO_NOTE}. {FREE_SHIP_NOTE}. Đặt ngay trên trang hoặc liên hệ trực tiếp:
            </p>
            <div className="mt-8 flex flex-wrap items-center justify-center gap-3">
              <a
                href="#best-seller"
                className="inline-flex h-13 items-center gap-2 rounded-full bg-orange-500 px-8 py-3.5 text-base font-black tracking-wide text-black uppercase italic transition hover:bg-orange-400"
              >
                <Zap className="size-5" aria-hidden /> Đặt hàng ngay
              </a>
              <QuickContactLinks />
            </div>
            <p className="mt-6 flex flex-wrap justify-center gap-x-5 gap-y-2 text-base font-black text-orange-300">
              {CONTACT_PHONES.map((phone) => (
                <a key={phone} href={phoneHref(phone)} className="hover:text-orange-200 hover:underline">
                  {phone}
                </a>
              ))}
            </p>
          </div>
        </Reveal>
      </div>
    </section>
  );
}
