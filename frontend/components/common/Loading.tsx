import { LoaderCircle } from "lucide-react";

export default function Loading({ label = "Đang tải…" }: { label?: string }) {
  return (
    <div className="flex items-center justify-center gap-3 py-16 text-emerald-100/70" role="status">
      <LoaderCircle className="size-6 animate-spin text-orange-400" aria-hidden />
      <span>{label}</span>
    </div>
  );
}
