"use client";

import { useId } from "react";
import StagMark from "./StagMark";
import { nameOf, type Product } from "@/lib/api";

/**
 * Original, code-drawn product artwork for HoLe The Spirits.
 *
 * The shop's Drive photos are used only as a mood reference: no raw photo is
 * rendered here. Every scene uses a fixed viewBox with generous safe padding
 * and `preserveAspectRatio="xMidYMid meet"`, so bottles and accessories always
 * sit completely inside their frame instead of being cropped by object-cover.
 */

type VisualKind =
  | "jagermeister"
  | "special"
  | "combo"
  | "gift-box"
  | "shot-glass"
  | "rock-glass"
  | "pourer"
  | "starter"
  | "can"
  | "cream"
  | "gin"
  | "whiskey"
  | "spirit";

const BOTTLE_SCALE: Record<number, number> = {
  20: 0.52,
  200: 0.72,
  350: 0.8,
  700: 0.94,
  1000: 1,
};

function kindFor(name: string, category: string): VisualKind {
  const text = `${name} ${category}`.toLowerCase();
  if (/gift box|hộp quà/.test(text)) return "gift-box";
  if (/combo/.test(text)) return "combo";
  if (/starter/.test(text)) return "starter";
  if (/red bull|nước tăng lực/.test(text)) return "can";
  if (/ly rock/.test(text)) return "rock-glass";
  if (/ly shot/.test(text)) return "shot-glass";
  if (/vòi rót|voi rot|đầu hươu/.test(text)) return "pourer";
  if (/baileys|malibu/.test(text)) return "cream";
  if (/gin|gordon|bombay/.test(text)) return "gin";
  if (/jack daniel|whisky|whiskey/.test(text)) return "whiskey";
  if (/special|coolpack|scharf|coldbrew|spice|manifest|yego/.test(text)) return "special";
  if (/jagermeister|jager/.test(text)) return "jagermeister";
  return "spirit";
}

function shortLabel(name: string, kind: VisualKind, volume?: number | null) {
  if (kind === "jagermeister" || kind === "special" || kind === "combo") {
    return volume ? `${volume}ML` : "56 HERBS";
  }
  if (/baileys/i.test(name)) return "BAILEYS";
  if (/malibu/i.test(name)) return "MALIBU";
  if (/bombay/i.test(name)) return "BOMBAY";
  if (/gordon/i.test(name)) return "GORDON'S";
  if (/jack/i.test(name)) return "JACK DANIEL'S";
  if (/red bull/i.test(name)) return "RED BULL";
  return "HOLE SPIRITS";
}

