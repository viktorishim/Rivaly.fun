import { unstable_cache } from "next/cache";
import { settleRoom } from "./settle";
import { oncePerWindow } from "./once-per-window";

// Opening a room whose match has started nudges its settlement along. However
// many people open it, one visit per window does the work; the scheduled run
// is separate and untouched.

const mayRun = oncePerWindow({
  windowMs: 15_000,
  // Only the first visitor's token is kept for the window, whichever server they reach.
  claim: (room, window, mine) => firstToken(room, window, mine),
});

function firstToken(room: string, window: number, mine: string): Promise<string> {
  return unstable_cache(async () => mine, ["settle-on-view", room, String(window)], { revalidate: 300 })();
}

export async function settleOnView(roomId: string): Promise<void> {
  if (await mayRun(roomId)) await settleRoom(roomId);
}
