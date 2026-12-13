import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "Dshare — 5TB Private Cloud",
  description: "Zero-trust private cloud storage & encrypted sharing",
  manifest: "/manifest.json",
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en" suppressHydrationWarning>
      <body suppressHydrationWarning className="min-h-screen bg-slate-950 text-slate-100 antialiased">
        {children}
      </body>
    </html>
  );
}
