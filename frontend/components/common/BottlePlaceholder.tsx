/**
 * Original SVG bottle illustration (dark-green glass, orange label, frost).
 * Generic bottle shape + HoLe stag mark — no brand artwork reproduced.
 */
export default function BottlePlaceholder({
  label = "HoLe",
  sublabel = "56 HERBS · -18°C",
  className = "h-56 w-auto",
}: {
  label?: string;
  sublabel?: string;
  className?: string;
}) {
  return (
    <svg viewBox="0 0 170 340" role="img" aria-label={`Chai ${label} (hình minh họa)`} className={className}>
      <defs>
        <linearGradient id="hole-bottle" x1="0" x2="1">
          <stop offset="0%" stopColor="#0d4d2a" />
          <stop offset="30%" stopColor="#04170d" />
          <stop offset="62%" stopColor="#0a3d22" />
          <stop offset="100%" stopColor="#010805" />
        </linearGradient>
        <linearGradient id="hole-frost" x1="0" x2="0" y1="0" y2="1">
          <stop offset="0%" stopColor="#e0f2fe" stopOpacity="0" />
          <stop offset="55%" stopColor="#bae6fd" stopOpacity="0.10" />
          <stop offset="100%" stopColor="#e0f2fe" stopOpacity="0.38" />
        </linearGradient>
        <linearGradient id="hole-label" x1="0" x2="0" y1="0" y2="1">
          <stop offset="0%" stopColor="#ff7a1a" />
          <stop offset="100%" stopColor="#ea580c" />
        </linearGradient>
      </defs>

      <ellipse cx="85" cy="328" rx="56" ry="8" fill="#000" opacity="0.55" />
      {/* cap + neck */}
      <rect x="70" y="6" width="30" height="28" rx="4" fill="#111" stroke="#ff6a00" strokeOpacity="0.6" />
      <rect x="66" y="32" width="38" height="9" rx="3" fill="#ff6a00" />
      {/* squat, broad-shouldered bottle */}
      <path
        d="M70 41h30v30c0 12 38 20 38 46v191a18 18 0 0 1-18 18H50a18 18 0 0 1-18-18V117c0-26 38-34 38-46z"
        fill="url(#hole-bottle)"
        stroke="#22c55e"
        strokeOpacity="0.4"
      />
      {/* frost wash + condensation streaks */}
      <path
        d="M70 41h30v30c0 12 38 20 38 46v191a18 18 0 0 1-18 18H50a18 18 0 0 1-18-18V117c0-26 38-34 38-46z"
        fill="url(#hole-frost)"
      />
      <g stroke="#e0f2fe" strokeOpacity="0.5" strokeLinecap="round">
        <path d="M46 150v70" strokeWidth="3" />
        <path d="M124 140v52" strokeWidth="2.5" />
        <path d="M52 262v34" strokeWidth="2" />
      </g>
      <g fill="#e0f2fe" opacity="0.75">
        <circle cx="48" cy="238" r="2.4" />
        <circle cx="122" cy="214" r="2" />
        <circle cx="116" cy="292" r="2.6" />
        <circle cx="58" cy="306" r="2" />
      </g>

      {/* orange label with stag line-mark */}
      <rect x="42" y="158" width="86" height="112" rx="8" fill="url(#hole-label)" />
      <g
        transform="translate(57 166) scale(0.47)"
        fill="none"
        stroke="#0a1f12"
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
        x="85"
        y="240"
        textAnchor="middle"
        fontFamily="Arial, Helvetica, sans-serif"
        fontSize="16"
        fontWeight="900"
        letterSpacing="1"
        fill="#0a1f12"
      >
        {label.slice(0, 12).toUpperCase()}
      </text>
      <text
        x="85"
        y="258"
        textAnchor="middle"
        fontFamily="Arial, Helvetica, sans-serif"
        fontSize="8.5"
        fontWeight="700"
        letterSpacing="1.6"
        fill="#431407"
      >
        {sublabel}
      </text>
    </svg>
  );
}
