"use client";

import { HolderName } from "@/components/holders/holder-coin";
import { useEffect, useState } from "react";
import { readPublic } from "@/lib/public-reads/client";
import { Avatar } from "./avatar";
import { Badge } from "./ui/surfaces";

// A non-interactive teaser of a room's real chat on the Exploding card: the
// latest lines, cycling slowly enough to read. Only ever real messages (this
// room's own chat, read under the same rules as the room page); a room with
// no chat yet shows nothing rather than a placeholder. The card shows
// people, not more data: "someone is talking in here right now".

interface Line {
  id: string;
  userId: string;
  name: string;
  avatar: string | null;
  body: string;
  side: "yes" | "no" | null;
}

const VISIBLE = 2;
const CYCLE_MS = 3200;

export function RoomChatPreview({ roomId }: { roomId: string }) {
  const [lines, setLines] = useState<Line[]>([]);
  const [offset, setOffset] = useState(0);

  useEffect(() => {
    let cancelled = false;
    readPublic("chat-preview", roomId).then(({ messages, sides }) => {
      if (cancelled) return;
      const sideOf = new Map(sides.map((e) => [e.user_id, e.side]));
      setLines(
        messages
          .filter((m) => m.author && m.body.trim())
          .reverse()
          .map((m) => ({ id: m.id, userId: m.user_id, name: m.author!.display_name, avatar: m.author!.avatar_url, body: m.body.trim(), side: sideOf.get(m.user_id) ?? null })),
      );
    }, () => undefined);
    return () => {
      cancelled = true;
    };
  }, [roomId]);

  // Roll forward one line at a time once there's more than fits.
  useEffect(() => {
    if (lines.length <= VISIBLE) return;
    const id = window.setInterval(() => setOffset((o) => (o + 1) % lines.length), CYCLE_MS);
    return () => window.clearInterval(id);
  }, [lines.length]);

  if (lines.length === 0) return null;
  const shown = Array.from({ length: Math.min(VISIBLE, lines.length) }, (_, i) => lines[(offset + i) % lines.length]);

  return (
    <div className="flex flex-col gap-2" aria-label="Latest chat">
      {shown.map((l) => (
        <div key={`${l.id}-${offset}`} className="chat-preview-line flex min-w-0 items-center gap-2">
          <Avatar name={l.name} size={16} imageUrl={l.avatar} />
          <p className="min-w-0 flex-1 truncate text-caption text-secondary">
            <span className="font-semibold text-foreground"><HolderName of={l.userId}>{l.name}</HolderName></span> {l.body}
          </p>
          {l.side && <Badge tone={l.side}>{l.side}</Badge>}
        </div>
      ))}
    </div>
  );
}
