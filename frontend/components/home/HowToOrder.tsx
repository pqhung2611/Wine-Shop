import { MousePointerClick, PhoneCall, Snowflake } from "lucide-react";
import Reveal from "@/components/common/Reveal";

const STEPS = [
  {
    icon: MousePointerClick,
    title: "Chọn chai & đặt hàng",
    desc: "Chọn 700ml, 1 lít hoặc combo, điền tên, số điện thoại và địa chỉ. Không cần thanh toán online.",
  },
  {
    icon: PhoneCall,
    title: "Shop gọi xác nhận",
    desc: "Nhân viên liên hệ xác nhận đơn, phí giao (nếu có) và hẹn thời gian giao phù hợp với bạn.",
  },
  {
    icon: Snowflake,
    title: "Nhận hàng & để tủ đông",
    desc: "Kiểm tra chai, xuất trình giấy tờ 18+, thanh toán khi nhận. Để tủ đông và thưởng thức ở -18°C.",
  },
];

export default function HowToOrder() {
  return (
    <section id="cach-dat" className="scroll-mt-20 bg-[#04170d]">
      <div className="mx-auto max-w-7xl px-4 py-16 sm:px-6 lg:px-8 lg:py-20">
        <Reveal className="text-center">
          <p className="text-xs font-black tracking-[0.35em] text-orange-500 uppercase">
            Đặt hàng trong 3 bước
          </p>
          <h2 className="mt-3 text-4xl font-black tracking-tight text-white uppercase italic sm:text-5xl">
            Đơn giản. Nhanh. Lạnh buốt.
          </h2>
        </Reveal>

        <ol className="relative mt-12 grid gap-8 md:grid-cols-3">
          <div
            aria-hidden
            className="absolute top-10 right-[16%] left-[16%] hidden border-t-2 border-dashed border-orange-500/40 md:block"
          />
          {STEPS.map((s, i) => (
            <Reveal key={s.title} delay={i * 0.12} className="relative text-center">
              <div className="relative mx-auto flex size-20 items-center justify-center rounded-full border-2 border-orange-500 bg-black">
                <s.icon className="size-9 text-orange-400" aria-hidden />
                <span className="absolute -top-2 -right-2 flex size-8 items-center justify-center rounded-full bg-orange-500 text-base font-black text-black italic">
                  {i + 1}
                </span>
              </div>
              <h3 className="mt-5 text-xl font-black tracking-tight text-white uppercase italic">
                {s.title}
              </h3>
              <p className="mx-auto mt-2 max-w-xs text-sm leading-relaxed text-emerald-100/65">
                {s.desc}
              </p>
            </Reveal>
          ))}
        </ol>

        <Reveal className="mt-12 text-center">
          <a
            href="#best-seller"
            className="inline-flex h-13 items-center rounded-full bg-orange-500 px-8 py-3.5 text-base font-black tracking-wide text-black uppercase italic transition hover:bg-orange-400"
          >
            Bắt đầu bước 1
          </a>
        </Reveal>
      </div>
    </section>
  );
}
