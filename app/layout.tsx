import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "DIY 카드게임",
  description: "직접 만든 카드로 겨루는 온라인 서바이벌 카드게임",
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="ko">
      <body>{children}</body>
    </html>
  );
}
