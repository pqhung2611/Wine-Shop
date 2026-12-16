import { Gift, PhoneCall, ShieldCheck, Truck } from "lucide-react";
import Reveal from "@/components/common/Reveal";
import StagMark from "@/components/common/StagMark";

const REASONS = [
  {
    icon: Truck,
    title: "Free ship hỏa tốc 3km",
    desc: "Miễn phí giao hỏa tốc trong bán kính 3km từ vòng xoay Tam Hiệp — chai lạnh tới tận giường.",
  },
  {
    icon: Gift,
    title: "Tặng ly shot thường",
    desc: "Mua 1 chai bất kỳ tặng kèm 1 ly shot thường, đủ bộ để uống lạnh -18°C ngay tại nhà.",
  },
  {
    icon: PhoneCall,
    title: "Xác nhận trước khi giao",
    desc: "Nhân viên gọi xác nhận đơn, địa chỉ và thời gian giao — không giao bất ngờ, không chờ đợi mơ hồ.",
  },
  {
    icon: ShieldCheck,
    title: "Tuân thủ 18+",
    desc: "Người dưới 18 tuổi không được uống rượu, bia. Đã uống rượu bia thì không lái xe.",
  },
];

export default function WhyChoose() {
  return (
    <section id="vi-sao" className="relative scroll-mt-20 overflow-hidden bg-black">
      <StagMark className="pointer-events-none absolute -bottom-16 -left-10 size-96 text-emerald-400/10" />
      <div className="relative mx-auto max-w-7xl px-4 py-16 sm:px-6 lg:px-8 lg:py-20">
        <Reveal className="text-center">
          <p className="text-xs font-black tracking-[0.35em] text-orange-500 uppercase">
            Vì sao chọn HoLe
          </p>
          <h2 className="mt-3 text-4xl font-black tracking-tight text-white uppercase italic sm:text-5xl">
            Mua spirits, <span className="text-orange-500">yên tâm</span> từng chai
          </h2>
        </Reveal>

        <div className="mt-12 grid gap-5 sm:grid-cols-2 lg:grid-cols-4">
          {REASONS.map((r, i) => (
            <Reveal key={r.title} delay={i * 0.08}>
              <article className="h-full rounded-[1.75rem] border border-emerald-400/15 bg-[#062b18]/80 p-6">
                <r.icon className="size-9 text-orange-500" aria-hidden />
                <h3 className="mt-4 text-lg font-black tracking-tight text-white uppercase italic">
                  {r.title}
                </h3>
                <p className="mt-2 text-sm leading-relaxed text-emerald-100/65">{r.desc}</p>
              </article>
            </Reveal>
          ))}
        </div>
      </div>
    </section>
  );
}
