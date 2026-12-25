import { createServerClient } from "@supabase/ssr";
import { type NextRequest, NextResponse } from "next/server";
import { hiddenAdminResponse } from "@/lib/admin/hidden";
import { checkSession, sessionCookieName } from "@/lib/supabase/session-check";

export async function proxy(request: NextRequest) {
  const hidden = hiddenAdminResponse(request);
  if (hidden) return hidden;

  let response = NextResponse.next({ request });

  // No Supabase project is linked yet (see .env.example) — skip the session
  // refresh rather than crashing every request until one is.
  if (
    !process.env.NEXT_PUBLIC_SUPABASE_URL ||
    !process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY
  ) {
    return response;
  }

  // A made-up session goes no further: the page sees someone signed out. The
  // browser's own cookies are left as they are.
  const name = sessionCookieName(process.env.NEXT_PUBLIC_SUPABASE_URL);
  if (!(await checkSession(request.cookies.getAll(), name)).ask) {
    for (const cookie of request.cookies.getAll()) {
      if (cookie.name === name || cookie.name.startsWith(`${name}.`)) request.cookies.delete(cookie.name);
    }
    return NextResponse.next({ request });
  }

  const supabase = createServerClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
    {
      cookies: {
        getAll() {
          return request.cookies.getAll();
        },
        setAll(cookiesToSet) {
          cookiesToSet.forEach(({ name, value }) =>
            request.cookies.set(name, value),
          );
          response = NextResponse.next({ request });
          cookiesToSet.forEach(({ name, value, options }) =>
            response.cookies.set(name, value, options),
          );
        },
      },
    },
  );

  // Refreshes the session cookie if needed. Every route that reads the
  // session server-side depends on this running first.
  await supabase.auth.getUser();

  return response;
}

// Not for static files, the crawler files (robots.txt, sitemap.xml, manifest,
// the IndexNow key), Telegram's webhook, or the landing page ("/" and its
// files): nobody's signed in to those. And only for visitors who carry a
// session cookie, because there is nothing to refresh for anyone else. The
// cookie is named after the Supabase project and splits into .0, .1 when it's
// long; if the project ever changes, change it here too (proxy.test.ts checks
// the shape). Next reads this list at build time, so it has to be plain text.
export const config = {
  matcher: [
    "/admin/:path*",
    {
      source: "/((?!$|landing/|_next/static|_next/image|favicon.ico|robots.txt|sitemap.xml|manifest.webmanifest|api/telegram|.*\\.(?:svg|png|jpg|jpeg|gif|webp|txt)$).*)",
      has: [{ type: "cookie", key: "sb-gzuaazeyxbhgiseedpcy-auth-token" }],
    },
    {
      source: "/((?!$|landing/|_next/static|_next/image|favicon.ico|robots.txt|sitemap.xml|manifest.webmanifest|api/telegram|.*\\.(?:svg|png|jpg|jpeg|gif|webp|txt)$).*)",
      has: [{ type: "cookie", key: "sb-gzuaazeyxbhgiseedpcy-auth-token.0" }],
    },
  ],
};
