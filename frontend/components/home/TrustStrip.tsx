import { Leaf, ShieldCheck, Snowflake, Truck } from "lucide-react";
import Reveal from "@/components/common/Reveal";

const STATS = [
  { icon: Snowflake, value: "-18°C", label: "Nhiệt độ uống chuẩn ice-cold" },
  { icon: Leaf, value: "56", label: "Loại thảo mộc trong mỗi chai" },
  { icon: Truck, value: "3km", label: "Free ship hỏa tốc từ vòng xoay Tam Hiệp" },
  { icon: ShieldCheck, value: "18+", label: "Kiểm tra độ tuổi khi giao hàng" },
];

export default function TrustStrip() {
  return (
    <section aria-label="Điểm nổi bật" className="relative border-y border-white/8 bg-[#030d07]">
      <div className="mx-auto grid max-w-7xl grid-cols-2 lg:grid-cols-4">
        {STATS.map((s, i) => (
          <Reveal key={s.label} delay={i * 0.08} className="border-white/6 px-6 py-9 text-center odd:border-r lg:border-r lg:last:border-r-0">
            <s.icon className="mx-auto size-6 text-orange-400" strokeWidth={1.5} aria-hidden />
            <p className="mt-3 text-3xl font-light tracking-wide text-white sm:text-4xl">{s.value}</p>
            <p className="mx-auto mt-1.5 max-w-[13rem] text-[13px] leading-relaxed text-emerald-50/55">{s.label}</p>
          </Reveal>
        ))}
      </div>
    </section>
  );
}
