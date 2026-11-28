import type { Metadata } from "next";
import { Geist, JetBrains_Mono, Plus_Jakarta_Sans, Space_Grotesk } from "next/font/google";
import Script from "next/script";
import { PwaRegistration } from "@/components/pwa-registration";
import { ThemeProvider } from "@/components/theme-provider";
import { WalletProvider } from "@/components/wallet-provider";
import { getSafeSiteUrl } from "@/lib/site-url";
import "@solana/wallet-adapter-react-ui/styles.css";
import "./globals.css";

const spaceGrotesk = Space_Grotesk({
  subsets: ["latin"],
  display: "swap",
  variable: "--font-display",
});

const plusJakartaSans = Plus_Jakarta_Sans({
  subsets: ["latin"],
  display: "swap",
  variable: "--font-sans",
});

const geist = Geist({
  subsets: ["latin"],
  display: "swap",
  variable: "--font-dense",
});

const jetBrainsMono = JetBrains_Mono({
  subsets: ["latin"],
  display: "swap",
  variable: "--font-mono",
});

export const metadata: Metadata = {
  metadataBase: getSafeSiteUrl(),
  title: { default: "SolGain | Solana Token Terminal", template: "%s | SolGain" },
  description: "A non-custodial Solana token screener with portfolio, watchlist, and swap tools.",
  openGraph: { title: "SolGain", description: "Non-custodial Solana token terminal.", type: "website" },
  applicationName: "SolGain",
  appleWebApp: { capable: true, statusBarStyle: "black-translucent", title: "SolGain" },
  formatDetection: { telephone: false },
  robots: { index: true, follow: true },
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en" suppressHydrationWarning>
      <Script id="theme-init" strategy="beforeInteractive">
        {`try { const theme = localStorage.getItem("solgain:theme") === "light" ? "light" : "dark"; document.documentElement.dataset.theme = theme; document.documentElement.style.colorScheme = theme; } catch { document.documentElement.dataset.theme = "dark"; document.documentElement.style.colorScheme = "dark"; }`}
      </Script>
      <body
        className={`${spaceGrotesk.variable} ${plusJakartaSans.variable} ${geist.variable} ${jetBrainsMono.variable} font-sans antialiased`}
      >
        <ThemeProvider>
          <PwaRegistration />
          <WalletProvider>{children}</WalletProvider>
        </ThemeProvider>
      </body>
    </html>
  );
}
