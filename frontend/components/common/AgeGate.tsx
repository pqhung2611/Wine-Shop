"use client";

import { useEffect, useState, useSyncExternalStore } from "react";
import { ShieldCheck } from "lucide-react";
import BottlePlaceholder from "./BottlePlaceholder";

const KEY = "hole-age-confirmed-v1";

type GateState = "checking" | "open" | "denied" | "passed";

export default function AgeGate() {
  // Stored confirmation read as an external store: server snapshot is
  // "checking" (no flash for returning visitors), client reads localStorage.
  const stored = useSyncExternalStore<GateState>(
    () => () => {},
    () => {
      try {
        return localStorage.getItem(KEY) ? "passed" : "open";
      } catch {
        return "open";
      }
    },
    () => "checking",
  );
  const [override, setOverride] = useState<GateState | null>(null);
  const state = override ?? stored;
  const setState = setOverride;

  useEffect(() => {
    if (state === "open" || state === "denied") {
      document.body.style.overflow = "hidden";
      return () => {
        document.body.style.overflow = "";
      };
    }
  }, [state]);

  if (state === "checking" || state === "passed") return null;

  const confirm = () => {
    try {
      localStorage.setItem(KEY, new Date().toISOString());
    } catch {
      /* private mode: still let them in for this session */
    }
    setState("passed");
  };

  return (
    <div
      className="fixed inset-0 z-[100] flex items-center justify-center bg-[#020a05]/95 p-4 backdrop-blur-md"
      role="dialog"
      aria-modal="true"
      aria-labelledby="age-gate-title"
    >
      <div className="w-full max-w-md rounded-3xl border border-emerald-400/25 bg-[#0b1f13] p-8 text-center shadow-2xl shadow-black/60">
        <BottlePlaceholder label="Jägermeister" className="mx-auto h-40 w-auto" />
        <p className="mt-4 text-xs font-semibold tracking-[0.35em] text-orange-400 uppercase">
          HoLe The Spirits
        </p>
        <h2 id="age-gate-title" className="mt-2 text-3xl font-black tracking-tight text-white uppercase italic">
          Bạn đã đủ 18 tuổi?
        </h2>
        {state === "denied" ? (
          <>
            <p className="mt-3 text-sm leading-relaxed text-emerald-100/75">
              Rất tiếc, bạn cần đủ 18 tuổi để truy cập trang này. Hẹn gặp lại bạn khi đủ tuổi
              theo quy định pháp luật.
            </p>
            <button
              type="button"
              onClick={() => setState("open")}
              className="mt-6 text-sm font-medium text-orange-300 underline-offset-4 hover:underline"
            >
              Quay lại
            </button>
          </>
        ) : (
          <>
            <p className="mt-3 text-sm leading-relaxed text-emerald-100/75">
              Trang web giới thiệu đồ uống có cồn và chỉ dành cho người từ 18 tuổi trở lên.
              Vui lòng xác nhận tuổi của bạn để tiếp tục.
            </p>
            <div className="mt-7 grid gap-3 sm:grid-cols-2">
              <button
                type="button"
                onClick={confirm}
                className="inline-flex h-12 items-center justify-center gap-2 rounded-full bg-orange-500 font-semibold text-emerald-950 transition hover:bg-orange-400 focus-visible:ring-2 focus-visible:ring-orange-300 focus-visible:outline-none"
              >
                <ShieldCheck className="size-5" aria-hidden />
                Tôi đã đủ 18
              </button>
              <button
                type="button"
                onClick={() => setState("denied")}
                className="h-12 rounded-full border border-emerald-100/25 font-semibold text-emerald-50 transition hover:bg-white/5 focus-visible:ring-2 focus-visible:ring-emerald-300 focus-visible:outline-none"
              >
                Tôi chưa đủ 18
              </button>
            </div>
            <p className="mt-5 text-xs text-emerald-100/50">
              Người dưới 18 tuổi không được uống rượu, bia. Đã uống rượu bia thì không lái xe.
            </p>
          </>
        )}
      </div>
    </div>
  );
}
