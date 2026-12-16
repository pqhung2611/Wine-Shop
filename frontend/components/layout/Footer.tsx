import Link from "next/link";
import { Mail, MapPin, MessageCircle, Phone } from "lucide-react";
import StagMark from "@/components/common/StagMark";
import { CONTACT_PHONES, FREE_SHIP_NOTE, phoneHref, SLOGAN, ZALO_URL } from "@/lib/contact";

export default function Footer() {
  return (
    <footer id="lien-he" className="border-t-2 border-orange-500/50 bg-black">
      <div className="mx-auto grid max-w-7xl gap-10 px-4 py-14 sm:px-6 md:grid-cols-3 lg:px-8">
        <div>
          <div className="flex items-center gap-2.5">
            <StagMark className="size-11 text-orange-500" />
            <span className="leading-none">
              <span className="block text-xl font-black tracking-tight text-white uppercase italic">
                HoLe
              </span>
              <span className="mt-0.5 block text-[10px] font-black tracking-[0.32em] text-orange-500 uppercase">
                The Spirits
              </span>
            </span>
          </div>
          <p className="mt-4 max-w-sm text-sm leading-relaxed text-emerald-100/65">
            {SLOGAN}. Jägermeister lạnh sâu -18°C, {FREE_SHIP_NOTE.toLowerCase()}.
            Chỉ phục vụ khách hàng từ 18 tuổi trở lên.
          </p>
        </div>

        <div className="text-sm">
          <h3 className="font-black tracking-widest text-orange-500 uppercase italic">Liên hệ</h3>
          <ul className="mt-4 space-y-3 text-emerald-100/75">
            <li className="flex gap-2.5">
              <MapPin className="mt-0.5 size-4 shrink-0 text-orange-400" aria-hidden />
              Địa chỉ cửa hàng sẽ được cập nhật
            </li>
            {CONTACT_PHONES.map((phone) => (
              <li key={phone} className="flex gap-2.5">
                <Phone className="mt-0.5 size-4 shrink-0 text-orange-400" aria-hidden />
                <a href={phoneHref(phone)} className="font-bold text-orange-300 hover:underline">
                  {phone}
                </a>
              </li>
            ))}
            {ZALO_URL && (
              <li className="flex gap-2.5">
                <MessageCircle className="mt-0.5 size-4 shrink-0 text-orange-400" aria-hidden />
                <a
                  href={ZALO_URL}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="font-bold text-orange-300 hover:underline"
                >
                  Chat Zalo với shop
                </a>
              </li>
            )}
            <li className="flex gap-2.5">
              <Mail className="mt-0.5 size-4 shrink-0 text-orange-400" aria-hidden />
              Email sẽ được cập nhật
            </li>
          </ul>
        </div>

        <div className="text-sm">
          <h3 className="font-black tracking-widest text-orange-500 uppercase italic">Khám phá</h3>
          <ul className="mt-4 space-y-3 text-emerald-100/75">
            <li><a className="hover:text-orange-300" href="#best-seller">Best Seller</a></li>
            <li><a className="hover:text-orange-300" href="#san-pham">Sản phẩm khác</a></li>
            <li><a className="hover:text-orange-300" href="#faq">Câu hỏi thường gặp</a></li>
            <li><Link className="hover:text-orange-300" href="/admin/login">Đăng nhập quản trị</Link></li>
          </ul>
        </div>
      </div>
      <div className="border-t border-white/5 py-5 text-center text-xs text-emerald-100/45">
        © {new Date().getFullYear()} HoLe The Spirits · Fire in the HoLe · 18+ · Người dưới 18 tuổi
        không được uống rượu, bia. Đã uống rượu bia thì không lái xe.
      </div>
    </footer>
  );
}
