import type { Metadata, Viewport } from "next";
import { movedNodesScript } from "@/lib/moved-nodes";
import { Geist, Geist_Mono } from "next/font/google";
import localFont from "next/font/local";
import { Nav } from "@/components/nav";
import { CurrentUserProvider } from "@/components/current-user-provider";
import { DynamicProvider } from "@/components/dynamic-provider";
import { WalletProvider } from "@/lib/wallet/wallet-context";
import { getCurrentProfile } from "@/lib/supabase/current-user";
import { AnalyticsTracker } from "@/components/analytics-tracker";
import { UsernameGate } from "@/components/username-gate";
import { CrestProvider } from "@/components/crest-provider";
import { WearersProvider } from "@/components/holders/holder-coin";
import { getWearers } from "@/lib/holders/wearers";
import { getCrestMap } from "@/lib/crests/map";
import { SITE_DESCRIPTION, SITE_NAME, SITE_TITLE, SITE_URL } from "@/lib/site";
import { OG_BASE, TWITTER_BASE } from "@/lib/seo";
import { JsonLd, SITE_GRAPH } from "@/components/seo/json-ld";
import "./globals.css";

const geistSans = Geist({
  variable: "--font-geist-sans",
  subsets: ["latin"],
});

const geistMono = Geist_Mono({
  variable: "--font-geist-mono",
  subsets: ["latin"],
});

// Headline-only display face: Cabinet Grotesk (Fontshare — deliberately not
// a Google Fonts reflex pick like Inter/Space Grotesk/Sora). Confident,
// slightly unconventional grotesque with real weight range — carries the
// headlines' character. Body copy
// stays on Geist so the rest of the interface stays calm.
//
// Actually self-hosted (next/font/local, files in src/fonts/) rather than a
// runtime <link> to Fontshare's CDN — previously the app depended on an
// external stylesheet fetch on every load; this removes that dependency
// and gets Next's own font-loading optimizations (no CLS, no external
// network round-trip) same as Geist above.
const cabinetGrotesk = localFont({
  src: [
    { path: "../fonts/cabinet-grotesk/CabinetGrotesk-Regular.woff2", weight: "400", style: "normal" },
    { path: "../fonts/cabinet-grotesk/CabinetGrotesk-Medium.woff2", weight: "500", style: "normal" },
    { path: "../fonts/cabinet-grotesk/CabinetGrotesk-Bold.woff2", weight: "700", style: "normal" },
    { path: "../fonts/cabinet-grotesk/CabinetGrotesk-Extrabold.woff2", weight: "800", style: "normal" },
  ],
  variable: "--font-cabinet-grotesk",
  display: "swap",
});

// Phone-native viewport (Emil Kowalski, mobile-native): paint edge to edge
// under the notch / home bar (every fixed bar pads itself with
// env(safe-area-inset-*)), let the Android keyboard resize the layout like
// iOS does, and colour the status bar to match the app. Zoom stays enabled
// (inputs are 16px, so the page never auto-zooms). The theme-color starts
// dark (the default theme); the init script and ThemeToggle switch it.
export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  viewportFit: "cover",
  interactiveWidget: "resizes-content",
  themeColor: "#0a0a0a",
};

// Search and link-preview defaults. Pages add their own title (shown as
// "Title · Rivaly"), description and canonical URL — never here, or every
// page would inherit the home page's canonical. Search Console / Bing
// ownership tags come from env vars the team sets in Vercel.
export const metadata: Metadata = {
  // Absolute URLs in link previews (og:image etc.) always point at rivaly.fun.
  metadataBase: new URL(SITE_URL),
  title: { default: SITE_TITLE, template: "%s · Rivaly" },
  description: SITE_DESCRIPTION,
  applicationName: SITE_NAME,
  category: "sports",
  // No title/url here: a page's own title and canonical fill them (pageMeta in
  // lib/seo.ts), and anything set here would be inherited by every page.
  openGraph: OG_BASE,
  twitter: TWITTER_BASE,
  robots: { index: true, follow: true, googleBot: { index: true, follow: true, "max-image-preview": "large", "max-snippet": -1 } },
  // Page translation rewrites the text React is about to change and crashes the
  // app. The landing page is a plain document, and stays translatable.
  other: { google: "notranslate" },
  verification: {
    google: process.env.GOOGLE_SITE_VERIFICATION || undefined,
    other: process.env.BING_SITE_VERIFICATION ? { "msvalidate.01": process.env.BING_SITE_VERIFICATION } : undefined,
  },
};

