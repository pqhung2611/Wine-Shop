import type { Metadata } from "next";
import { Geist, Geist_Mono } from "next/font/google";
import "./globals.css";

const geistSans = Geist({
  variable: "--font-geist-sans",
  subsets: ["latin"],
});

const geistMono = Geist_Mono({
  variable: "--font-geist-mono",
  subsets: ["latin"],
});

export const metadata: Metadata = {
  title: "HoLe The Spirits — Fire in the HoLe | Jägermeister -18°C",
  description:
    "Fire in the HoLe — Jägermeister 56 thảo mộc uống lạnh -18°C, mua 1 chai tặng 1 ly shot thường, free ship hỏa tốc 3km từ vòng xoay Tam Hiệp. Hotline 0945.814.050.",
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html
      lang="vi"
      className={`${geistSans.variable} ${geistMono.variable} dark h-full antialiased`}
    >
      <body className="flex min-h-full flex-col bg-black">{children}</body>
    </html>
  );
}
