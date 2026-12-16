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

export const SLOGAN = "Fire in the HoLe";
export const FREE_SHIP_NOTE =
  "Free ship hỏa tốc bán kính 3km từ vòng xoay Tam Hiệp";
export const PROMO_NOTE = "Mua 1 chai bất kỳ tặng 1 ly shot thường";
