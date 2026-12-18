"use client";

/**
 * Phím tắt admin dùng chung:
 * - Enter trong popup/form: bấm nút lưu được đánh dấu
 *   `data-enter-save` trong dialog đang mở (form <form> thật vẫn submit
 *   native như cũ). Không kích hoạt khi đang gõ trong textarea/select,
 *   khi gõ tiếng Việt đang compose (IME), hay khi focus đang ở nút/link
 *   (Enter native của chúng). Nút lưu tự validate như khi bấm chuột.
 * - Mũi tên ←/→: chuyển trang danh sách (useArrowPagination, gắn trong
 *   Pager dùng chung + các pager riêng). Không kích hoạt khi đang gõ
 *   trong input/textarea/select, khi có phím bổ trợ, hay khi popup mở
 *   mà pager nằm ngoài popup.
 */

import { useEffect, useRef } from "react";

export function isTypingTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  if (target.isContentEditable) return true;
  const tag = target.tagName;
  return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT";
}

function hasModifier(e: KeyboardEvent): boolean {
  return e.metaKey || e.ctrlKey || e.altKey;
}

/** Gắn một lần ở trang admin: Enter = lưu trong popup đang mở. */
export function AdminEnterToSave() {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Enter" || e.isComposing || hasModifier(e) || e.shiftKey) return;
      const target = e.target as HTMLElement | null;
      if (!target) return;
      // Textarea/select/contentEditable: Enter thuộc về việc nhập liệu.
      if (
        target.isContentEditable ||
        target.tagName === "TEXTAREA" ||
        target.tagName === "SELECT"
      ) {
        return;
      }
      // Nút/link đang focus: để Enter native kích hoạt chính nó.
      if (target.tagName === "BUTTON" || target.tagName === "A") return;
      // Input trong <form> thật: trình duyệt đã submit native.
      if (target.tagName === "INPUT" && target.closest("form")) return;

      const dialogs = document.querySelectorAll('[role="dialog"]');
      const dialog = dialogs[dialogs.length - 1];
      if (!dialog) return;
      const saveBtn = dialog.querySelector<HTMLButtonElement>(
        "button[data-enter-save]:not(:disabled)",
      );
      if (!saveBtn) return;
      e.preventDefault();
      saveBtn.click();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, []);
  return null;
}

/**
 * ←/→ chuyển trang. `rootRef` (tùy chọn) là phần tử pager: nếu có popup
 * mở mà pager nằm ngoài popup thì không phản ứng (tránh lật trang nền).
 */
export function useArrowPagination(opts: {
  page: number;
  totalPages: number;
  loading?: boolean;
  onPage: (page: number) => void;
  rootRef?: React.RefObject<HTMLElement | null>;
}) {
  const { page, totalPages, loading, onPage, rootRef } = opts;
  const stateRef = useRef({ page, totalPages, loading, onPage });
  useEffect(() => {
    stateRef.current = { page, totalPages, loading, onPage };
  }, [page, totalPages, loading, onPage]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
      if (e.isComposing || hasModifier(e)) return;
      if (isTypingTarget(e.target)) return;
      const dialog = document.querySelector('[role="dialog"]');
      if (dialog && rootRef?.current && !dialog.contains(rootRef.current)) return;
      if (dialog && !rootRef?.current) return;
      const s = stateRef.current;
      if (s.loading || s.totalPages <= 1) return;
      if (e.key === "ArrowLeft" && s.page > 1) {
        e.preventDefault();
        s.onPage(s.page - 1);
      } else if (e.key === "ArrowRight" && s.page < s.totalPages) {
        e.preventDefault();
        s.onPage(s.page + 1);
      }
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [rootRef]);
}