function Bottle({
  x = 120,
  baseline = 326,
  scale = 0.94,
  label,
  sublabel,
  accent = "#f97316",
  glass = ["#14532d", "#04170d", "#0a3d22", "#010805"],
  tall = false,
}: {
  x?: number;
  baseline?: number;
  scale?: number;
  label: string;
  sublabel: string;
  accent?: string;
  glass?: [string, string, string, string];
  tall?: boolean;
}) {
  const uid = useId().replace(/[^a-zA-Z0-9]/g, "");
  const body = tall
    ? "M-17 -286h34v54c0 18 43 30 43 66v142a20 20 0 0 1-20 20h-80a20 20 0 0 1-20-20v-142c0-36 43-48 43-66z"
    : "M-18 -282h36v48c0 17 46 25 46 58v152a20 20 0 0 1-20 20h-88a20 20 0 0 1-20-20v-152c0-33 46-41 46-58z";
  return (
    <g transform={`translate(${x} ${baseline}) scale(${scale})`}>
      <defs>
        <linearGradient id={`glass-${uid}`} x1="0" x2="1">
          <stop offset="0%" stopColor={glass[0]} />
          <stop offset="30%" stopColor={glass[1]} />
          <stop offset="63%" stopColor={glass[2]} />
          <stop offset="100%" stopColor={glass[3]} />
        </linearGradient>
        <linearGradient id={`frost-${uid}`} x1="0" x2="0" y1="0" y2="1">
          <stop offset="0%" stopColor="#e0f2fe" stopOpacity="0" />
          <stop offset="58%" stopColor="#bae6fd" stopOpacity="0.08" />
          <stop offset="100%" stopColor="#e0f2fe" stopOpacity="0.34" />
        </linearGradient>
        <linearGradient id={`label-${uid}`} x1="0" x2="0" y1="0" y2="1">
          <stop offset="0%" stopColor="#ffb020" />
          <stop offset="52%" stopColor={accent} />
          <stop offset="100%" stopColor="#c2410c" />
        </linearGradient>
      </defs>

      <ellipse cx="0" cy="7" rx="72" ry="10" fill="#000" opacity="0.58" />
      <rect x="-18" y="-318" width="36" height="34" rx="5" fill="#090909" stroke={accent} strokeOpacity="0.75" />
      <path d="M-10 -312v22M0 -312v22M10 -312v22" stroke="#3f3f46" strokeWidth="2" />
      <rect x="-23" y="-286" width="46" height="11" rx="4" fill={accent} />
      <path d={body} fill={`url(#glass-${uid})`} stroke="#4ade80" strokeOpacity="0.34" strokeWidth="1.5" />
      <path d={body} fill={`url(#frost-${uid})`} />
      <path d="M-48 -190v132" stroke="#ecfeff" strokeOpacity="0.36" strokeWidth="5" strokeLinecap="round" />
      <path d="M49 -178v88" stroke="#ecfeff" strokeOpacity="0.22" strokeWidth="3" strokeLinecap="round" />
      <g fill="#e0f2fe" opacity="0.78">
        <circle cx="-45" cy="-70" r="2.6" />
        <circle cx="44" cy="-96" r="2.2" />
        <circle cx="38" cy="-28" r="2.8" />
        <circle cx="-34" cy="-22" r="2" />
      </g>

      <rect x="-52" y="-166" width="104" height="126" rx="10" fill={`url(#label-${uid})`} />
      <rect x="-52" y="-166" width="104" height="126" rx="10" fill="none" stroke="#fff7ed" strokeOpacity="0.28" />
      <g
        transform="translate(-29 -160) scale(0.48)"
        fill="none"
        stroke="#102417"
        strokeWidth="7"
        strokeLinecap="round"
        strokeLinejoin="round"
      >
        <path d="M52 44C40 38 30 26 27 8" />
        <path d="M38 30 24 22" />
        <path d="M68 44c12-6 22-18 25-36" />
        <path d="M82 30l14-8" />
        <path d="M42 52 28 46l6 12" />
        <path d="M78 52l14-6-6 12" />
        <path d="M42 44h36l-4 34-14 24-14-24z" />
      </g>
      <text
        x="0"
        y="-76"
        textAnchor="middle"
        fontFamily="Arial, Helvetica, sans-serif"
        fontSize={label.length > 10 ? 13 : 16}
        fontWeight="900"
        letterSpacing="0.8"
        fill="#102417"
      >
        {label}
      </text>
      <text
        x="0"
        y="-55"
        textAnchor="middle"
        fontFamily="Arial, Helvetica, sans-serif"
        fontSize="9"
        fontWeight="800"
        letterSpacing="1.8"
        fill="#431407"
      >
        {sublabel}
      </text>
    </g>
  );
}

function ShotGlass({ x = 120, baseline = 326, scale = 1 }: { x?: number; baseline?: number; scale?: number }) {
  return (
    <g transform={`translate(${x} ${baseline}) scale(${scale})`}>
      <ellipse cx="0" cy="7" rx="58" ry="9" fill="#000" opacity="0.55" />
      <path d="M-48 -150h96l-13 132a16 16 0 0 1-16 14h-38a16 16 0 0 1-16-14z" fill="#dff6ff" fillOpacity="0.13" stroke="#e0f2fe" strokeOpacity="0.72" strokeWidth="3" />
      <path d="M-40 -112h80l-8 82a13 13 0 0 1-13 12h-38a13 13 0 0 1-13-12z" fill="#7c2d12" fillOpacity="0.9" />
      <path d="M-40 -112h80" stroke="#fdba74" strokeWidth="4" strokeLinecap="round" />
      <path d="M-31 -138l8 112" stroke="#fff" strokeOpacity="0.5" strokeWidth="5" strokeLinecap="round" />
      <text x="0" y="-48" textAnchor="middle" fontFamily="Arial" fontSize="13" fontWeight="900" letterSpacing="2" fill="#ffedd5">HOLE</text>
    </g>
  );
}

