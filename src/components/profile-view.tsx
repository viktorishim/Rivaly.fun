"use client";

import { HolderName } from "@/components/holders/holder-coin";
import { openTip } from "@/lib/tips/store";
import { useWallet } from "@/lib/wallet/wallet-context";
import { withRef } from "@/lib/referral";
import { useEffect, useState, useTransition } from "react";
import type { Profile, SocialLink } from "@/lib/types";
import { fetchCardNumbers, type CardNumbers } from "@/lib/player-card-client";
import { dollarsWithGift, useGift } from "@/lib/gifts/store";
import { useLiveWalletBalance } from "@/lib/wallet/use-live-balance";
import { formatUsdc } from "@/lib/wallet/format";
import { socialPlatformInfo } from "@/lib/social-platforms";
import { updateProfile } from "@/app/profile/actions";
import { cloudinaryAvatarUrl } from "@/lib/cloudinary";
import { siteUrl } from "@/lib/site";
import { HeadToHead } from "./profile/head-to-head";
import { FollowListSheet } from "./profile/follow-list-sheet";
import { ChallengeSheet } from "./profile/challenge-sheet";
import { Cover, ON_COVER } from "./profile/cover";
import { MiniCard } from "./profile/mini-card";
import { Chevron, RecordCard } from "./profile/record-card";
import { useHostStats } from "./profile/use-host-stats";
import { RivalCharacter } from "./rival-character";
import { RING_COLORS, hashToIndex } from "./avatar";
import { FollowButton } from "./follow-button";
import { ShareIcon, SettingsIcon } from "./icons";
import { ProfileAchievements } from "./profile-achievements";
import { ProfilePnlSheet } from "./profile-pnl";
import { ProfileCalls, useProfilePositions } from "./profile-positions";
import { ProfileReplies } from "./profile-replies";
import { ProfileActivity } from "./profile-activity";
import { ProfileEditSheet, BANNER_COLORS } from "./profile-edit-sheet";
import { ProfileSettingsSheet } from "./profile-settings-sheet";
import { RivalyScoreSheet } from "./rivaly-score-sheet";
import { Button, IconButton, ListGroup, ListRow, Tabs } from "./ui";

type ProfileTab = "calls" | "posts" | "replies";

function ShareButton({ name }: { name: string }) {
  const [copied, setCopied] = useState(false);
  async function share() {
    const url = withRef(siteUrl(window.location.pathname));
    try {
      if (navigator.share) {
        await navigator.share({ title: `${name} on Rivaly`, text: `${name}'s Rivaly card — think you can beat them?`, url });
        return;
      }
    } catch {
      return; // dismissed
    }
    await navigator.clipboard?.writeText(url).catch(() => undefined);
    setCopied(true);
    window.setTimeout(() => setCopied(false), 1500);
  }
  return (
    <IconButton size={36} className={ON_COVER} onClick={() => void share()} label={copied ? "Link copied" : "Share profile"}>
      <ShareIcon />
    </IconButton>
  );
}

/** A count you can tap to see the people: small text, a full-size tap area. */
function FollowCount({ n, label, onClick }: { n: number; label: string; onClick: () => void }) {
  return (
    <button type="button" onClick={onClick} className="relative before:absolute before:-inset-x-1 before:-inset-y-3 before:content-[''] hover:underline">
      <b className="font-semibold text-foreground">{n.toLocaleString()}</b> {label}
    </button>
  );
}

function SocialLinks({ links }: { links: SocialLink[] }) {
  if (links.length === 0) return null;
  const cls = "relative flex h-8 w-8 items-center justify-center rounded-full text-secondary edge transition-colors before:absolute before:-inset-1 before:content-[''] hover:text-foreground";
  return (
    <div className="mt-3 flex gap-3">
      {links.map((link) => {
        const info = socialPlatformInfo(link.platform);
        const url = info.buildUrl?.(link.handle);
        return url ? (
          <a key={link.platform} href={url} target="_blank" rel="noopener noreferrer" aria-label={`${info.label}: ${link.handle}`} className={cls}>
            <info.Icon />
          </a>
        ) : (
          <button key={link.platform} type="button" onClick={() => navigator.clipboard.writeText(link.handle)} aria-label={`Copy ${info.label} handle`} className={cls}>
            <info.Icon />
          </button>
        );
      })}
    </div>
  );
}

