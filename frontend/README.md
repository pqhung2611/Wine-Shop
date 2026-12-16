# HoLe The Spirits — Frontend

Next.js 16 / React 19 / TypeScript / Tailwind CSS 4 storefront + admin for
HoLe The Spirits. Conversion-focused single-hero-product layout (Jägermeister
20ml / 200ml Limited / 700ml / 1000ml + Combo 1–6) in black + deep forest green + orange, ice-cold -18°C /
56-herbs identity, original SVG stag mark and bottle illustration (no
third-party brand images or copied site content). Animations via
framer-motion, respecting `prefers-reduced-motion`.

## Routes

| Route          | Description                                                                 |
| -------------- | --------------------------------------------------------------------------- |
| `/`            | Storefront: 18+ age gate, hero, categories, product grid, cart + checkout |
| `/admin/login` | Admin sign-in (session cookie via backend)                                  |
| `/admin`       | Dashboard: orders, inventory, purchases, sales report                       |

## Configuration

Copy `.env.example` to `.env.local` and set the backend API base URL:

```bash
NEXT_PUBLIC_API_URL=http://localhost:8000/api
# Quick-contact overrides (defaults: Zalo zalo.me/0945814050,
# phones 0945.814.050 / 0962.894.967 / 0343.497.924):
# NEXT_PUBLIC_ZALO_URL=https://zalo.me/0945814050
# NEXT_PUBLIC_CONTACT_PHONE=0945.814.050
```

If the API is unreachable or returns no products, the storefront shows
the shop's real printed menu (Jägermeister variants, Combo 1–6, Gift Box
1–10, Special, Mix, Accessories) with menu prices; menu photos live in
`public/images/menu/` and are shown in a lightbox section. Ordering sample
items stays blocked until the backend catalogue loads. All API calls use `credentials: "include"`; when a
`csrftoken` cookie is present it is forwarded as `X-CSRFToken` on mutations.

## Develop

```bash
npm install
npm run dev     # http://localhost:3000
npm run lint
npm run build
```
