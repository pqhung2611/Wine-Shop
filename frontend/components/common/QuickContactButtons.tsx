"use client";

import { MessageCircle, Phone } from "lucide-react";
import { CONTACT_PHONE, CONTACT_PHONE_HREF, HAS_QUICK_CONTACT, ZALO_URL } from "@/lib/contact";

/** Inline quick-contact buttons; render nothing when env is unset. */
export function QuickContactLinks({ className = "" }: { className?: string }) {
  if (!HAS_QUICK_CONTACT) return null;
  return (
    <div className={`action-grid ${className}`}>
      {ZALO_URL && (
        <a
          href={ZALO_URL}
          target="_blank"
          rel="noopener noreferrer"
          className="btn-zalo"
        >
          <MessageCircle className="size-5 shrink-0" aria-hidden /> Chat Zalo
        </a>
      )}
      {CONTACT_PHONE && CONTACT_PHONE_HREF && (
        <a
          href={CONTACT_PHONE_HREF}
          className="btn-secondary"
        >
          <Phone className="size-5 shrink-0" aria-hidden /> {CONTACT_PHONE}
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