function WalletRow() {
  const live = useLiveWalletBalance();
  const free = useGift();
  return (
    <ListRow
      href="/wallet"
      title="Wallet"
      trailing={
        <span className="flex items-center gap-2 text-body font-semibold tabular-nums text-foreground">
          {live.isReal && live.hasLoaded ? formatUsdc(dollarsWithGift(live.usdcBalance, free)) : "—"} <Chevron size={16} />
        </span>
      }
    />
  );
}

// Who they are, what to do about it (Challenge, or Edit on your own), their
// record, then every call they've made.
export function ProfileView({ profile, isSelf, initialFollowing = false }: { profile: Profile; isSelf: boolean; initialFollowing?: boolean }) {
  const [tab, setTab] = useState<ProfileTab>("calls");
  const [sheet, setSheet] = useState<"edit" | "settings" | "challenge" | "card" | "pnl" | null>(null);
  const [listTab, setListTab] = useState<"followers" | "following" | null>(null);
  const [displayName, setDisplayName] = useState(profile.displayName);
  const [bio, setBio] = useState(profile.bio ?? "");
  const [avatarUrl, setAvatarUrl] = useState(profile.avatarUrl);
  const [ringColor, setRingColor] = useState(profile.ringColor ?? RING_COLORS[hashToIndex(profile.id, RING_COLORS.length)]);
  const [ringChosen, setRingChosen] = useState(Boolean(profile.ringColor));
  const [bannerColor, setBannerColor] = useState(profile.bannerColor ?? BANNER_COLORS[hashToIndex(profile.id, BANNER_COLORS.length)]);
  const [bannerUrl, setBannerUrl] = useState<string | null>(profile.bannerUrl ?? null);
  const [socialLinks, setSocialLinks] = useState<SocialLink[]>(profile.socialLinks);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [, startSaveTransition] = useTransition();
  const { tips } = useWallet();
  const close = () => setSheet(null);

  const positions = useProfilePositions(profile.id);
  const host = useHostStats(profile.id);
  // The real record, from settled public rooms (the same numbers as the card).
  const [card, setCard] = useState<CardNumbers | null | undefined>(undefined);
  useEffect(() => {
    let live = true;
    void fetchCardNumbers(profile.id).then((c) => live && setCard(c));
    return () => {
      live = false;
    };
  }, [profile.id]);

  // The sheet edits live in local state as you type; closing it (Save,
  // backdrop, swipe) saves everything — colours included. If the save is
  // refused, say so right under your name instead of pretending it worked.
  function closeEditSheet() {
    close();
    setSaveError(null);
    startSaveTransition(async () => {
      const res = await updateProfile({ displayName, bio, socialLinks, avatarUrl, bannerColor, ringColor, bannerUrl });
      if (!res.ok) setSaveError(res.error);
    });
  }

  return (
    <>
      <Cover url={bannerUrl} color={bannerColor}>
        <ShareButton name={displayName} />
        {isSelf && (
          <IconButton size={36} className={ON_COVER} onClick={() => setSheet("settings")} label="Settings">
            <SettingsIcon />
          </IconButton>
        )}
      </Cover>

      <div className="relative flex items-start justify-between md:px-4">
        <div
          className="-mt-11 flex h-[88px] w-[88px] items-center justify-center overflow-hidden rounded-full bg-surface-elevated outline outline-4 outline-background"
          style={ringChosen ? { outlineColor: ringColor, border: "4px solid var(--background)" } : undefined}
        >
          {avatarUrl ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img src={cloudinaryAvatarUrl(avatarUrl, 92)} alt={displayName} className="h-full w-full object-cover" />
          ) : (
            <RivalCharacter name={displayName} size={68} />
          )}
        </div>
        {card && (card.tier || isSelf) && (
          <div className="absolute right-0 top-0 -mt-9 md:right-4">
            <MiniCard card={card} onOpen={() => setSheet("card")} />
          </div>
        )}
      </div>

      <div className="md:flex md:items-end md:justify-between md:gap-6 md:px-4">
        <div className="min-w-0">
          <h1 className="mt-3 truncate font-display text-title-1 text-foreground"><HolderName of={profile.id}>{displayName}</HolderName></h1>
          {saveError && (
            <p role="alert" className="text-caption font-semibold text-no-ink">
              {saveError}{" "}
              <button type="button" onClick={() => setSheet("edit")} className="underline">
                Try again
              </button>
            </p>
          )}
          <div className="mt-1 flex flex-wrap items-center gap-x-2 text-body text-secondary">
            <span className="min-w-0 truncate">@{profile.username}</span>
            <span aria-hidden className="text-tertiary">·</span>
            <FollowCount n={profile.followerCount} label={profile.followerCount === 1 ? "follower" : "followers"} onClick={() => setListTab("followers")} />
            <span aria-hidden className="text-tertiary">·</span>
            <FollowCount n={profile.followingCount} label="following" onClick={() => setListTab("following")} />
          </div>
          {bio ? (
            <p className="mt-2 max-w-md break-words text-body text-foreground">{bio}</p>
          ) : isSelf ? (
            <button type="button" onClick={() => setSheet("edit")} className="relative mt-2 text-body text-yes-ink before:absolute before:-inset-x-1 before:-inset-y-3 before:content-['']">
              Add a bio
            </button>
          ) : null}
          <SocialLinks links={socialLinks} />
        </div>
        <div className={`mt-4 grid gap-2 md:mt-0 md:shrink-0 ${!isSelf && tips ? "grid-cols-3 md:w-96" : "grid-cols-2 md:w-72"}`}>
          {isSelf ? (
            <>
              <Button onClick={() => setSheet("edit")}>Edit profile</Button>
              <Button onClick={() => setSheet("card")}>Share card</Button>
            </>
          ) : (
            <>
              <Button variant="primary" onClick={() => setSheet("challenge")}>
                Challenge
              </Button>
              <FollowButton profileId={profile.id} initialFollowing={initialFollowing} variant="secondary" />
              {tips && <Button onClick={() => openTip({ id: profile.id, name: profile.displayName, avatar: profile.avatarUrl, username: profile.username })}>Tip</Button>}
            </>
          )}
        </div>
      </div>

      <RecordCard card={card} host={host} isSelf={isSelf} onOpenPnl={isSelf ? () => setSheet("pnl") : undefined}>
        {!isSelf && <HeadToHead other={{ id: profile.id, name: profile.displayName, username: profile.username, avatarUrl: profile.avatarUrl }} />}
      </RecordCard>

      {/* Only you see these: your money and your achievements. */}
      {isSelf && (
        <ListGroup className="mt-3">
          <WalletRow />
          <ProfileAchievements
            profile={profile}
            isSelf={isSelf}
            stats={{ played: card?.played ?? 0, wins: card?.wins ?? 0, profit: card?.profit ?? 0, joined: positions.items.length }}
          />
        </ListGroup>
      )}

      <div className="mt-6">
        <Tabs
          tabs={[
            { id: "calls", label: "Calls", count: positions.items.length || undefined },
            { id: "posts", label: "Posts" },
            { id: "replies", label: "Replies" },
          ]}
          value={tab}
          onChange={setTab}
        />
        {tab === "calls" && <ProfileCalls {...positions} isSelf={isSelf} />}
        {tab === "posts" && (
          <div className="mt-4">
            <ProfileActivity profileId={profile.id} />
          </div>
        )}
        {tab === "replies" && (
          <div className="mt-4">
            <ProfileReplies profileId={profile.id} />
          </div>
        )}
      </div>

      <FollowListSheet
        profileId={profile.id}
        name={displayName}
        tab={listTab}
        counts={{ followers: profile.followerCount, following: profile.followingCount }}
        onClose={() => setListTab(null)}
      />
      <RivalyScoreSheet open={sheet === "card"} onClose={close} profile={{ ...profile, displayName }} card={card} />
      {!isSelf && <ChallengeSheet open={sheet === "challenge"} onClose={close} username={profile.username} name={displayName} />}
      {isSelf && (
        <>
          <ProfilePnlSheet open={sheet === "pnl"} onClose={close} />
          <ProfileEditSheet
            open={sheet === "edit"}
            onClose={closeEditSheet}
            displayName={displayName}
            onDisplayNameChange={setDisplayName}
            bio={bio}
            onBioChange={setBio}
            avatarUrl={avatarUrl}
            onAvatarUrlChange={setAvatarUrl}
            ringColor={ringColor}
            onRingColorChange={(c) => {
              setRingColor(c);
              setRingChosen(true);
            }}
            bannerColor={bannerColor}
            onBannerColorChange={setBannerColor}
            bannerUrl={bannerUrl}
            onBannerUrlChange={setBannerUrl}
            socialLinks={socialLinks}
            onSocialLinksChange={setSocialLinks}
          />
          <ProfileSettingsSheet open={sheet === "settings"} onClose={close} createdAt={profile.createdAt} />
        </>
      )}
    </>
  );
}
