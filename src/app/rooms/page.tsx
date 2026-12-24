import { RoomsScreen } from "@/components/rooms-screen";
import { getHomeData } from "@/lib/home-data";
import { pageMeta } from "@/lib/seo";

export const metadata = pageMeta({
  title: "Football prediction rooms — live and open now",
  description:
    "Open football prediction rooms on Rivaly: calls on today's Premier League, Champions League and European matches. Pick a side against the people who disagree — the winner is paid automatically.",
  path: "/rooms",
  picture: "rooms",
});

// The screen itself is components/rooms-screen.tsx (it runs in the browser);
// this wrapper gives the page its title, description and first rooms.
export default async function RoomsPage() {
  return <RoomsScreen initial={await getHomeData()} />;
}
