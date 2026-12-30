"use client";

import { useState } from "react";
import Link from "next/link";
import { Drawer } from "vaul";
import { Button } from "../ui";
import { TeamCrest } from "../team-crest";
import { GiftStage } from "./gift-art";
import { formatMoney } from "@/lib/mock-data";
import { haptic } from "@/lib/haptics";
import { endsLabel, type GiftRoom, type MyGift } from "@/lib/gifts/store";

// The gift, opened by the person: tap, the lid lifts, the ticket comes out,
// and the founders rooms it works in are right underneath. Always closable;
// the gift stays in the top bar until it's used or it ends.

export function GiftSheet({ gift, open, onClose, onOpened }: { gift: MyGift | null; open: boolean; onClose: () => void; onOpened: () => void }) {
  return (
    <Drawer.Root open={open && gift !== null} onOpenChange={(next) => !next && onClose()}>
      <Drawer.Portal>
        <Drawer.Overlay className="fixed inset-0 z-40 bg-scrim" />
        <Drawer.Content
          aria-describedby={undefined}
          className="fixed inset-x-0 bottom-0 z-50 mx-auto flex max-h-[92dvh] max-w-lg flex-col rounded-t-sheet bg-surface shadow-sheet outline-none"
        >
          <div aria-hidden className="absolute left-1/2 top-2 z-10 h-1 w-9 -translate-x-1/2 rounded-full bg-white/50" />
          <button type="button" onClick={onClose} aria-label="Close" className="absolute right-3 top-3 z-10 flex h-10 w-10 items-center justify-center rounded-full bg-black/25 text-white hover:bg-black/40">
            <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden>
              <path d="m3 3 10 10M13 3 3 13" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
            </svg>
          </button>
          {gift && <GiftBody gift={gift} onClose={onClose} onOpened={onOpened} />}
        </Drawer.Content>
      </Drawer.Portal>
    </Drawer.Root>
  );
}

export function GiftBody({ gift, onClose, onOpened }: { gift: MyGift; onClose: () => void; onOpened: () => void }) {
  const [opened, setOpened] = useState(gift.opened);
  const money = formatMoney(gift.cents);

  function unwrap() {
    if (opened) return;
    haptic("success");
    setOpened(true);
    onOpened();
  }

  return (
    <div className="no-scrollbar min-h-0 overflow-y-auto overscroll-contain rounded-t-sheet pb-[max(env(safe-area-inset-bottom),24px)]">
      <button type="button" onClick={unwrap} disabled={opened} aria-label="Open your gift" className="block w-full outline-none">
        <GiftStage open={opened} cents={gift.cents} ends={endsLabel(gift.expiresAt)} />
      </button>

      <div className="px-5">
        <Drawer.Title className="mt-5 text-center font-display text-title-1 text-foreground">{opened ? `${money} to back your call` : "Happy New Year"}</Drawer.Title>
        <p className="mx-auto mt-2 max-w-[300px] text-center text-body text-secondary">
          {opened ? "Stake it in a founders room. Win, and the whole payout is yours to keep." : "There’s a gift in here from Rivaly."}
        </p>

        {!opened ? (
          <div className="mt-6 flex flex-col gap-2">
            <Button variant="primary" size="cta" onClick={unwrap}>
              Open it
            </Button>
            <Button variant="ghost" size="lg" full onClick={onClose}>
              Later
            </Button>
          </div>
        ) : (
          <div className="mt-6">
            {gift.rooms.length > 0 ? (
              <div className="overflow-hidden rounded-card bg-background edge">
                {gift.rooms.map((r) => (
                  <RoomRow key={r.id} room={r} onClose={onClose} />
                ))}
              </div>
            ) : (
              <p className="rounded-card bg-background px-4 py-5 text-center text-body text-secondary edge">The next founders room opens soon. Your gift will be here.</p>
            )}
            <p className="mt-4 text-center text-caption text-secondary">
              The free stake itself can’t be withdrawn.{" "}
              <Link href="/terms#free-stakes" onClick={onClose} className="underline underline-offset-2">
                Terms
              </Link>
            </p>
          </div>
        )}
      </div>
    </div>
  );
}

function RoomRow({ room, onClose }: { room: GiftRoom; onClose: () => void }) {
  return (
    <Link href={`/rooms/${room.id}${room.side ? `?side=${room.side}` : ""}`} onClick={onClose} className="press-row flex items-center gap-3 border-b border-line px-4 py-3.5 last:border-0">
      <span className="flex shrink-0 -space-x-1.5">
        <TeamCrest name={room.home} size={26} />
        <TeamCrest name={room.away} size={26} />
      </span>
      <span className="min-w-0 flex-1">
        <span className="block truncate text-body font-semibold text-foreground">{room.claim}</span>
        <span className="mt-0.5 block truncate text-caption text-secondary">
          {endsLabel(room.kickoffAt)}
          {room.side ? ` · works on ${room.side.toUpperCase()}` : room.people > 0 && ` · ${room.people} in`}
        </span>
      </span>
      <svg width="16" height="16" viewBox="0 0 16 16" className="shrink-0 text-tertiary" aria-hidden>
        <path d="m6 3 5 5-5 5" stroke="currentColor" strokeWidth="1.6" fill="none" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
    </Link>
  );
}
