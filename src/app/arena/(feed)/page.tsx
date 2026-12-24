import { ArenaScreen, type ArenaTab } from "@/components/arena-screen";
import { ArenaSignedOut } from "@/components/arena/arena-signed-out";
import { pageMeta } from "@/lib/seo";
import { getCurrentProfile } from "@/lib/supabase/current-user";
import { getFeedSeed } from "@/lib/arena/feed-seed";

// Not for search results: signed out, the page is only the way in.
export const metadata = pageMeta({
  title: "Arena — football takes, rivals and leaderboards",
  description:
    "The Rivaly Arena: football takes and receipts from people who put money on their calls, points-only leagues with friends, and the leaderboard of who calls it best.",
  path: "/arena",
  picture: "arena",
  noindex: true,
});

// The screen itself is components/arena-screen.tsx; this wrapper gives the
// page its title and description, and reads ?tab= so the screen starts on
// the right tab without waiting for anything. Signed-in only; the database refuses the same lists to signed-out visitors.
// A single shared post (/arena/p/…) stays open to everyone.
export default async function ArenaPage({ searchParams }: { searchParams: Promise<{ tab?: string }> }) {
  const { tab } = await searchParams;
  const initialTab: ArenaTab = tab === "leaderboard" || tab === "leagues" ? tab : "feed";
  const me = await getCurrentProfile();
  if (!me) {
    return (
      <main className="mx-auto min-w-0 max-w-5xl px-4 pb-6 pt-3 md:px-6 md:py-12">
        <ArenaSignedOut tab={initialTab} />
      </main>
    );
  }
  return <ArenaScreen initialTab={initialTab} seed={initialTab === "feed" ? await getFeedSeed(me.id) : null} />;
}
