import { CreateRoomFlow } from "@/components/create-room-flow";
import { stakeCapCents } from "@/lib/chain/stake-cap";

const one = (v: string | string[] | undefined) => (typeof v === "string" ? v : undefined);

export default async function CreateRoomPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const [q, capCents] = await Promise.all([searchParams, stakeCapCents()]);
  // ?vs=username: a challenge from someone's profile — the room is made for them.
  const vs = one(q.vs);
  return (
    <CreateRoomFlow
      initialMatchId={one(q.matchId)}
      // ?resume=1: coming back from the sign-in that "Throw down" triggered.
      resume={one(q.resume) === "1"}
      vs={vs && /^[a-z0-9_]{3,20}$/i.test(vs) ? vs : undefined}
      capCents={capCents}
    />
  );
}
