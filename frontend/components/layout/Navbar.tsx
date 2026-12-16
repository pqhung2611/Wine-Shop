const LINKS = [
  { href: "#best-seller", label: "Best Seller" },
  { href: "#combo", label: "Combo" },
  { href: "#gift-box", label: "Gift Box" },
  { href: "#nhu-cau", label: "Nhu cầu" },
  { href: "#ruou-khac", label: "Rượu khác" },
  { href: "#cach-dat", label: "Cách đặt" },
  { href: "#faq", label: "FAQ" },
];

export default function Navbar() {
  return (
    <nav aria-label="Điều hướng chính" className="hidden items-center gap-6 lg:flex">
      {LINKS.map((l) => (
        <a
          key={l.href}
          href={l.href}
          className="text-[13px] font-semibold tracking-[0.18em] text-emerald-50/80 uppercase transition hover:text-orange-400"
        >
          {l.label}
        </a>
      ))}
    </nav>
  );
}