// Dark is the brand default (see globals.css) — this only ever adds `.light`,
// never removes it, so a missing/blocked script still renders dark, matching
// the fallback baked into :root. Runs before paint to avoid a flash of the
// wrong theme; kept inline rather than in an external file so it blocks.
const themeInitScript = `(function(){try{if(localStorage.getItem('rivaly-theme')==='light'){document.documentElement.classList.add('light');var m=document.querySelector('meta[name=theme-color]');if(m)m.setAttribute('content','#ffffff');}if(localStorage.getItem('rivaly-sidebar-collapsed')==='true'){document.documentElement.classList.add('sidebar-collapsed');}}catch(e){}})();`;

export default async function RootLayout({ children }: LayoutProps<"/">) {
  // The crest map is cached server-side (10 min), so it adds no query to a normal page load.
  const [currentProfile, crests] = await Promise.all([getCurrentProfile(), getCrestMap()]);

  // Cached like the crests: who wears the holders' coin, and whether the holders page is open.
  const wearers = await getWearers(currentProfile?.id ?? null);

  return (
    <html
      lang="en"
      translate="no"
      className={`${geistSans.variable} ${geistMono.variable} ${cabinetGrotesk.variable} h-full antialiased`}
      suppressHydrationWarning
    >
      <head>
        <script dangerouslySetInnerHTML={{ __html: themeInitScript + movedNodesScript }} />
        {/* Badges come from our Supabase CDN — open the connection before the first one is needed. */}
        {crests.base && <link rel="preconnect" href={new URL(crests.base).origin} />}
        {/* The wallet (Dynamic) talks to these first thing. From Nigeria each
            new connection is ~0.5s of handshakes, so open them while the app
            itself loads (signed in only: a reader may never need it). crossOrigin for the API/config fetches; the plain one
            for the wallet's own frame on app.dynamicauth.com. */}
        {currentProfile && (
          <>
            <link rel="preconnect" href="https://app.dynamicauth.com" />
            <link rel="preconnect" href="https://app.dynamicauth.com" crossOrigin="anonymous" />
            <link rel="preconnect" href="https://dynamic-static-assets.com" crossOrigin="anonymous" />
          </>
        )}
        <JsonLd data={SITE_GRAPH} />
      </head>
      {/* Deliberately NOT display:flex. Nav's sidebar/header/bottom-bar are
          all fixed or sticky positioned (never flex siblings of the page
          content), and the content-shell div Nav wraps children in
          (nav.tsx) only ever uses padding to make room for them — but
          making body itself a flex column once turned <main> into a flex
          item whose cross-axis (width) stretch-resolution goes through the
          flex algorithm instead of plain block "fill the containing
          block." With certain deeply-nested content (a flex row with
          overflow-x:auto and flex-shrink:0 children — Top Rivals, Goated
          Rivals, the Exploding Now carousel track) that resolution fell
          back to shrink-to-fit instead of the viewport width, blowing
          <main> out to however wide its widest row's content was —
          confirmed by toggling body to display:block live and watching
          <main> snap from 1024px back to 375px. Plain block flow doesn't
          have this failure mode at all, so nothing in this tree — body,
          Nav, or content-shell — should ever go back to flex for layout.
          overflow-x-hidden stays as a cheap backstop. */}
      <body className="min-h-full overflow-x-hidden bg-background text-foreground pb-16 md:pb-0">
        <CurrentUserProvider profile={currentProfile}>
          <DynamicProvider>
            {/* Inside DynamicProvider (needs its wallet list to sign) and
                CurrentUserProvider (the profile carries the address). */}
            <WalletProvider>
              <AnalyticsTracker />
              <UsernameGate />
              <CrestProvider map={crests}>
                <WearersProvider wearers={wearers.who} open={wearers.open}>
                  <Nav>{children}</Nav>
                </WearersProvider>
              </CrestProvider>
            </WalletProvider>
          </DynamicProvider>
        </CurrentUserProvider>
      </body>
    </html>
  );
}
