import type { Metadata } from "next";
import { AuthProvider } from "@/lib/auth";
import { Outfit, Source_Serif_4 } from "next/font/google";
import { THEME_BOOT } from "@/components/ThemeToggle";
import "./globals.css";

export const metadata: Metadata = {
  title: "Research · India equities",
  description: "India equities research",
};

/** UI sans (Outfit). Separate var so theme CSS can stack fallbacks. */
const outfit = Outfit({
  subsets: ["latin"],
  variable: "--font-outfit",
  display: "swap",
});

/** Display / Napkin headings — keep distinct from UI sans. */
const sourceSerif = Source_Serif_4({
  subsets: ["latin"],
  variable: "--font-pcd-serif",
  display: "swap",
});

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html
      lang="en"
      className={`h-full ${outfit.variable} ${sourceSerif.variable}`}
      data-theme="dark"
      suppressHydrationWarning
    >
      <head>
        {/* Saved light/dark choice applied before first paint. */}
        <script dangerouslySetInnerHTML={{ __html: THEME_BOOT }} />
      </head>
      <body className="min-h-full antialiased">
        <AuthProvider>{children}</AuthProvider>
      </body>
    </html>
  );
}
