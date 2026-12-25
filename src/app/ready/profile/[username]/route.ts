import { busyPage, readyPage } from "@/lib/ready-page";
import { isKnown } from "@/lib/supabase/known";
import { getProfileByUsername } from "@/lib/supabase/profiles";

/** Never a real username (they have no dashes): its page is shared by every name nobody has. */
const NOBODY = "no-such-rival";

// A profile, as every signed-out visitor sees it (lib/ready-page.ts).
export async function GET(request: Request, { params }: { params: Promise<{ username: string }> }) {
  const { username } = await params;
  if (!/^\w{3,20}$/.test(username)) return new Response("Not found", { status: 404 });
  if (!(await isKnown("username", username))) {
    let profile;
    try {
      profile = await getProfileByUsername(username);
    } catch {
      return busyPage();
    }
    if (!profile) return readyPage(request, `/profile/${NOBODY}`, (html) => html.replaceAll(NOBODY, username));
  }
  return readyPage(request, `/profile/${username}`);
}
