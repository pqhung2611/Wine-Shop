/**
 * Original geometric stag-head line mark drawn for HoLe The Spirits.
 * Not traced from, and not a reproduction of, any brand logo.
 */
export default function StagMark({ className = "size-8" }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 120 120"
      fill="none"
      stroke="currentColor"
      strokeWidth="4"
      strokeLinecap="round"
      strokeLinejoin="round"
      className={className}
      role="img"
      aria-label="Biểu tượng hươu HoLe"
    >
      {/* antlers */}
      <path d="M52 44C40 38 30 26 27 8" />
      <path d="M38 30 24 22" />
      <path d="M44 37 29 36" />
      <path d="M33 19 21 15" />
      <path d="M68 44c12-6 22-18 25-36" />
      <path d="M82 30l14-8" />
      <path d="M76 37l15-1" />
      <path d="M87 19l12-4" />
      {/* ears */}
      <path d="M42 52 28 46l6 12" />
      <path d="M78 52l14-6-6 12" />
      {/* head */}
      <path d="M42 44h36l-4 34-14 24-14-24z" />
      {/* eyes + muzzle */}
      <circle cx="51" cy="62" r="1.8" fill="currentColor" stroke="none" />
      <circle cx="69" cy="62" r="1.8" fill="currentColor" stroke="none" />
      <path d="M54 88h12l-6 8z" fill="currentColor" stroke="none" />
    </svg>
  );
}
