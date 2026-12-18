import { apiFetch, asList, unwrapEnvelope } from "@/lib/api";

/**
 * Đợt hiện tại = đợt lớn nhất của cả đơn hàng và nhập hàng
 * (backend tính sẵn ở current_batch_code). Dùng làm mặc định
 * editable cho form tạo đơn / nhập hàng để tránh nhập nhầm đợt.
 */
export async function fetchCurrentBatch(): Promise<string> {
  const res = await apiFetch<unknown>("/admin/orders/batches/?page_size=100");
  if (res && typeof res === "object") {
    const current = (res as Record<string, unknown>).current_batch_code;
    if (current !== undefined && current !== null && String(current).trim()) {
      return String(current).trim();
    }
  }
  const rows = asList<Record<string, unknown>>(unwrapEnvelope(res));
  const numeric = rows
    .map((r) => String(r.batch_code ?? r.batch ?? r.code ?? "").trim())
    .filter((c) => /^\d+$/.test(c))
    .map(Number);
  return numeric.length > 0 ? String(Math.max(...numeric)) : "1";
}
