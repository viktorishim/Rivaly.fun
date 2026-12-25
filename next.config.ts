import type { NextConfig } from "next";

// Forgives the common dashboard paste mistakes: surrounding whitespace or a
// trailing newline, and the variable's own name pasted into its value
// ("KLIPY_API_KEY=abc…"). That exact paste once broke every GIF in production.
function envValue(...names: string[]): string {
  for (const name of names) {
    const raw = process.env[name];
    if (raw && raw.trim()) return raw.trim().replace(/^[A-Z][A-Z0-9_]*=/, "").trim();
  }
  return "";
}

const nextConfig: NextConfig = {
  // Keep pages you've just visited for 30s, like X keeps its tabs: switching
  // back is instant instead of another round trip (seconds on a slow network).
  // Live screens stay live over Realtime; a room shown from this cache
  // refreshes itself once (room-live.tsx). Any action (join, post, sign-in)
  // still refreshes as before.
  experimental: {
    staleTimes: { dynamic: 30 },
  },
  // In development Next prints every server action with its arguments. The
  // withdrawal PIN is one of them, and a PIN is never logged.
  logging: { serverFunctions: false },
  // Personal and utility screens stay out of search results: they're either
  // someone's own account or a form, never an answer to a search. Crawlers
  // may still follow their links (robots.ts only blocks the machinery).
  async headers() {
    const noindex = [{ key: "X-Robots-Tag", value: "noindex, follow" }];
    return [
      // Every response. Rivaly is never framed by another site (clickjacking
      // on the stake and wallet screens), never has its files sniffed into
      // another type, never leaks full URLs (room and invite links) to other
      // sites, and doesn't use the camera, microphone or location. The CSP
      // only covers what can't break the app: scripts aren't restricted
      // (Dynamic, Supabase, Solana RPC and Klipy load from many origins; a
      // script CSP needs per-request nonces — a later step).
      {
        source: "/:path*",
        headers: [
          { key: "Strict-Transport-Security", value: "max-age=63072000; includeSubDomains" },
          { key: "Content-Security-Policy", value: "frame-ancestors 'none'; base-uri 'self'; object-src 'none'; upgrade-insecure-requests" },
          { key: "X-Frame-Options", value: "DENY" },
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
          { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=(), browsing-topics=()" },
        ],
      },
      // The landing page's pictures, clips and fonts: kept a week by browsers, so a second visit loads nothing.
      { source: "/landing/:path*", headers: [{ key: "Cache-Control", value: "public, max-age=604800, stale-while-revalidate=2592000" }] },
      ...["/wallet", "/faucet", "/notifications", "/wishlist", "/rooms/create", "/login", "/signup", "/invite", "/kit", "/auth/:path*", "/admin/:path*"].map((source) => ({
        source,
        headers: noindex,
      })),
    ];
  },
  // One project, two addresses: rivaly.fun opens on the landing page, and the
  // app's own address (app.rivaly.fun) goes straight to the app's home.
  async redirects() {
    return [{ source: "/", has: [{ type: "host", value: "app.rivaly.fun" }], destination: "/home", permanent: false }];
  },
  // Signed-out visitors share one finished copy of Home, the rooms list, and
  // each public room, profile and post
  // (src/lib/ready-page.ts). Not for anyone with a session cookie (its name is
  // explained in src/proxy.ts), for moving between pages inside the app, for
  // actions, or for a link that carries an invite code or a side.
  async rewrites() {
    const missing = [
      { type: "cookie" as const, key: "sb-gzuaazeyxbhgiseedpcy-auth-token" },
      { type: "cookie" as const, key: "sb-gzuaazeyxbhgiseedpcy-auth-token.0" },
      ...["rsc", "next-action", "x-fresh-page"].map((key) => ({ type: "header" as const, key })),
      ...["fresh", "code", "side"].map((key) => ({ type: "query" as const, key })),
    ];
    const uuid = "[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}";
    return {
      beforeFiles: [
        { source: "/home", missing, destination: "/ready/home" },
        { source: `/rooms/:roomId(${uuid})`, missing, destination: "/ready/rooms/:roomId" },
        { source: `/arena/p/:postId(${uuid})`, missing, destination: "/ready/posts/:postId" },
        { source: "/profile/:username(\\w{3,20})", missing, destination: "/ready/profile/:username" },
        // The list opens on what these ask for, so those links are drawn for the visitor.
        { source: "/rooms", missing: [...missing, ...["tab", "match", "league"].map((key) => ({ type: "query" as const, key }))], destination: "/ready/rooms-list" },
      ],
      afterFiles: [],
      fallback: [],
    };
  },
  // Only the pictures built into the app are resized here. Photos arrive
  // already sized from where they are kept.
  images: {
    localPatterns: [{ pathname: "/_next/static/media/**", search: "" }],
  },
  env: {
    // Klipy's terms require GIF searches to run in the user's browser, so its
    // key is public by design. Accept it under either name.
    NEXT_PUBLIC_KLIPY_API_KEY: envValue("NEXT_PUBLIC_KLIPY_API_KEY", "KLIPY_API_KEY"),
  },
};

export default nextConfig;
