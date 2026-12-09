import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "Restaurant QR Ordering & Loyalty — Pitch Prototype",
  description:
    "Single-outlet dine-in QR ordering, waiter/kitchen workflow, and loyalty prototype (dummy data & test payments only).",
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
