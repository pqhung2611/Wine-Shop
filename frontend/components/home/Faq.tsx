import { Plus } from "lucide-react";
import Reveal from "@/components/common/Reveal";


const FAQS = [
  {
    q: "Jagermeister là gì? Có nguồn gốc từ đâu?",
    a: "Jagermeister là dòng rượu mùi thảo mộc nổi tiếng có nguồn gốc từ Đức, được sản xuất từ công thức kết hợp 56 loại thảo mộc, rễ cây, trái cây và gia vị. Sản phẩm có hương vị đặc trưng, cân bằng giữa vị thảo mộc, ngọt nhẹ và đắng dịu."
  },
  {
    q: "Jagermeister có những dung tích nào?",
    a: "HoLe The Spirits hiện cung cấp các dung tích 20ml, 200ml, 700ml và 1000ml. Tùy theo nhu cầu sử dụng, khách hàng có thể lựa chọn chai đơn, combo kèm phụ kiện hoặc đặt số lượng nhiều."
  },
  {
    q: "Jagermeister uống như thế nào?",
    a: "Jagermeister có thể thưởng thức nguyên chất, ướp lạnh hoặc sử dụng làm nguyên liệu pha chế cocktail. Một cách thưởng thức phổ biến là làm lạnh chai trước khi rót ra ly shot. Ngoài ra, bạn có thể kết hợp cùng Soda, Redbull hoặc các nguyên liệu pha chế phù hợp."
  },
  {
    q: "Jagermeister có phải hàng chính hãng không?",
    a: "HoLe The Spirits ưu tiên nguồn hàng có xuất xứ rõ ràng. Khách hàng có thể kiểm tra bao bì, tem nhãn, seal niêm phong, thông tin nhà sản xuất và chứng từ liên quan. Nếu cần xác minh thêm thông tin sản phẩm, vui lòng liên hệ shop để được hỗ trợ."
  },
  {
    q: "Làm sao để đặt hàng tại HoLe The Spirits?",
    a: "Bạn có thể đặt hàng trực tiếp trên website bằng cách chọn sản phẩm, dung tích và số lượng mong muốn. Sau khi tiếp nhận đơn, nhân viên HoLe sẽ liên hệ xác nhận thông tin, địa chỉ giao hàng và thời gian giao nhận dự kiến."
  },
  {
    q: "Shop có hỗ trợ thanh toán khi nhận hàng (COD) không?",
    a: "Có. HoLe hỗ trợ thanh toán khi nhận hàng đối với các đơn hàng và khu vực giao hàng phù hợp. Nhân viên sẽ xác nhận phương thức thanh toán cụ thể khi tiếp nhận đơn."
  },
  {
    q: "HoLe có giao hàng hỏa tốc tại Biên Hòa không?",
    a: "Có. Shop hỗ trợ giao hàng nhanh tại Biên Hòa. Miễn phí giao hàng trong bán kính 3km từ vòng xoay Tam Hiệp theo chính sách hiện hành. Với các khu vực ngoài phạm vi này, phí vận chuyển và thời gian giao sẽ được thông báo trước khi xác nhận đơn."
  },
  {
    q: "Shop có giao hàng đến các tỉnh thành khác không?",
    a: "Có. HoLe hỗ trợ gửi hàng đến các tỉnh thành khác thông qua đơn vị vận chuyển phù hợp. Phí giao hàng, thời gian dự kiến và phương thức thanh toán sẽ được nhân viên thông báo trước khi xác nhận đơn."
  },
  {
    q: "Mua số lượng lớn có được giá sỉ không?",
    a: "Có. HoLe có chính sách giá sỉ dành cho khách hàng đặt số lượng lớn, với các mức giá theo số lượng đơn hàng. Vui lòng liên hệ trực tiếp để nhận bảng giá sỉ và tư vấn chi tiết."
  },
  {
    q: "Mua Jagermeister có được tặng ly shot không?",
    a: "HoLe có chương trình quà tặng kèm theo từng thời điểm và sản phẩm áp dụng. Chính sách quà tặng sẽ được xác nhận cụ thể khi khách hàng đặt hàng."
  },
  {
    q: "Chai rượu bị vỡ hoặc hư hỏng trong quá trình vận chuyển thì sao?",
    a: "Nếu sản phẩm có dấu hiệu vỡ, rò rỉ hoặc hư hỏng khi nhận hàng, vui lòng chụp ảnh hoặc quay video tình trạng kiện hàng và liên hệ shop ngay để được kiểm tra, hỗ trợ xử lý theo chính sách đổi trả."
  },
  {
    q: "Cách bảo quản Jagermeister sau khi mở nắp?",
    a: "Sau khi mở nắp, hãy đậy kín chai, bảo quản ở nơi mát, tránh ánh nắng trực tiếp và nhiệt độ cao. Bạn cũng có thể làm lạnh chai trước khi thưởng thức theo sở thích."
  },
  {
    q: "HoLe có bán rượu cho người dưới 18 tuổi không?",
    a: "Không. HoLe The Spirits chỉ kinh doanh và cung cấp đồ uống có cồn cho người từ đủ 18 tuổi trở lên. Shop có quyền yêu cầu xác minh độ tuổi khi tiếp nhận hoặc giao hàng."
  },
  {
    q: "Làm thế nào để liên hệ HoLe The Spirits?",
    a: "Bạn có thể liên hệ HoLe qua các số điện thoại 0945.814.050, 0962.894.967 hoặc 0343.497.924. Ngoài ra, khách hàng có thể nhắn tin qua Facebook, Instagram hoặc TikTok chính thức của HoLe để được hỗ trợ."
  }
];

export default function Faq() {
  return (
    <section id="faq" className="scroll-mt-20 bg-black">
      <div className="mx-auto max-w-6xl px-4 py-14 sm:px-6 lg:px-8 lg:py-20">
        <Reveal className="text-center">
          <p className="text-[11px] font-semibold tracking-[0.42em] text-orange-400 uppercase">
            Hỏi đáp
          </p>
          <h2 className="mt-3 text-4xl font-extrabold tracking-tight text-white uppercase sm:text-5xl">
            Câu hỏi thường gặp
          </h2>
        </Reveal>

        <div className="mt-10 grid items-start gap-3 md:grid-cols-2">
          {FAQS.map((f, i) => (
            <Reveal key={f.q} delay={Math.min(i, 3) * 0.06}>
              <details className="group rounded-2xl border border-emerald-400/15 bg-[#062b18]/70 open:border-orange-500/60">
                <summary className="flex cursor-pointer list-none items-center justify-between gap-4 px-5 py-4 text-[15px] font-bold text-white marker:hidden [&::-webkit-details-marker]:hidden">
                  {f.q}
                  <Plus
                    className="size-5 shrink-0 text-orange-400 transition group-open:rotate-45 motion-reduce:transition-none"
                    aria-hidden
                  />
                </summary>
                <p className="px-5 pb-5 text-sm leading-relaxed text-emerald-100/70">{f.a}</p>
              </details>
            </Reveal>
          ))}
        </div>
      </div>
    </section>
  );
}
