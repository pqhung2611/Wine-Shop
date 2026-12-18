"use client";

/**
 * Toast dùng chung cho admin (thành công / lỗi / thông tin) + xóa có
 * hoàn tác. Không cần context: các hàm toast* phát sự kiện qua một
 * emitter module-level, <AdminToaster/> gắn một lần ở trang admin.
 *
 * deleteWithUndo: backend xóa mềm (soft-delete) nhưng chưa có API
 * restore, nên UI ẩn dòng ngay, hiện toast "Hoàn tác" trong vài giây
 * và CHỈ gọi DELETE thật khi hết thời gian chờ. Bấm Hoàn tác = hủy
 * lệnh xóa, khôi phục dòng. Timer nằm ở module nên chuyển tab admin
 * vẫn chạy tiếp; đóng hẳn tab trình duyệt trong lúc chờ thì lệnh xóa
 * không được gửi (dữ liệu còn nguyên — an toàn hơn xóa nhầm).
 */

import { useEffect, useState } from "react";
import { CheckCircle2, CircleAlert, Info, Trash2, Undo2, X } from "lucide-react";
import { errorText } from "./adminUi";

export type ToastKind = "success" | "error" | "info" | "undo";

type ToastItem = {
  id: number;
  kind: ToastKind;
  message: string;
  durationMs: number;
  actionLabel?: string;
  onAction?: () => void;
};

type Listener = (toast: ToastItem) => void;

const listeners = new Set<Listener>();
let nextId = 1;

function emit(toast: Omit<ToastItem, "id">): number {
  const item = { ...toast, id: nextId++ };
  listeners.forEach((fn) => fn(item));
  return item.id;
}

export function toastSuccess(message: string): void {
  emit({ kind: "success", message, durationMs: 4000 });
}

export function toastError(message: string): void {
  emit({ kind: "error", message, durationMs: 6500 });
}

export function toastInfo(message: string): void {
  emit({ kind: "info", message, durationMs: 4000 });
}

export const DELETE_UNDO_MS = 6000;

/**
 * Xóa có hoàn tác: gọi sau khi đã ẩn dòng khỏi UI (optimistic).
 * - Hoàn tác trong `delayMs`: onUndone() khôi phục dòng, không gọi API.
 * - Hết giờ: perform() gọi DELETE thật; xong -> onDone() (làm mới list),
 *   lỗi -> toast lỗi + onError(err) để khôi phục dòng.
 */
export function deleteWithUndo(opts: {
  /** Ví dụ: `Đã xóa sản phẩm “Jagermeister 700ml”.` */
  message: string;
  perform: () => Promise<unknown>;
  onUndone?: () => void;
  onDone?: () => void | Promise<void>;
  onError?: (err: unknown) => void;
  delayMs?: number;
}): void {
  const delayMs = opts.delayMs ?? DELETE_UNDO_MS;
  let settled = false;
  const timer = window.setTimeout(() => {
    if (settled) return;
    settled = true;
    opts
      .perform()
      .then(() => opts.onDone?.())
      .catch((err: unknown) => {
        toastError(errorText(err, "Xóa thất bại, đã khôi phục dòng vừa xóa."));
        opts.onError?.(err);
      });
  }, delayMs);

  emit({
    kind: "undo",
    message: opts.message,
    durationMs: delayMs,
    actionLabel: "Hoàn tác",
    onAction: () => {
      if (settled) return;
      settled = true;
      window.clearTimeout(timer);
      opts.onUndone?.();
      toastInfo("Đã hoàn tác thao tác xóa.");
    },
  });
}

const KIND_STYLE: Record<
  ToastKind,
  { icon: typeof Info; iconCls: string; borderCls: string; barCls: string }
> = {
  success: {
    icon: CheckCircle2,
    iconCls: "text-emerald-300",
    borderCls: "border-emerald-400/40",
    barCls: "bg-emerald-400",
  },
  error: {
    icon: CircleAlert,
    iconCls: "text-red-300",
    borderCls: "border-red-400/50",
    barCls: "bg-red-400",
  },
  info: {
    icon: Info,
    iconCls: "text-sky-300",
    borderCls: "border-sky-400/40",
    barCls: "bg-sky-400",
  },
  undo: {
    icon: Trash2,
    iconCls: "text-orange-300",
    borderCls: "border-orange-500/50",
    barCls: "bg-orange-500",
  },
};

function ToastCard({
  toast,
  onDismiss,
}: {
  toast: ToastItem;
  onDismiss: (id: number) => void;
}) {
  const style = KIND_STYLE[toast.kind];
  useEffect(() => {
    const t = window.setTimeout(() => onDismiss(toast.id), toast.durationMs);
    return () => window.clearTimeout(t);
  }, [toast.id, toast.durationMs, onDismiss]);

  return (
    <div
      role={toast.kind === "error" ? "alert" : "status"}
      className={`pointer-events-auto relative overflow-hidden rounded-2xl border ${style.borderCls} bg-[#0b1f13] shadow-2xl shadow-black/60`}
    >
      <div className="flex items-start gap-3 px-4 py-3.5">
        <style.icon className={`mt-0.5 size-5 shrink-0 ${style.iconCls}`} aria-hidden />
        <p className="min-w-0 flex-1 text-left text-sm leading-relaxed break-words text-emerald-50">
          {toast.message}
        </p>
        {toast.actionLabel && toast.onAction && (
          <button
            type="button"
            onClick={() => {
              toast.onAction?.();
              onDismiss(toast.id);
            }}
            className="inline-flex h-10 shrink-0 items-center justify-center gap-1.5 rounded-full bg-orange-500 px-4 text-sm font-bold whitespace-nowrap text-emerald-950 transition hover:bg-orange-400"
          >
            <Undo2 className="size-4" aria-hidden /> {toast.actionLabel}
          </button>
        )}
        <button
          type="button"
          aria-label="Đóng thông báo"
          onClick={() => onDismiss(toast.id)}
          className="flex size-10 shrink-0 items-center justify-center rounded-full text-emerald-100/60 transition hover:bg-white/5 hover:text-white"
        >
          <X className="size-4" aria-hidden />
        </button>
      </div>
      {/* Thanh đếm ngược thời gian chờ (nhất là cửa sổ hoàn tác). */}
      <div
        aria-hidden
        className={`toast-countdown absolute bottom-0 left-0 h-1 ${style.barCls}`}
        style={{ animationDuration: `${toast.durationMs}ms` }}
      />
      <style>{`@keyframes toast-countdown{from{width:100%}to{width:0%}}.toast-countdown{animation-name:toast-countdown;animation-timing-function:linear;animation-fill-mode:forwards}`}</style>
    </div>
  );
}

/** Gắn một lần ở trang admin; mobile full-width dưới cùng, desktop góc phải. */
export default function AdminToaster() {
  const [toasts, setToasts] = useState<ToastItem[]>([]);

  useEffect(() => {
    const listener: Listener = (toast) =>
      setToasts((prev) => [...prev.slice(-3), toast]);
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  }, []);

  const dismiss = (id: number) =>
    setToasts((prev) => prev.filter((t) => t.id !== id));

  if (toasts.length === 0) return null;
  return (
    <div
      aria-live="polite"
      className="pointer-events-none fixed inset-x-4 bottom-4 z-[100] flex flex-col gap-2.5 sm:inset-x-auto sm:right-6 sm:bottom-6 sm:w-96 sm:max-w-[calc(100vw-3rem)]"
    >
      {toasts.map((toast) => (
        <ToastCard key={toast.id} toast={toast} onDismiss={dismiss} />
      ))}
    </div>
  );
}