function RockGlass({ x = 120, baseline = 326, scale = 1 }: { x?: number; baseline?: number; scale?: number }) {
  return (
    <g transform={`translate(${x} ${baseline}) scale(${scale})`}>
      <ellipse cx="0" cy="7" rx="70" ry="10" fill="#000" opacity="0.55" />
      <path d="M-62 -168h124l-11 148a18 18 0 0 1-18 17h-66a18 18 0 0 1-18-17z" fill="#dff6ff" fillOpacity="0.12" stroke="#e0f2fe" strokeOpacity="0.7" strokeWidth="3" />
      <path d="M-53 -118h106l-8 98a14 14 0 0 1-14 13h-62a14 14 0 0 1-14-13z" fill="#431407" fillOpacity="0.88" />
      <g fill="#e0f2fe" fillOpacity="0.72" stroke="#fff" strokeOpacity="0.65">
        <rect x="-38" y="-140" width="38" height="38" rx="8" transform="rotate(-12 -19 -121)" />
        <rect x="4" y="-132" width="42" height="42" rx="9" transform="rotate(14 25 -111)" />
      </g>
      <path d="M-45 -150l9 128M46 -150l-7 116" stroke="#fff" strokeOpacity="0.38" strokeWidth="5" strokeLinecap="round" />
      <path d="M-34 -42h68" stroke="#f97316" strokeWidth="4" strokeLinecap="round" />
    </g>
  );
}

function Pourer({ x = 120, baseline = 326, scale = 1 }: { x?: number; baseline?: number; scale?: number }) {
  return (
    <g transform={`translate(${x} ${baseline}) scale(${scale})`}>
      <ellipse cx="0" cy="7" rx="62" ry="9" fill="#000" opacity="0.55" />
      <g fill="none" stroke="#fbbf24" strokeWidth="10" strokeLinecap="round" strokeLinejoin="round">
        <path d="M-12 -190C-42 -214-58 -244-62 -282" />
        <path d="M-38 -226l-30-18M-48 -252l-32-8" />
        <path d="M12 -190c30-24 46-54 50-92" />
        <path d="M38 -226l30-18M48 -252l32-8" />
      </g>
      <path d="M-34 -198h68l-8 58-26 34-26-34z" fill="#451a03" stroke="#f59e0b" strokeWidth="3" />
      <circle cx="-15" cy="-158" r="4" fill="#ffedd5" />
      <circle cx="15" cy="-158" r="4" fill="#ffedd5" />
      <path d="M-13 -126h26l-13 14z" fill="#f97316" />
      <path d="M-18 -108h36l8 82a14 14 0 0 1-14 15h-24a14 14 0 0 1-14-15z" fill="#111827" stroke="#f59e0b" strokeWidth="3" />
      <path d="M-28 -72h56" stroke="#f97316" strokeWidth="8" strokeLinecap="round" />
    </g>
  );
}

function Can({ x = 120, baseline = 326, scale = 1 }: { x?: number; baseline?: number; scale?: number }) {
  return (
    <g transform={`translate(${x} ${baseline}) scale(${scale})`}>
      <ellipse cx="0" cy="7" rx="54" ry="9" fill="#000" opacity="0.55" />
      <rect x="-43" y="-238" width="86" height="238" rx="16" fill="#e5e7eb" />
      <path d="M-43 -222a16 16 0 0 1 16-16h54a16 16 0 0 1 16 16v222h-86z" fill="#1d4ed8" />
      <path d="M0 -238h27a16 16 0 0 1 16 16v222H0z" fill="#f8fafc" />
      <ellipse cx="0" cy="-238" rx="43" ry="10" fill="#cbd5e1" />
      <ellipse cx="0" cy="-239" rx="24" ry="5" fill="#94a3b8" />
      <text x="0" y="-128" textAnchor="middle" fontFamily="Arial" fontSize="17" fontWeight="900" letterSpacing="1" fill="#111827">ENERGY</text>
      <text x="0" y="-104" textAnchor="middle" fontFamily="Arial" fontSize="10" fontWeight="800" letterSpacing="3" fill="#475569">ICE COLD</text>
    </g>
  );
}

