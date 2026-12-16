import { ArrowRight, Gift, Martini, Snowflake, Users } from "lucide-react";
import Reveal from "@/components/common/Reveal";

const NEEDS = [
  {
    icon: Snowflake,
    title: "Đêm lạnh, shot lạnh",
    desc: "Để chai trong tủ đông, rót shot ở -18°C — cách uống chuẩn nhất, vị thảo mộc bùng nổ mà không gắt.",
    recommend: "Gợi ý: chai 700ml",
  },
  {
    icon: Users,
    title: "Tiệc cùng hội bạn",
    desc: "Đông người thì chai lớn mới đủ đô. Combo sẵn sàng cho cả buổi tối không bị ngắt quãng.",
    recommend: "Gợi ý: chai 1 lít / combo",
  },
  {
    icon: Gift,
    title: "Tặng người mê rượu",
    desc: "Chai thảo mộc cá tính cho người thích vị đậm. Ghi lời chúc vào ghi chú đơn, shop hỗ trợ gửi kèm.",
    recommend: "Gợi ý: chai 700ml",
  },
  {
    icon: Martini,
    title: "Pha chế tại nhà",
    desc: "Mix với nước tăng lực, soda chanh hoặc làm nền cocktail thảo mộc — một chai, nhiều cách chơi.",
    recommend: "Gợi ý: combo 2 chai",
  },
];

export default function ShopByNeed() {
  return (
    <section id="nhu-cau" className="scroll-mt-20 bg-[#04170d]">
      <div className="mx-auto max-w-7xl px-4 py-16 sm:px-6 lg:px-8 lg:py-20">
        <Reveal>
          <p className="text-[11px] font-semibold tracking-[0.42em] text-orange-400 uppercase">
            Mua theo nhu cầu
          </p>
          <h2 className="mt-3 max-w-2xl text-4xl font-extrabold tracking-tight text-white uppercase sm:text-5xl">
            Tối nay bạn uống kiểu gì?
          </h2>
        </Reveal>

        <div className="mt-10 grid gap-5 sm:grid-cols-2 lg:grid-cols-4">
          {NEEDS.map((n, i) => (
            <Reveal key={n.title} delay={i * 0.08}>
              <a
                href="#best-seller"
                className="group flex h-full flex-col rounded-[1.75rem] border border-emerald-400/15 bg-black/50 p-6 transition hover:-translate-y-1 hover:border-orange-500/70 motion-reduce:transition-none motion-reduce:hover:translate-y-0"
              >
                <span className="flex size-13 items-center justify-center rounded-2xl bg-orange-500/15 p-3 text-orange-400 transition group-hover:bg-orange-500 group-hover:text-black">
                  <n.icon className="size-7" aria-hidden />
                </span>
                <h3 className="mt-5 truncate text-lg font-extrabold tracking-tight whitespace-nowrap text-white uppercase">
                  {n.title}
                </h3>
                <p className="mt-3 flex-1 text-sm leading-relaxed text-emerald-100/65">{n.desc}</p>
                <p className="mt-5 text-sm font-bold text-orange-400">{n.recommend}</p>
                <span className="mt-3 inline-flex items-center gap-1.5 text-sm font-semibold text-emerald-100/80 group-hover:text-orange-300">
                  Chọn ngay <ArrowRight className="size-4 transition group-hover:translate-x-1 motion-reduce:transition-none" aria-hidden />
                </span>
              </a>
            </Reveal>
          ))}
        </div>
      </div>
    </section>
  );
}
