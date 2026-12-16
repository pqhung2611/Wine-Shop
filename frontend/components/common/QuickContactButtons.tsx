"use client";

import { MessageCircle, Phone } from "lucide-react";
import { CONTACT_PHONE, CONTACT_PHONE_HREF, HAS_QUICK_CONTACT, ZALO_URL } from "@/lib/contact";

/** Inline quick-contact buttons; render nothing when env is unset. */
export function QuickContactLinks({ className = "" }: { className?: string }) {
  if (!HAS_QUICK_CONTACT) return null;
  return (
    <div className={`flex flex-wrap gap-3 ${className}`}>
      {ZALO_URL && (
        <a
          href={ZALO_URL}
          target="_blank"
          rel="noopener noreferrer"
          className="inline-flex h-12 items-center gap-2 rounded-full bg-[#0068ff] px-6 font-bold text-white shadow-lg shadow-blue-950/50 transition hover:brightness-110"
        >
          <MessageCircle className="size-5" aria-hidden /> Chat Zalo
        </a>
      )}
      {CONTACT_PHONE && CONTACT_PHONE_HREF && (
        <a
          href={CONTACT_PHONE_HREF}
          className="inline-flex h-12 items-center gap-2 rounded-full border-2 border-orange-500 px-6 font-bold text-orange-400 transition hover:bg-orange-500 hover:text-black"
        >
          <Phone className="size-5" aria-hidden /> {CONTACT_PHONE}
        </a>
      )}
    </div>
  );
}

/** Floating quick-contact stack; hidden entirely when env is unset. */
export default function FloatingQuickContact() {
  if (!HAS_QUICK_CONTACT) return null;
  return (
    <div className="fixed right-4 bottom-4 z-[80] flex flex-col gap-2.5">
      {ZALO_URL && (
        <a
          href={ZALO_URL}
          target="_blank"
          rel="noopener noreferrer"
          aria-label="Chat Zalo với HoLe The Spirits"
          className="flex size-14 items-center justify-center rounded-full bg-[#0068ff] text-white shadow-xl shadow-black/60 transition hover:scale-105 motion-reduce:transition-none motion-reduce:hover:scale-100"
        >
          <MessageCircle className="size-6" aria-hidden />
        </a>
      )}
      {CONTACT_PHONE_HREF && (
        <a
          href={CONTACT_PHONE_HREF}
          aria-label={`Gọi ${CONTACT_PHONE}`}
          className="flex size-14 items-center justify-center rounded-full bg-orange-500 text-black shadow-xl shadow-black/60 transition hover:scale-105 motion-reduce:transition-none motion-reduce:hover:scale-100"
        >
          <Phone className="size-6" aria-hidden />
        </a>
      )}
    </div>
  );
}
