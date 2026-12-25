import { publicRead } from "@/lib/supabase/public-read";
import { isReadName, READS, type ReadName } from "@/lib/public-reads/reads";

// Public data for signed-out visitors, by name (lib/public-reads). It reads
// with no cookies, so an answer is the same for everyone and can be shared.

const shared = new Map((Object.keys(READS) as ReadName[]).map((name) => [name, publicRead<unknown>(`api:${name}`, READS[name].load, { of: READS[name].of, maxAgeMs: READS[name].maxAgeMs })]));

const NOT_KEPT = { "Cache-Control": "no-store" };

export async function GET(request: Request, { params }: { params: Promise<{ name: string }> }) {
  const { name } = await params;
  if (!isReadName(name)) return Response.json({ error: "not found" }, { status: 404, headers: NOT_KEPT });
  // One question, one address: anything extra would dodge the copy kept at the edge.
  const asked = [...new URL(request.url).searchParams];
  const key = asked.every(([k]) => k === "k") && asked.length <= 1 ? READS[name].key(asked[0]?.[1] ?? "") : null;
  if (key === null) return Response.json({ error: "bad request" }, { status: 400, headers: NOT_KEPT });
  try {
    const value = await shared.get(name)!(key);
    // Two seconds at the edge: a crowd arriving together is one request here.
    return Response.json(value, { headers: { "Cache-Control": "public, max-age=0, s-maxage=2" } });
  } catch {
    return Response.json({ error: "try again" }, { status: 503, headers: { ...NOT_KEPT, "Retry-After": "3" } });
  }
}
