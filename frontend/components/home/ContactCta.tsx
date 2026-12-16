import { Zap } from "lucide-react";
import Reveal from "@/components/common/Reveal";
import { QuickContactLinks } from "@/components/common/QuickContactButtons";
import StagMark from "@/components/common/StagMark";
import { CONTACT_PHONES, FREE_SHIP_NOTE, phoneHref } from "@/lib/contact";

export default function ContactCta() {
  return (
    <section className="relative overflow-hidden bg-[#04170d]">
      <div className="mx-auto max-w-7xl px-4 pb-20 sm:px-6 lg:px-8">
        <Reveal>
          <div className="relative overflow-hidden rounded-[2.5rem] border-2 border-orange-500/70 bg-gradient-to-br from-[#0a3d22] via-[#062b18] to-black px-6 py-14 text-center sm:px-12">
            <StagMark className="pointer-events-none absolute -top-8 -right-6 size-56 text-orange-500/15" />
            <p className="text-[11px] font-semibold tracking-[0.35em] text-sky-300 uppercase">
              Ice cold · -18°C · 56 herbs
            </p>
            <h2 className="mx-auto mt-4 max-w-2xl text-4xl font-extrabold tracking-tight text-white uppercase sm:text-5xl">
              Chai của bạn đang <span className="text-orange-500">chờ trong tủ đông</span>
            </h2>
            <p className="mx-auto mt-4 max-w-xl text-emerald-100/75">
              {FREE_SHIP_NOTE}. Đặt ngay trên trang hoặc liên hệ trực tiếp:
            </p>
            <div className="mx-auto mt-8 grid max-w-3xl grid-cols-1 gap-3 sm:grid-cols-[minmax(0,1fr)_minmax(0,2fr)]">
              <a href="#best-seller" className="btn-primary w-full">
                <Zap className="size-5 shrink-0" aria-hidden /> Đặt hàng ngay
              </a>
              <QuickContactLinks />
            </div>
            <p className="mt-6 flex flex-wrap justify-center gap-x-5 gap-y-2 text-base font-extrabold text-orange-300">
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
