import { createAdminClient } from "@/lib/supabase/admin";
import { allowance } from "@/lib/allowance";
import { oneId } from "@/lib/public-reads/keys";

// Counts a signed-out visitor's views of shared posts, once per person per post.

const allowed = allowance(60, 10_000);

export async function POST(request: Request) {
  const body = (await request.json().catch(() => null)) as { ids?: unknown } | null;
  const ids = (Array.isArray(body?.ids) ? body.ids : []).slice(0, 50).flatMap((id) => (typeof id === "string" ? (oneId(id) ?? []) : []));
  const ip = request.headers.get("x-forwarded-for")?.split(",")[0]?.trim();
  if (ids.length && ip && allowed()) await createAdminClient()?.rpc("record_visitor_views", { p_ids: ids, p_ip: ip });
  return new Response(null, { status: 204 });
}
