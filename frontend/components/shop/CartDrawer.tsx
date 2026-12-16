"use client";

import { useEffect, useMemo, useState, type FormEvent } from "react";
import { CheckCircle2, CircleAlert, LoaderCircle, Minus, Plus, ShoppingBag, Trash2, X } from "lucide-react";
import { apiFetch, formatVND, type CartItem } from "@/lib/api";

type FormState = {
  customer_name: string;
  customer_phone: string;
  customer_email: string;
  shipping_address: string;
  customer_note: string;
  age_confirmed: boolean;
  website: string; // honeypot
};

const EMPTY: FormState = {
  customer_name: "",
  customer_phone: "",
  customer_email: "",
  shipping_address: "",
  customer_note: "",
  age_confirmed: false,
  website: "",
};

const inputCls =
  "mt-1.5 h-11 w-full rounded-xl border border-emerald-100/20 bg-[#06120b] px-3.5 text-emerald-50 placeholder:text-emerald-100/35 focus:border-orange-400 focus:outline-none aria-[invalid=true]:border-red-400";

export default function CartDrawer({
  open,
  items,
  onClose,
  onQuantity,
  onRemove,
  onClear,
}: {
  open: boolean;
  items: CartItem[];
  onClose: () => void;
  onQuantity: (variantId: number, quantity: number) => void;
  onRemove: (variantId: number) => void;
  onClear: () => void;
}) {
  const [form, setForm] = useState<FormState>(EMPTY);
  const [errors, setErrors] = useState<Partial<Record<keyof FormState, string>>>({});
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [orderNo, setOrderNo] = useState<string | null>(null);

  const total = useMemo(
    () => items.reduce((sum, i) => sum + i.unitPrice * i.quantity, 0),
    [items],
  );
  const hasSample = items.some((i) => i.isSample);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    document.addEventListener("keydown", onKey);
    document.body.style.overflow = "hidden";
    return () => {
      document.removeEventListener("keydown", onKey);
      document.body.style.overflow = "";
    };
  }, [open, onClose]);

  if (!open) return null;

  const set = <K extends keyof FormState>(key: K, value: FormState[K]) => {
    setForm((f) => ({ ...f, [key]: value }));
    setErrors((e) => ({ ...e, [key]: undefined }));
  };

  const validate = (): boolean => {
    const e: typeof errors = {};
    if (form.customer_name.trim().length < 2) e.customer_name = "Vui lòng nhập họ tên.";
    const digits = form.customer_phone.replace(/\D/g, "");
    if (!/^[0-9+().\s-]+$/.test(form.customer_phone) || digits.length < 9 || digits.length > 12)
      e.customer_phone = "Số điện thoại chưa hợp lệ (9–12 chữ số).";
    if (form.customer_email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(form.customer_email.trim()))
      e.customer_email = "Email chưa hợp lệ.";
    if (form.shipping_address.trim().length < 8)
      e.shipping_address = "Vui lòng nhập địa chỉ giao hàng đầy đủ.";
    if (!form.age_confirmed) e.age_confirmed = "Bạn cần xác nhận đã đủ 18 tuổi.";
    setErrors(e);
    return Object.keys(e).length === 0;
  };

  const submit = async (ev: FormEvent) => {
    ev.preventDefault();
    setSubmitError(null);
    if (items.length === 0) return;
    if (hasSample) {
      setSubmitError(
        "Giỏ hàng đang chứa sản phẩm theo menu mẫu. Vui lòng gọi/Zalo cho shop để đặt ngay, hoặc thử lại khi máy chủ kết nối.",
      );
      return;
    }
    if (!validate()) return;
    setSubmitting(true);
    try {
      const res = await apiFetch<{ order_no?: string; id?: number }>("/orders/", {
        method: "POST",
        body: JSON.stringify({
          customer_name: form.customer_name.trim(),
          customer_phone: form.customer_phone.trim(),
          ...(form.customer_email.trim()
            ? { customer_email: form.customer_email.trim() }
            : {}),
          shipping_address: form.shipping_address.trim(),
          ...(form.customer_note.trim()
            ? { customer_note: form.customer_note.trim() }
            : {}),
          age_confirmed: true,
          website: form.website,
          items: items.map((i) => ({
            product_variant_id: i.variantId,
            quantity: i.quantity,
          })),
        }),
      });
      setOrderNo(String(res.order_no ?? res.id ?? "—"));
      onClear();
      setForm(EMPTY);
    } catch (err) {
      setSubmitError(
        err instanceof Error ? err.message : "Đặt hàng thất bại, vui lòng thử lại.",
      );
    } finally {
      setSubmitting(false);
    }
  };

  const fieldError = (key: keyof FormState) =>
    errors[key] ? (
      <span className="mt-1 block text-xs text-red-300" role="alert">
        {errors[key]}
      </span>
    ) : null;

  return (
    <div className="fixed inset-0 z-[90]" role="dialog" aria-modal="true" aria-label="Giỏ hàng và đặt hàng">
      <button
        type="button"
        aria-label="Đóng giỏ hàng"
        onClick={onClose}
        className="absolute inset-0 bg-black/70 backdrop-blur-sm"
      />
      <aside className="absolute top-0 right-0 flex h-full w-full max-w-md flex-col bg-[#0b1f13] shadow-2xl">
        <div className="flex items-center justify-between border-b border-emerald-400/15 px-5 py-4">
          <h2 className="flex items-center gap-2 text-xl font-black tracking-tight uppercase italic text-orange-50">
            <ShoppingBag className="size-5 text-orange-400" aria-hidden /> Giỏ hàng
          </h2>
          <button
            type="button"
            onClick={onClose}
            aria-label="Đóng"
            className="rounded-full p-2 text-emerald-100/70 transition hover:bg-white/5 hover:text-white"
          >
            <X className="size-5" aria-hidden />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto px-5 py-5">
          {orderNo ? (
            <div className="py-10 text-center">
              <CheckCircle2 className="mx-auto size-16 text-emerald-400" aria-hidden />
              <h3 className="mt-5 text-2xl font-black tracking-tight uppercase italic text-orange-50">
                Đặt hàng thành công!
              </h3>
              <p className="mt-3 text-sm text-emerald-100/70">
                Mã đơn hàng của bạn là
              </p>
              <p className="mt-1 text-2xl font-bold tracking-wide text-orange-300">{orderNo}</p>
              <p className="mx-auto mt-4 max-w-xs text-sm leading-relaxed text-emerald-100/65">
                Nhân viên sẽ liên hệ xác nhận đơn và kiểm tra độ tuổi (18+) khi giao hàng.
              </p>
              <button
                type="button"
                onClick={() => {
                  setOrderNo(null);
                  onClose();
                }}
                className="mt-7 h-12 rounded-full bg-orange-500 px-6 font-semibold text-emerald-950 transition hover:bg-orange-400"
              >
                Tiếp tục mua sắm
              </button>
            </div>
          ) : items.length === 0 ? (
            <div className="py-16 text-center text-emerald-100/60">
              <ShoppingBag className="mx-auto size-12 text-emerald-100/30" aria-hidden />
              <p className="mt-4">Giỏ hàng đang trống.</p>
              <button
                type="button"
                onClick={onClose}
                className="mt-5 h-11 rounded-full bg-orange-500 px-5 font-semibold text-emerald-950 transition hover:bg-orange-400"
              >
                Xem sản phẩm
              </button>
            </div>
          ) : (
            <>
              <ul className="space-y-3">
                {items.map((i) => (
                  <li
                    key={i.variantId}
                    className="rounded-2xl border border-emerald-400/15 bg-[#06120b] p-4"
                  >
                    <div className="flex items-start justify-between gap-3">
                      <div className="min-w-0">
                        <p className="truncate font-semibold text-emerald-50">{i.productName}</p>
                        <p className="mt-0.5 text-xs text-emerald-100/55">
                          {i.volume_ml ? `${i.volume_ml} ml` : (i.sku ?? "")}
                          {i.isSample ? " · theo menu" : ""}
                        </p>
                        <p className="mt-1.5 text-sm font-bold text-orange-300">
                          {formatVND(i.unitPrice * i.quantity)}
                        </p>
                      </div>
                      <button
                        type="button"
                        onClick={() => onRemove(i.variantId)}
                        aria-label={`Xóa ${i.productName} khỏi giỏ`}
                        className="rounded-full p-1.5 text-emerald-100/50 transition hover:bg-white/5 hover:text-red-300"
                      >
                        <Trash2 className="size-4" aria-hidden />
                      </button>
                    </div>
                    <div className="mt-3 flex items-center gap-3">
                      <button
                        type="button"
                        aria-label="Giảm số lượng"
                        onClick={() => onQuantity(i.variantId, Math.max(1, i.quantity - 1))}
                        className="flex size-8 items-center justify-center rounded-full border border-emerald-100/20 text-emerald-50 hover:bg-white/5"
                      >
                        <Minus className="size-4" aria-hidden />
                      </button>
                      <span className="w-6 text-center font-semibold text-emerald-50">
                        {i.quantity}
                      </span>
                      <button
                        type="button"
                        aria-label="Tăng số lượng"
                        onClick={() => onQuantity(i.variantId, Math.min(99, i.quantity + 1))}
                        className="flex size-8 items-center justify-center rounded-full border border-emerald-100/20 text-emerald-50 hover:bg-white/5"
                      >
                        <Plus className="size-4" aria-hidden />
                      </button>
                      <span className="ml-auto text-xs text-emerald-100/50">
                        {formatVND(i.unitPrice)} / chai
                      </span>
                    </div>
                  </li>
                ))}
              </ul>

              <div className="mt-5 flex items-center justify-between border-t border-dashed border-emerald-100/20 pt-4">
                <span className="text-emerald-100/70">Tạm tính</span>
                <span className="text-xl font-bold text-orange-300">{formatVND(total)}</span>
              </div>
              <p className="mt-1 text-right text-xs text-emerald-100/45">
                Mua 1 chai bất kỳ tặng 1 ly shot thường. Free ship hỏa tốc bán kính 3km từ
                vòng xoay Tam Hiệp; ngoài khu vực, phí giao sẽ được xác nhận khi gọi lại.
              </p>

              <form onSubmit={submit} noValidate className="mt-7 space-y-4">
                <h3 className="text-lg font-black tracking-tight uppercase italic text-orange-50">Thông tin đặt hàng</h3>

                <label className="block text-sm font-medium text-emerald-100/80">
                  Họ tên *
                  <input
                    className={inputCls}
                    value={form.customer_name}
                    onChange={(e) => set("customer_name", e.target.value)}
                    placeholder="Nguyễn Văn A"
                    autoComplete="name"
                    aria-invalid={!!errors.customer_name}
                  />
                  {fieldError("customer_name")}
                </label>

                <label className="block text-sm font-medium text-emerald-100/80">
                  Số điện thoại *
                  <input
                    className={inputCls}
                    value={form.customer_phone}
                    onChange={(e) => set("customer_phone", e.target.value)}
                    placeholder="09xx xxx xxx"
                    autoComplete="tel"
                    inputMode="tel"
                    aria-invalid={!!errors.customer_phone}
                  />
                  {fieldError("customer_phone")}
                </label>

                <label className="block text-sm font-medium text-emerald-100/80">
                  Email (không bắt buộc)
                  <input
                    className={inputCls}
                    type="email"
                    value={form.customer_email}
                    onChange={(e) => set("customer_email", e.target.value)}
                    placeholder="ban@example.com"
                    autoComplete="email"
                    aria-invalid={!!errors.customer_email}
                  />
                  {fieldError("customer_email")}
                </label>

                <label className="block text-sm font-medium text-emerald-100/80">
                  Địa chỉ giao hàng *
                  <textarea
                    className={`${inputCls} h-auto py-3`}
                    rows={2}
                    value={form.shipping_address}
                    onChange={(e) => set("shipping_address", e.target.value)}
                    placeholder="Số nhà, đường, phường/xã, quận/huyện, tỉnh/thành"
                    autoComplete="street-address"
                    aria-invalid={!!errors.shipping_address}
                  />
                  {fieldError("shipping_address")}
                </label>

                <label className="block text-sm font-medium text-emerald-100/80">
                  Ghi chú (không bắt buộc)
                  <textarea
                    className={`${inputCls} h-auto py-3`}
                    rows={2}
                    value={form.customer_note}
                    onChange={(e) => set("customer_note", e.target.value)}
                    placeholder="Thời gian giao mong muốn…"
                  />
                </label>

                {/* Honeypot: hidden from humans, bots fill it in. */}
                <div className="absolute -left-[9999px] h-0 overflow-hidden" aria-hidden="true">
                  <label>
                    Website
                    <input
                      tabIndex={-1}
                      autoComplete="off"
                      value={form.website}
                      onChange={(e) => set("website", e.target.value)}
                    />
                  </label>
                </div>

                <label className="flex cursor-pointer items-start gap-3 text-sm text-emerald-100/80">
                  <input
                    type="checkbox"
                    checked={form.age_confirmed}
                    onChange={(e) => set("age_confirmed", e.target.checked)}
                    className="mt-0.5 size-5 shrink-0 accent-orange-500"
                    aria-invalid={!!errors.age_confirmed}
                  />
                  <span>
                    Tôi xác nhận đã đủ 18 tuổi và đồng ý xuất trình giấy tờ khi nhận hàng. *
                    {fieldError("age_confirmed")}
                  </span>
                </label>

                {hasSample && (
                  <p className="flex gap-2 rounded-xl border border-orange-400/35 bg-orange-400/10 px-3.5 py-3 text-sm text-orange-100">
                    <CircleAlert className="mt-0.5 size-4 shrink-0" aria-hidden />
                    Giỏ chứa sản phẩm theo menu mẫu — gọi/Zalo cho shop để đặt ngay.
                  </p>
                )}
                {submitError && (
                  <p
                    role="alert"
                    className="flex gap-2 rounded-xl border border-red-400/40 bg-red-400/10 px-3.5 py-3 text-sm text-red-200"
                  >
                    <CircleAlert className="mt-0.5 size-4 shrink-0" aria-hidden />
                    {submitError}
                  </p>
                )}

                <button
                  type="submit"
                  disabled={submitting}
                  className="flex h-12 w-full items-center justify-center gap-2 rounded-full bg-orange-500 font-semibold text-emerald-950 transition hover:bg-orange-400 disabled:cursor-not-allowed disabled:opacity-50"
                >
                  {submitting && <LoaderCircle className="size-5 animate-spin" aria-hidden />}
                  {submitting ? "Đang gửi đơn…" : `Đặt hàng · ${formatVND(total)}`}
                </button>
              </form>
            </>
          )}
        </div>
      </aside>
    </div>
  );
}