function GiftBox() {
  return (
    <g>
      <Bottle x={92} baseline={326} scale={0.78} label="700ML" sublabel="56 HERBS" />
      <g transform="translate(158 326)">
        <ellipse cx="0" cy="7" rx="72" ry="10" fill="#000" opacity="0.58" />
        <rect x="-66" y="-150" width="132" height="150" rx="14" fill="#052e16" stroke="#f97316" strokeOpacity="0.65" strokeWidth="2" />
        <rect x="-66" y="-150" width="132" height="34" rx="14" fill="#0a3d22" />
        <path d="M0 -150v150M-66 -116h132" stroke="#f97316" strokeWidth="10" opacity="0.92" />
        <path d="M0 -150c-34-38-68-8-42 12 18 14 42-12 42-12zm0 0c34-38 68-8 42 12-18 14-42-12-42-12z" fill="none" stroke="#fb923c" strokeWidth="8" strokeLinejoin="round" />
        <text x="0" y="-48" textAnchor="middle" fontFamily="Arial" fontSize="15" fontWeight="900" letterSpacing="3" fill="#ffedd5">GIFT BOX</text>
        <text x="0" y="-28" textAnchor="middle" fontFamily="Arial" fontSize="9" fontWeight="800" letterSpacing="2" fill="#fdba74">HOLE THE SPIRITS</text>
      </g>
    </g>
  );
}

function Scene({ kind, name, volume }: { kind: VisualKind; name: string; volume?: number | null }) {
  const label = shortLabel(name, kind, volume);
  const scale = BOTTLE_SCALE[volume ?? 700] ?? 0.9;

  switch (kind) {
    case "gift-box":
      return <GiftBox />;
    case "combo":
      return (
        <g>
          <Bottle x={84} baseline={326} scale={0.82} label={volume ? `${volume}ML` : "700ML"} sublabel="56 HERBS" />
          {/ly rock/i.test(name) && !/đầu hươu/i.test(name) ? (
            <RockGlass x={174} baseline={326} scale={0.72} />
          ) : /đầu hươu/i.test(name) && !/ly rock/i.test(name) ? (
            <Pourer x={178} baseline={326} scale={0.72} />
          ) : (
            <>
              <RockGlass x={154} baseline={326} scale={0.56} />
              <Pourer x={198} baseline={326} scale={0.42} />
            </>
          )}
        </g>
      );
    case "starter":
      return (
        <g>
          <Bottle x={88} baseline={326} scale={0.58} label="20ML" sublabel="MINI" />
          <Can x={166} baseline={326} scale={0.82} />
        </g>
      );
    case "shot-glass":
      return <ShotGlass scale={1.08} />;
    case "rock-glass":
      return <RockGlass scale={1.02} />;
    case "pourer":
      return <Pourer scale={0.98} />;
    case "can":
      return <Can scale={0.98} />;
    case "cream":
      return (
        <Bottle
          scale={0.9}
          label={label}
          sublabel="CREAM SPIRIT"
          accent="#d6a35c"
          glass={["#3f2a18", "#17100b", "#5b3a1e", "#090604"]}
          tall
        />
      );
    case "gin":
      return (
        <Bottle
          scale={0.92}
          label={label}
          sublabel="DRY GIN"
          accent="#38bdf8"
          glass={["#164e63", "#082f3a", "#155e75", "#03151b"]}
          tall
        />
      );
    case "whiskey":
      return (
        <Bottle
          scale={0.9}
          label={label}
          sublabel="WHISKEY"
          accent="#e5e7eb"
          glass={["#292524", "#0c0a09", "#44403c", "#030202"]}
        />
      );
    case "special":
      return <Bottle scale={scale} label={label} sublabel="SPECIAL" accent="#f59e0b" />;
    case "spirit":
      return <Bottle scale={0.9} label={label} sublabel="PREMIUM" tall />;
    default:
      return <Bottle scale={scale} label={label} sublabel="56 HERBS · -18°C" />;
  }
}

