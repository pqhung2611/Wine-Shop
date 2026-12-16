import { Leaf, ShieldCheck, Snowflake, Truck } from "lucide-react";
import Reveal from "@/components/common/Reveal";

const STATS = [
  { icon: Snowflake, value: "-18°C", label: "Nhiệt độ uống chuẩn ice-cold" },
  { icon: Leaf, value: "56", label: "Loại thảo mộc trong mỗi chai" },
  { icon: Truck, value: "3km", label: "Free ship hỏa tốc từ vòng xoay Tam Hiệp" },
  { icon: ShieldCheck, value: "18+", label: "Kiểm tra độ tuổi khi giao hàng" },
];

const MARQUEE = [
  "Fire in the HoLe",
  "Ice Cold -18°C",
  "56 Herbs",
  "Mua 1 chai tặng 1 ly shot thường",
  "Free ship hỏa tốc 3km từ vòng xoay Tam Hiệp",
  "18+ Only",
];

export default function TrustStrip() {
  return (
    <section aria-label="Điểm nổi bật" className="relative">
      <div className="overflow-hidden border-y-2 border-black bg-orange-500 py-2.5">
        <div className="marquee flex w-max items-center gap-8 pr-8 whitespace-nowrap">
          {[...MARQUEE, ...MARQUEE, ...MARQUEE, ...MARQUEE].map((t, i) => (
            <span
              key={i}
              className="flex items-center gap-8 text-sm font-black tracking-[0.2em] text-black uppercase italic"
            >
              {t} <span aria-hidden>✦</span>
            </span>
          ))}
        </div>
      </div>

      <div className="bg-[#04170d]">
        <div className="mx-auto grid max-w-7xl grid-cols-2 gap-px px-4 py-10 sm:px-6 lg:grid-cols-4 lg:px-8">
          {STATS.map((s, i) => (
            <Reveal key={s.label} delay={i * 0.08} className="px-4 py-3 text-center">
              <s.icon className="mx-auto size-7 text-orange-500" aria-hidden />
              <p className="mt-2 text-4xl font-black tracking-tight text-white italic">
                {s.value}
              </p>
              <p className="mx-auto mt-1 max-w-[13rem] text-sm text-emerald-100/65">{s.label}</p>
            </Reveal>
          ))}
        </div>
      </div>
    </section>
  );
}
