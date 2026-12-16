import { Plus } from "lucide-react";
import Reveal from "@/components/common/Reveal";

const FAQS = [
  {
    q: "Jägermeister uống thế nào ngon nhất?",
    a: "Để nguyên chai trong tủ đông và uống lạnh ở khoảng -18°C, rót shot uống ngay. Vị 56 loại thảo mộc sẽ đậm và mượt nhất, hậu vị ấm kéo dài. Bạn cũng có thể pha với nước tăng lực, soda chanh hoặc đá viên lớn.",
  },
  {
    q: "Nên chọn chai 700ml, 1 lít hay combo?",
    a: "700ml hợp cho 1–2 người hoặc làm quà. Chai 1 lít hợp cho nhóm bạn. Combo 2 chai tiện khi bạn muốn luôn có một chai dự phòng lạnh sẵn trong tủ đông.",
  },
  {
    q: "Đặt hàng và thanh toán ra sao?",
    a: "Bạn đặt trực tiếp trên trang này (không cần thanh toán online), nhân viên sẽ gọi xác nhận đơn và thời gian giao. Bạn kiểm tra chai và thanh toán khi nhận hàng.",
  },
  {
    q: "Shop có kiểm tra độ tuổi không?",
    a: "Có. Sản phẩm chỉ bán cho người từ 18 tuổi trở lên. Khi giao hàng, nhân viên có thể yêu cầu xuất trình giấy tờ tùy thân để xác minh độ tuổi.",
  },
  {
    q: "Chai bị vỡ hoặc hỏng khi giao thì sao?",
    a: "Đừng nhận chai đã vỡ/hỏng và báo ngay cho nhân viên giao hàng hoặc liên hệ shop. Shop sẽ hỗ trợ đổi chai khác hoặc xử lý đơn theo tình trạng thực tế.",
  },
  {
    q: "Shop có giao hỏa tốc không? Phí ship thế nào?",
    a: "Free ship hỏa tốc trong bán kính 3km từ vòng xoay Tam Hiệp. Ngoài khu vực này, nhân viên sẽ xác nhận phí giao và thời gian khi gọi xác nhận đơn.",
  },
  {
    q: "Khuyến mãi tặng ly shot áp dụng ra sao?",
    a: "Mua 1 chai bất kỳ được tặng kèm 1 ly shot thường. Quà tặng được shop xác nhận kèm đơn hàng khi gọi điện cho bạn.",
  },
  {
    q: "Liên hệ nhanh với shop bằng cách nào?",
    a: "Gọi hoặc nhắn Zalo 0945.814.050, hoặc gọi 0962.894.967 / 0343.497.924 để được tư vấn và đặt hàng nhanh.",
  },
  {
    q: "Bảo quản chai sau khi mở nắp thế nào?",
    a: "Đậy kín nắp và để trong tủ đông hoặc nơi mát, tránh ánh nắng trực tiếp. Uống lạnh sâu không chỉ ngon hơn mà còn giữ hương thảo mộc ổn định.",
  },
];

export default function Faq() {
  return (
    <section id="faq" className="scroll-mt-20 bg-black">
      <div className="mx-auto max-w-4xl px-4 py-16 sm:px-6 lg:px-8 lg:py-20">
        <Reveal className="text-center">
          <p className="text-xs font-black tracking-[0.35em] text-orange-500 uppercase">
            Hỏi đáp
          </p>
          <h2 className="mt-3 text-4xl font-black tracking-tight text-white uppercase italic sm:text-5xl">
            Câu hỏi thường gặp
          </h2>
        </Reveal>

        <div className="mt-10 space-y-3">
          {FAQS.map((f, i) => (
            <Reveal key={f.q} delay={Math.min(i, 3) * 0.06}>
              <details className="group rounded-2xl border border-emerald-400/15 bg-[#062b18]/70 open:border-orange-500/60">
                <summary className="flex cursor-pointer list-none items-center justify-between gap-4 px-6 py-5 font-bold text-white marker:hidden [&::-webkit-details-marker]:hidden">
                  {f.q}
                  <Plus
                    className="size-5 shrink-0 text-orange-400 transition group-open:rotate-45 motion-reduce:transition-none"
                    aria-hidden
                  />
                </summary>
                <p className="px-6 pb-6 text-sm leading-relaxed text-emerald-100/70">{f.a}</p>
              </details>
            </Reveal>
          ))}
        </div>
      </div>
    </section>
  );
}
