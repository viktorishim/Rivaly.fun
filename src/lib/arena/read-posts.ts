// Reading posts, with whichever client the caller has: the browser's, the
// server's, or the shared one for signed-out visitors.

import type { SupabaseClient } from "@supabase/supabase-js";
import type { ChatAttachment } from "@/lib/supabase/message-mapper";
import { displayName, type ArenaAuthor, type ArenaEmoji, type PostItem, type Side } from "./model";

export interface Reply {
  id: string;
  author: ArenaAuthor;
  body: string;
  attachment: ChatAttachment | null;
  at: string;
}

export type AuthorRow = { id: string; username: string | null; display_name: string; avatar_url: string | null } | null;
export const author = (a: AuthorRow, id: string): ArenaAuthor => ({ id, username: a?.username ?? null, name: displayName(a?.display_name, a?.username), avatar: a?.avatar_url ?? null });

/** A post's replies as full posts (X-style thread), oldest first, with their reactions and views. */
export async function readThread(supabase: SupabaseClient, postId: string, viewerId: string | null): Promise<PostItem[]> {
  const { data, error } = await supabase
    .from("posts")
    .select("id, body, attachment, created_at, author_id, reply_count, view_count, author:profiles!posts_author_id_fkey(id, username, display_name, avatar_url)")
    .eq("parent_id", postId)
    .order("created_at", { ascending: true })
    .limit(200);
  if (error) throw new Error(error.message);
  type Row = { id: string; body: string; attachment: ChatAttachment | null; created_at: string; author_id: string; reply_count: number; view_count: number; author: AuthorRow };
  const rows = (data ?? []) as unknown as Row[];
  const counts = new Map<string, Record<string, number>>();
  const mine = new Map<string, ArenaEmoji[]>();
  if (rows.length > 0) {
    const { data: rx } = await supabase.from("arena_reactions").select("target_id, emoji, user_id").eq("target_kind", "post").in("target_id", rows.map((r) => r.id));
    for (const x of (rx ?? []) as { target_id: string; emoji: ArenaEmoji; user_id: string }[]) {
      const c = counts.get(x.target_id) ?? {};
      c[x.emoji] = (c[x.emoji] ?? 0) + 1;
      counts.set(x.target_id, c);
      if (x.user_id === viewerId) mine.set(x.target_id, [...(mine.get(x.target_id) ?? []), x.emoji]);
    }
  }
  return rows.map((r) => ({
    kind: "post",
    id: r.id,
    at: r.created_at,
    author: author(r.author, r.author_id),
    body: r.body,
    attachment: r.attachment,
    side: null,
    match: null,
    room: null,
    momentId: null,
    replies: r.reply_count,
    views: r.view_count,
    parentId: postId,
    reactions: counts.get(r.id) ?? {},
    mine: mine.get(r.id) ?? [],
  }));
}

/** One post as a feed item (for its own page). */
export async function readPost(supabase: SupabaseClient, id: string, viewerId: string | null): Promise<PostItem | null> {
  const { data, error } = await supabase
    .from("posts")
    .select(
      "id, body, attachment, side, moment_id, reply_count, view_count, created_at, author_id, parent_id, match_id, room_id, author:profiles!posts_author_id_fkey(id, username, display_name, avatar_url)",
    )
    .eq("id", id)
    .maybeSingle();
  if (error && error.code !== "22P02") throw new Error(error.message); // not the same as "this post is gone"
  if (!data) return null;
  const r = data as unknown as {
    id: string; body: string; attachment: ChatAttachment | null; side: Side | null; moment_id: string | null; reply_count: number; view_count: number;
    created_at: string; author_id: string; parent_id: string | null; match_id: string | null; room_id: string | null; author: AuthorRow;
  };
  const [match, room, reactions] = await Promise.all([
    r.match_id ? supabase.from("matches").select("id, home_team, away_team, competition, sport_id, status, home_score, away_score, kickoff_at").eq("id", r.match_id).maybeSingle() : null,
    r.room_id ? supabase.from("money_rooms").select("id, prediction, status, pool_total_cents, yes_total_cents, no_total_cents, participant_count, resolved_outcome, match_id, settled_at").eq("id", r.room_id).maybeSingle() : null,
    supabase.from("arena_reactions").select("emoji, user_id").eq("target_kind", "post").eq("target_id", r.id),
  ]);
  const m = match?.data as Record<string, unknown> | null | undefined;
  const rm = room?.data as Record<string, unknown> | null | undefined;
  const counts: Record<string, number> = {};
  const mine: ArenaEmoji[] = [];
  for (const x of (reactions.data ?? []) as { emoji: ArenaEmoji; user_id: string }[]) {
    counts[x.emoji] = (counts[x.emoji] ?? 0) + 1;
    if (x.user_id === viewerId) mine.push(x.emoji);
  }
  return {
    kind: "post",
    id: r.id,
    at: r.created_at,
    author: author(r.author, r.author_id),
    body: r.body,
    attachment: r.attachment,
    side: r.side,
    momentId: r.moment_id,
    replies: r.reply_count,
    views: r.view_count,
    parentId: r.parent_id,
    reactions: counts,
    mine,
    match: m
      ? { id: m.id as string, home: m.home_team as string, away: m.away_team as string, competition: m.competition as string, sportId: (m.sport_id as number) ?? null, status: m.status as string, homeScore: (m.home_score as number) ?? null, awayScore: (m.away_score as number) ?? null, kickoffAt: m.kickoff_at as string }
      : null,
    room: rm
      ? { id: rm.id as string, prediction: rm.prediction as string, status: rm.status as string, pool: Number(rm.pool_total_cents), yes: Number(rm.yes_total_cents), no: Number(rm.no_total_cents), participants: rm.participant_count as number, outcome: (rm.resolved_outcome as string) ?? null, matchId: (rm.match_id as string) ?? null, settledAt: (rm.settled_at as string) ?? null }
      : null,
  };
}

export type AuthoredPost = Reply & { parentBody: string | null; parentId: string | null };

export async function readPostsByAuthor(supabase: SupabaseClient, authorId: string, replies: boolean): Promise<AuthoredPost[]> {
  let q = supabase
    .from("posts")
    .select("id, body, attachment, created_at, author_id, parent_id, parent:parent_id(body), author:profiles!posts_author_id_fkey(id, username, display_name, avatar_url)")
    .eq("author_id", authorId)
    .order("created_at", { ascending: false })
    .limit(50);
  q = replies ? q.not("parent_id", "is", null) : q.is("parent_id", null);
  const { data, error } = await q;
  if (error) throw new Error(error.message);
  type Row = { id: string; body: string; attachment: ChatAttachment | null; created_at: string; author_id: string; parent_id: string | null; parent: { body: string } | null; author: AuthorRow };
  return ((data ?? []) as unknown as Row[]).map((r) => ({
    id: r.id, body: r.body, attachment: r.attachment, at: r.created_at, author: author(r.author, r.author_id), parentId: r.parent_id, parentBody: r.parent?.body ?? null,
  }));
}
