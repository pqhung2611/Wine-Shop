const LINKS = [
  { href: "#best-seller", label: "Best Seller" },
  { href: "#menu", label: "Menu" },
  { href: "#nhu-cau", label: "Nhu cầu" },
  { href: "#san-pham", label: "Sản phẩm khác" },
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
          className="text-[13px] font-black tracking-wider text-emerald-50/85 uppercase italic transition hover:text-orange-400"
        >
          {l.label}
        </a>
      ))}
    </nav>
  );
}
