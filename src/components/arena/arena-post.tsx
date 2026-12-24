"use client";

import Link from "next/link";
import { useEffect, useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { useCurrentUser } from "@/components/current-user-provider";
import { RivalCharacter } from "@/components/rival-character";
import { openAuthModal } from "@/lib/auth-modal-store";
import { deletePost, fetchPost, fetchThread, setReaction } from "@/lib/arena/data";
import { ARENA_POST_FAILED, ARENA_POSTED, openArenaComposer, type FailedDetail, type PostedDetail } from "@/lib/arena/composer-store";
import { toggleReaction, type ArenaEmoji, type ArenaItem, type PostItem, type ReceiptItem } from "@/lib/arena/model";
import { patchCachedPost } from "@/lib/arena/feed-cache";
import { useRetry } from "@/lib/use-retry";
import { LoadFailed } from "@/components/empty-rooms";
import { PostCard, type CardActions } from "./arena-cards";
import { reportContent, type ReportReason } from "@/lib/report";

const handle = (p: PostItem) => (p.author.username ? `@${p.author.username}` : p.author.name);

// A post's own page, X-style: the post big at the top with its time and
// views, a "Post your reply" bar, then every reply as a full post.
export function ArenaPost({
  postId,
  initial = null,
  waiting = false,
}: {
  postId: string;
  /** What the server already read (or the feed already had). `replies: null` = still to come. */
  initial?: { post: PostItem | null; replies: PostItem[] | null } | null;
  /** Standing in while the page itself is on its way: nothing is fetched twice. */
  waiting?: boolean;
}) {
  const me = useCurrentUser();
  const router = useRouter();
  const [post, setPost] = useState<PostItem | null | undefined>(initial ? initial.post : undefined);
  const [replies, setReplies] = useState<PostItem[] | null>(initial?.replies ?? null);
  const [failed, setFailed] = useState(false);
  const { attempt, retry } = useRetry(failed);
  const needPost = !waiting && initial === null;
  const needReplies = !waiting && !initial?.replies;
  const viewerId = me?.id ?? null;

  useEffect(() => {
    if (!needPost && !needReplies) return;
    let live = true;
    void Promise.all([needPost ? fetchPost(postId, viewerId) : undefined, needReplies ? fetchThread(postId, viewerId) : undefined]).then(
      ([p, r]) => {
        if (!live) return;
        if (p !== undefined) setPost(p);
        if (r) setReplies(r);
        setFailed(false);
      },
      () => live && setFailed(true),
    );
    return () => {
      live = false;
    };
  }, [postId, viewerId, needPost, needReplies, attempt]);

  // Replies you post show at once (and come off again if refused).
  useEffect(() => {
    const posted = (e: Event) => {
      const item = (e as CustomEvent<PostedDetail>).detail.item;
      if (item.parentId !== postId) return;
      setReplies((list) => [...(list ?? []), item]);
      setPost((p) => (p ? { ...p, replies: p.replies + 1 } : p));
    };
    const failed = (e: Event) => {
      const id = (e as CustomEvent<FailedDetail>).detail.id;
      setReplies((list) => {
        if (!list?.some((r) => r.id === id)) return list;
        setPost((p) => (p ? { ...p, replies: Math.max(0, p.replies - 1) } : p));
        return list.filter((r) => r.id !== id);
      });
    };
    window.addEventListener(ARENA_POSTED, posted);
    window.addEventListener(ARENA_POST_FAILED, failed);
    return () => {
      window.removeEventListener(ARENA_POSTED, posted);
      window.removeEventListener(ARENA_POST_FAILED, failed);
    };
  }, [postId]);

  const actions: CardActions = useMemo(() => {
    const reply = (mention?: string) => {
      if (!me) return openAuthModal({ next: `/arena/p/${postId}` });
      if (!post) return;
      openArenaComposer({ replyTo: { id: post.id, name: post.author.name, username: post.author.username, body: post.body }, body: mention ? `${mention} ` : undefined });
    };
    return {
      viewerId: me?.id ?? null,
      names: {},
      onMatch: () => router.push("/arena"),
      onTake: () => {},
      onReply: (item: PostItem | ReceiptItem) => reply(item.id !== post?.id && item.kind === "post" ? handle(item) : undefined),
      onReact: (item: ArenaItem, emoji: ArenaEmoji) => {
        if (!me) return openAuthModal({ next: `/arena/p/${postId}` });
        const on = !item.mine.includes(emoji);
        const flipPost = (p: PostItem | null | undefined) => (p && p.id === item.id ? toggleReaction(p, emoji) : p);
        const flipReplies = (list: PostItem[] | null) => list?.map((r) => (r.id === item.id ? toggleReaction(r, emoji) : r)) ?? null;
        const flip = () => {
          setPost(flipPost);
          setReplies(flipReplies);
          patchCachedPost(item.id, (i) => toggleReaction(i, emoji)); // the feed behind shows it too
        };
        flip();
        void setReaction({ kind: "post", id: item.id }, emoji, on).then((ok) => {
          if (!ok) flip();
        });
      },
      onSignIn: () => openAuthModal({ next: `/arena/p/${postId}` }),
      onReport: (item: PostItem, reason: ReportReason) => {
        void reportContent("post", item.id, reason);
        patchCachedPost(item.id, () => null);
        if (item.id === post?.id) {
          router.push("/arena");
          return;
        }
        setReplies((list) => list?.filter((r) => r.id !== item.id) ?? null);
      },
      onDelete: async (item: PostItem) => {
        if (item.id === post?.id) {
          if (await deletePost(item.id)) {
            patchCachedPost(item.id, () => null);
            router.push("/arena");
          }
          return;
        }
        setReplies((list) => list?.filter((r) => r.id !== item.id) ?? null);
        setPost((p) => (p ? { ...p, replies: Math.max(0, p.replies - 1) } : p));
        await deletePost(item.id);
      },
    };
  }, [me, post, postId, router]);

  return (
    <div>
      <div className="flex items-center gap-4">
        <button type="button" onClick={() => (window.history.length > 1 ? router.back() : router.push("/arena"))} aria-label="Back" className="flex h-9 w-9 items-center justify-center rounded-full text-foreground hover:bg-foreground/10">
          <svg width="18" height="18" viewBox="0 0 20 20" aria-hidden>
            <path d="M12.5 4 6.5 10l6 6" stroke="currentColor" strokeWidth="1.9" fill="none" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
        </button>
        <h1 className="text-title-3 font-display text-foreground">Post</h1>
      </div>

      {/* No box around the thread: the post sits on the page, one hairline
          before the replies, and the replies divided only from each other. */}
      <div className="-mx-4 mt-2 md:mx-0">
        {post === undefined && (failed ? <LoadFailed what="post" onRetry={retry} /> : <div className="h-40 skeleton" />)}
        {post === null && <p className="px-4 py-14 text-center text-body text-secondary">This post isn&apos;t here any more.</p>}
        {post && (
          <>
            {post.parentId && (
              <Link href={`/arena/p/${post.parentId}`} className="block px-4 pt-2 text-label text-secondary hover:text-foreground">
                ↑ See the post this replies to
              </Link>
            )}
            <PostCard item={post} actions={actions} variant="detail" />
            {/* Reply: a soft field, not another ruled row. */}
            <div className="px-4 pb-4 pt-1">
              <button
                type="button"
                onClick={() => actions.onReply?.(post)}
                className="flex w-full items-center gap-3 rounded-full bg-surface py-1.5 pl-1.5 pr-1.5 text-left transition-colors hover:bg-surface-elevated"
              >
                {me ? <RivalCharacter name={me.displayName} imageUrl={me.avatarUrl} size={32} /> : <span className="h-8 w-8 shrink-0 rounded-full bg-foreground/10" />}
                <span className="flex-1 text-body text-tertiary">{me ? "Post your reply" : "Sign in to reply"}</span>
                <span className="rounded-full bg-yes px-4 py-1.5 text-label font-semibold text-white">Reply</span>
              </button>
            </div>
            <div className="divide-y divide-divider border-t border-divider">
              {replies === null && (failed ? <LoadFailed what="replies" onRetry={retry} /> : <div className="h-20 skeleton" />)}
              {replies?.map((r) => (
                <div key={r.id} className="chat-row-enter">
                  <PostCard item={r} actions={actions} variant="reply" replyingTo={handle(post)} />
                </div>
              ))}
              {replies?.length === 0 && (
                <div className="px-6 py-10 text-center">
                  <p className="text-body font-semibold text-foreground">No replies yet</p>
                  <p className="mt-1 text-label text-secondary">Back it, fade it, or tell them why they&apos;re wrong.</p>
                </div>
              )}
            </div>
          </>
        )}
      </div>
    </div>
  );
}
