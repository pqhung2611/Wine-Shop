/**
 * Quick-contact channels. Defaults are the shop's real published numbers
 * (from its menu); env vars override them when set.
 */
export const ZALO_URL =
  process.env.NEXT_PUBLIC_ZALO_URL?.trim() || "https://zalo.me/0945814050";

const DEFAULT_PHONES = ["0945.814.050", "0962.894.967", "0343.497.924"];
const envPhone = process.env.NEXT_PUBLIC_CONTACT_PHONE?.trim();
export const CONTACT_PHONES: string[] = envPhone ? [envPhone] : DEFAULT_PHONES;
export const CONTACT_PHONE: string | null = CONTACT_PHONES[0] ?? null;
export const CONTACT_PHONE_HREF = CONTACT_PHONE
  ? `tel:${CONTACT_PHONE.replace(/[^\d+]/g, "")}`
  : null;
export const phoneHref = (phone: string) => `tel:${phone.replace(/[^\d+]/g, "")}`;
export const HAS_QUICK_CONTACT = Boolean(ZALO_URL || CONTACT_PHONE);

export const SLOGAN = "Hold The Spirit, Own The Night";
export const FREE_SHIP_NOTE =
  "Free ship hỏa tốc bán kính 3km từ vòng xoay Tam Hiệp";

export const FACEBOOK_PAGES = [
  { label: "Facebook HoLe The Spirits — trang chính", url: "https://www.facebook.com/profile.php?id=61572024935212" },
  { label: "Facebook HoLe The Spirits — trang dự phòng", url: "https://www.facebook.com/profile.php?id=61574648536788" },
];

/** 3 điểm bán, theo thứ tự 3 số điện thoại ở trên. */
export const STORES = [
  {
    name: "Rượu Jagermeister Biên Hòa — HoLe The Spirits",
    area: "Đường G, Khu phố Bình An, Phường Trấn Biên, Đồng Nai",
    phone: DEFAULT_PHONES[0],
    mapsUrl: "https://maps.app.goo.gl/4qvJEk5wNbLEs6546",
  },
  {
    name: "Shop rượu Jagermeister",
    area: "Khu phố 3, Phường Tam Hiệp, Đồng Nai",
    phone: DEFAULT_PHONES[1],
    mapsUrl: "https://maps.app.goo.gl/ASTGxdNzoQaJWmzUA",
  },
  {
    name: "HoLe The Spirits — Amata",
    area: "Khu phố 5, Phường Tam Hiệp, Đồng Nai",
    phone: DEFAULT_PHONES[2],
    mapsUrl: "https://maps.app.goo.gl/9irrLuT7F6Zhrvw26",
  },
];