export default function ProductVisual({
  product,
  name,
  category,
  volume,
  className = "",
  label,
}: {
  product?: Product | null;
  name?: string;
  category?: string;
  volume?: number | null;
  className?: string;
  label?: string;
}) {
  const productName = name ?? product?.name ?? "Jagermeister";
  const productCategory = category ?? (product ? nameOf(product.category) : "");
  const kind = kindFor(productName, productCategory);
  const uid = useId().replace(/[^a-zA-Z0-9]/g, "");

  return (
    <div
      className={`relative isolate overflow-hidden bg-[radial-gradient(circle_at_50%_18%,rgba(249,115,22,0.24),transparent_34%),radial-gradient(ellipse_at_50%_92%,rgba(34,197,94,0.3),transparent_58%),linear-gradient(160deg,#0a2b18_0%,#04170d_52%,#010805_100%)] ${className}`}
      role="img"
      aria-label={label ?? `Hình minh họa ${productName}`}
    >
      <div aria-hidden className="absolute inset-x-8 top-5 bottom-8 rounded-t-full border border-emerald-200/10 bg-white/[0.025]" />
      <StagMark className="pointer-events-none absolute top-5 left-1/2 size-36 -translate-x-1/2 text-emerald-200/[0.07]" />
      <div aria-hidden className="absolute right-6 bottom-16 left-6 h-px bg-gradient-to-r from-transparent via-orange-400/35 to-transparent" />
      <svg
        viewBox="0 0 240 360"
        preserveAspectRatio="xMidYMid meet"
        className="absolute inset-0 h-full w-full p-3 transition duration-500 group-hover:scale-[1.025] motion-reduce:transition-none motion-reduce:group-hover:scale-100"
        aria-hidden="true"
        focusable="false"
      >
        <defs>
          <radialGradient id={`halo-${uid}`} cx="50%" cy="42%" r="48%">
            <stop offset="0%" stopColor="#fdba74" stopOpacity="0.24" />
            <stop offset="58%" stopColor="#22c55e" stopOpacity="0.1" />
            <stop offset="100%" stopColor="#000" stopOpacity="0" />
          </radialGradient>
        </defs>
        <circle cx="120" cy="178" r="118" fill={`url(#halo-${uid})`} />
        <g fill="#e0f2fe" opacity="0.55">
          <circle cx="38" cy="72" r="2" />
          <circle cx="202" cy="88" r="2.4" />
          <circle cx="184" cy="48" r="1.6" />
          <circle cx="54" cy="132" r="1.7" />
        </g>
        <Scene kind={kind} name={productName} volume={volume} />
      </svg>
    </div>
  );
}

export function BrandMark({ className = "size-11" }: { className?: string }) {
  return (
    <span
      className={`relative inline-flex shrink-0 items-center justify-center overflow-hidden rounded-full border border-orange-400/45 bg-[radial-gradient(circle_at_50%_20%,rgba(249,115,22,0.38),transparent_55%),linear-gradient(145deg,#0a3d22,#020a05)] text-orange-300 shadow-lg shadow-black/40 ${className}`}
      aria-hidden="true"
    >
      <StagMark className="size-[76%]" />
    </span>
  );
}

export function LoungeVisual({ className = "" }: { className?: string }) {
  return (
    <div
      className={`relative isolate overflow-hidden bg-[radial-gradient(circle_at_72%_18%,rgba(249,115,22,0.34),transparent_30%),radial-gradient(ellipse_at_20%_90%,rgba(34,197,94,0.32),transparent_55%),linear-gradient(135deg,#03130a,#0a2b18_48%,#000)] ${className}`}
      role="img"
      aria-label="Hình minh họa không gian HoLe The Spirits"
    >
      <div aria-hidden className="absolute inset-0 opacity-35 [background-image:linear-gradient(rgba(255,255,255,0.055)_1px,transparent_1px),linear-gradient(90deg,rgba(255,255,255,0.045)_1px,transparent_1px)] [background-size:72px_72px]" />
      <div aria-hidden className="absolute top-10 right-[12%] size-44 rounded-full border border-orange-300/25 bg-orange-500/10 blur-[1px]" />
      <StagMark className="absolute top-8 left-[8%] size-44 text-emerald-200/10 sm:size-56" />
      <div className="absolute right-[8%] bottom-0 flex items-end gap-3 sm:gap-5" aria-hidden="true">
        <svg viewBox="0 0 240 360" preserveAspectRatio="xMidYMax meet" className="h-64 w-auto sm:h-80">
          <Bottle x={120} baseline={342} scale={0.92} label="700ML" sublabel="56 HERBS" />
        </svg>
        <svg viewBox="0 0 240 360" preserveAspectRatio="xMidYMax meet" className="hidden h-48 w-auto sm:block">
          <RockGlass x={120} baseline={342} scale={0.9} />
        </svg>
      </div>
      <div aria-hidden className="absolute inset-x-0 bottom-0 h-28 bg-gradient-to-t from-black/90 to-transparent" />
    </div>
  );
}
