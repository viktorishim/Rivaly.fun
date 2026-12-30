import { atLeast, requireAdmin } from "@/lib/admin/guard";
import { db, displayName } from "@/lib/admin/data";
import { GIFT_CAMPAIGN } from "@/lib/gifts/campaign";
import { GIFTS_FLAG } from "@/lib/gifts/hold";
import { Kpi, KpiGrid, PageHeader, Section, Tabs, when } from "@/components/admin/ui";
import { ActionButton, AddAdminForm, FaucetForm, FeesForm, FlagSwitch, GiftForm, LimitsForm, MoneyTeamForm, NetworkForm, SignupGrantForm, SmallAction } from "@/components/admin/admin-forms";
import { addAdmin, addMoneyTeam, countGift, sendGiftTo, sendGiftToAll, removeAdmin, removeMoneyTeam, setFeatureFlag, setMoneyPaused, setTeamOnly, switchNetwork, testResultAlert, updateFees, updateFaucet, updateLimits, updateSignupGrant } from "@/app/admin/actions";
import { moneyPaused, networkChecks, switchBlockers, syncNetwork } from "@/lib/chain/network";
import { isMoneyFlag, teamOnly } from "@/lib/chain/team";
import { elysiumWelcomeStatus } from "@/lib/grants/signup-elysium";
import { chainConfig } from "@/lib/chain/config";
import { roomsWithMatches } from "@/lib/settlement/room-match";

// The controls: fees (owner), limits, feature flags (real switches the app
// enforces), and who can use this area. Every change asks for a reason and
// lands in the audit log.

/** The time this page was rendered. */
const now = () => Date.now();

/** Grant dollars sent (or in flight) since midnight UTC — the number the daily cap counts. */
async function sentToday(): Promise<number | null> {
  const midnight = new Date();
  midnight.setUTCHours(0, 0, 0, 0);
  const { data } = await db().from("signup_grants").select("cents").neq("status", "failed").gte("created_at", midnight.toISOString());
  return data ? data.reduce((t, g) => t + Number(g.cents), 0) : null;
}

/** Faucet dollars topped up (or in flight) since midnight UTC — what its daily cap counts. */
async function faucetSentToday(): Promise<number | null> {
  const midnight = new Date();
  midnight.setUTCHours(0, 0, 0, 0);
  const { data } = await db().from("faucet_claims").select("cents").neq("status", "failed").gte("created_at", midnight.toISOString());
  return data ? data.reduce((t, g) => t + Number(g.cents), 0) : null;
}

const TABS = [
  { id: "platform", label: "Fees & limits" },
  { id: "gift", label: "Gift" },
  { id: "flags", label: "Feature flags" },
  { id: "admins", label: "Admins" },
  { id: "network", label: "Network" },
];

const dollars = (cents: number | null | undefined): string => (cents ? String(cents / 100) : "");

/** Rooms that still hold a switch back, soonest match first. */
async function openRooms(): Promise<{ id: string; title: string; detail: string }[]> {
  const rooms = await roomsWithMatches(db(), { statuses: ["open", "live"] });
  return rooms
    .sort((a, b) => (a.match?.kickoff_at ?? "").localeCompare(b.match?.kickoff_at ?? ""))
    .map((r) => ({
      id: r.id,
      title: r.prediction,
      detail: [r.match && `${r.match.home_team} v ${r.match.away_team}, ${when(r.match.kickoff_at)}`, `${r.people} in`, r.resolvedOutcome && "paying out now"].filter(Boolean).join(" · "),
    }));
}

export default async function SettingsPage({ searchParams }: { searchParams: Promise<{ tab?: string }> }) {
  const me = await requireAdmin();
  const { tab = "platform" } = await searchParams;
  const admin = db();

  if (tab === "flags") {
    const { data: flags } = await admin.from("feature_flags").select("key, enabled, description, updated_at").order("key");
    return (
      <div>
        <PageHeader title="Settings" />
        <Tabs tabs={TABS} active={tab} base="/admin/settings" />
        <p className="mb-3 text-label text-secondary">Each switch is enforced by the app and the database — turning one on takes effect immediately for everyone.</p>
        <div className="rounded-card bg-surface edge">
          {((flags ?? []) as { key: string; enabled: boolean; description: string; updated_at: string }[]).filter((f) => !isMoneyFlag(f.key)).map((f) =>
            atLeast(me.role, "admin") ? (
              <FlagSwitch key={f.key} label={f.key} description={`${f.description} · changed ${when(f.updated_at)}`} enabled={f.enabled} action={setFeatureFlag.bind(null, f.key)} />
            ) : (
              <div key={f.key} className="border-b border-line px-4 py-3 text-label last:border-0">
                <span className="font-mono">{f.key}</span> — {f.enabled ? "ON" : "off"}
              </div>
            ),
          )}
        </div>
      </div>
    );
  }

  if (tab === "gift") {
    await syncNetwork(true);
    const [wallet, { data: flag }, { data: rows }] = await Promise.all([
      elysiumWelcomeStatus().catch(() => null),
      admin.from("feature_flags").select("enabled").eq("key", GIFTS_FLAG).maybeSingle(),
      admin.from("stake_gifts").select("user_id, status, cents, expires_at, opened_at, room_id, updated_at").eq("campaign", GIFT_CAMPAIGN).limit(1000),
    ]);
    const gifts = (rows ?? []) as { user_id: string; status: string; cents: number; expires_at: string; opened_at: string | null; room_id: string | null; updated_at: string }[];
    const used = gifts.filter((g) => g.status === "used");
    const { data: later } = used.length
      ? await admin.from("entries").select("user_id, room_id, created_at").in("user_id", used.map((g) => g.user_id)).gte("created_at", used.map((g) => g.updated_at).sort()[0])
      : { data: [] };
    const again = used.filter((g) => ((later ?? []) as { user_id: string; room_id: string; created_at: string }[]).some((e) => e.user_id === g.user_id && e.room_id !== g.room_id && e.created_at > g.updated_at));
    const waiting = gifts.filter((g) => g.status === "ready" && +new Date(g.expires_at) > now());
    const needed = waiting.reduce((t, g) => t + Number(g.cents), 0);
    return (
      <div>
        <PageHeader title="Settings" subtitle="A $1 free stake for founders rooms, for 5 days" />
        <Tabs tabs={TABS} active={tab} base="/admin/settings" />
        <KpiGrid>
          <Kpi label="Switch" value={flag?.enabled ? "On" : "Off"} sub="stake_gifts, in Feature flags" tone={flag?.enabled ? "neutral" : "warn"} />
          <Kpi label="Sent" value={String(gifts.length)} sub={`${gifts.filter((g) => g.opened_at).length} opened`} />
          <Kpi label="Used" value={String(used.length)} sub={`${waiting.length} still have it`} />
          <Kpi label="Staked again" value={String(again.length)} sub="another room, after the gift" />
          <Kpi
            label="Gift wallet"
            value={wallet ? `$${(wallet.usdcCents / 100).toFixed(2)}` : "Not set up"}
            sub={wallet ? <span className="break-all">{`${wallet.hype.toFixed(3)} HYPE · ${wallet.address}`}</span> : "its key isn't on the server"}
            tone={!wallet || wallet.usdcCents < needed || wallet.hype < 0.005 ? "warn" : "neutral"}
          />
        </KpiGrid>
        <div className="mt-4">{atLeast(me.role, "owner") ? <GiftForm one={sendGiftTo} count={countGift} all={sendGiftToAll} /> : <p className="text-label text-secondary">Only an owner can send gifts.</p>}</div>
      </div>
    );
  }

  if (tab === "network") {
    const network = await syncNetwork(true);
    const target = network === "mainnet" ? "testnet" : "mainnet";
    const [pause, checks, blockers, rooms, limited, { data: team }] = await Promise.all([
      moneyPaused(),
      networkChecks(target),
      switchBlockers(target),
      openRooms(),
      teamOnly(admin),
      admin.from("money_team").select("user_id, profile:profiles!money_team_user_id_fkey(username)").order("added_at"),
    ]);
    const members = ((team ?? []) as unknown as { user_id: string; profile: { username: string } | null }[]).map((m) => ({ id: m.user_id, username: m.profile?.username ?? "?" }));
    return (
      <div>
        <PageHeader title="Settings" subtitle="Testnet or mainnet: one switch, slow on purpose" />
        <Tabs tabs={TABS} active={tab} base="/admin/settings" />
        {atLeast(me.role, "owner") ? (
          <div className="flex flex-col gap-4">
          <NetworkForm
            network={network}
            paused={pause.paused}
            pausedSince={pause.since}
            checks={checks}
            blockers={blockers}
            openRooms={rooms}
            pauseAction={setMoneyPaused}
            switchAction={switchNetwork}
          />
          <MoneyTeamForm teamOnly={limited} members={members} setAction={setTeamOnly} addAction={addMoneyTeam} removeAction={removeMoneyTeam} />
          <div className="rounded-card bg-surface p-4 edge">
            <p className="mb-3 text-label text-foreground">
              Result alerts <span className="text-secondary">When a real-money room&apos;s result is posted, the private Telegram chat gets the score, the pool and a Hold button.</span>
            </p>
            <ActionButton label="Send a test alert" reason={false} action={testResultAlert} />
          </div>
          </div>
        ) : (
          <p className="text-label text-secondary">Rivaly is on {network}. Only an owner can pause money or switch networks.</p>
        )}
        <p className="mt-3 text-caption text-secondary">
          To switch: pause money, wait 2 minutes, let every open room settle or refund it, then switch. Money stays paused on the new network until you resume it.
        </p>
      </div>
    );
  }

  if (tab === "admins") {
    const { data: admins } = await admin.from("admins").select("user_id, role, created_at, profile:profiles!admins_user_id_fkey(username, display_name)").order("created_at");
    return (
      <div>
        <PageHeader title="Settings" />
        <Tabs tabs={TABS} active={tab} base="/admin/settings" />
        <div className="mb-4 rounded-card bg-surface edge">
          {((admins ?? []) as unknown as { user_id: string; role: string; created_at: string; profile: { username: string; display_name: string } | null }[]).map((a) => (
            <div key={a.user_id} className="flex items-center justify-between border-b border-line px-4 py-3 text-label last:border-0">
              <span>
                {a.profile ? displayName(a.profile) : "?"} <span className="text-secondary">@{a.profile?.username}</span> · <span className="text-foreground">{a.role}</span>
                <span className="text-secondary"> · since {when(a.created_at)}</span>
              </span>
              {atLeast(me.role, "owner") && a.user_id !== me.userId && <SmallAction label="remove" action={removeAdmin.bind(null, a.user_id)} />}
            </div>
          ))}
        </div>
        {atLeast(me.role, "owner") ? (
          <AddAdminForm action={addAdmin} />
        ) : (
          <p className="text-label text-secondary">Only an owner can add or remove admins.</p>
        )}
        <p className="mt-3 text-caption text-secondary">Moderator: reports, content, suspensions, notes, flags. Admin: + bans, room controls, feature flags, limits. Owner: + fees, withdrawing Rivaly&apos;s fees, admins.</p>
      </div>
    );
  }

  const elysiumOn = chainConfig() !== null;
  const [grantsToday, elysiumWelcome, faucetToday] = await Promise.all([
    sentToday(),
    elysiumOn ? elysiumWelcomeStatus().catch(() => null) : Promise.resolve(null),
    elysiumOn ? faucetSentToday() : Promise.resolve(null),
  ]);
  const { data: s } = await admin.from("platform_settings").select("fees_enabled, rivaly_fee_bps, host_fee_bps, fee_wallet, max_stake_cents, max_open_cents_per_user, signup_grant_enabled, signup_grant_cents, signup_grant_daily_cap_cents, faucet_enabled, faucet_cents, faucet_cooldown_hours, faucet_daily_cap_cents, updated_at").eq("id", true).maybeSingle();
  return (
    <div>
      <PageHeader title="Settings" subtitle={s?.updated_at ? `Last changed ${when(s.updated_at)}` : undefined} />
      <Tabs tabs={TABS} active={tab} base="/admin/settings" />
      <div className="grid gap-6 lg:grid-cols-2">
        <Section title="Fees">
          {atLeast(me.role, "owner") ? (
            <FeesForm
              initial={{ enabled: Boolean(s?.fees_enabled), rivalyBps: s?.rivaly_fee_bps ?? 300, hostBps: s?.host_fee_bps ?? 200, wallet: s?.fee_wallet ?? "" }}
              action={updateFees}
            />
          ) : (
            <p className="rounded-card bg-surface p-4 text-label edge">
              Fees {s?.fees_enabled ? "on" : "off"}: {(s?.rivaly_fee_bps ?? 0) / 100}% Rivaly + {(s?.host_fee_bps ?? 0) / 100}% host. Only an owner can change them.
            </p>
          )}
        </Section>
        <Section title="Limits">
          {atLeast(me.role, "admin") ? (
            <LimitsForm initial={{ stake: dollars(s?.max_stake_cents), open: dollars(s?.max_open_cents_per_user) }} action={updateLimits} />
          ) : (
            <p className="rounded-card bg-surface p-4 text-label edge">Largest stake: {s?.max_stake_cents ? `$${s.max_stake_cents / 100}` : "no cap"}.</p>
          )}
        </Section>
        <Section title="Sign-up grant" hint="Sent once per account and wallet from the Elysium welcome wallet (ELYSIUM_WELCOME_KEY) — never the contract.">
          {!elysiumWelcome && (
            <p className="mb-3 text-caption text-danger-red">ELYSIUM_WELCOME_KEY isn&apos;t set, so nothing is sent yet.</p>
          )}
          {elysiumWelcome && (
            <p className="mb-3 text-caption text-secondary">
              Elysium welcome wallet {elysiumWelcome.address.slice(0, 6)}…{elysiumWelcome.address.slice(-4)}: $
              {(elysiumWelcome.usdcCents / 100).toFixed(2)} test USDC · {elysiumWelcome.hype.toFixed(4)} HYPE
              {grantsToday !== null && ` · $${(grantsToday / 100).toFixed(2)} sent today`}
              {(elysiumWelcome.usdcCents < 2_000 || elysiumWelcome.hype < 0.005) && <span className="text-danger-red"> · running low, top it up</span>}
            </p>
          )}
          {atLeast(me.role, "owner") ? (
            <SignupGrantForm
              initial={{ enabled: s?.signup_grant_enabled ?? true, dollars: String((s?.signup_grant_cents ?? 500) / 100), dailyCapDollars: String((s?.signup_grant_daily_cap_cents ?? 25000) / 100) }}
              action={updateSignupGrant}
            />
          ) : (
            <p className="rounded-card bg-surface p-4 text-label edge">
              {s?.signup_grant_enabled ? `New accounts get $${((s?.signup_grant_cents ?? 0) / 100).toFixed(2)}.` : "Off."} Only an owner can change it.
            </p>
          )}
        </Section>
        {elysiumOn && (
          <Section title="Test USDC faucet" hint="Testnet only — remove before mainnet. Sent from the Elysium welcome wallet, never escrow.">
            {faucetToday !== null && <p className="mb-3 text-caption text-secondary">${(faucetToday / 100).toFixed(2)} topped up today.</p>}
            {atLeast(me.role, "owner") ? (
              <FaucetForm
                initial={{
                  enabled: Boolean(s?.faucet_enabled),
                  dollars: String((s?.faucet_cents ?? 1000) / 100),
                  cooldownHours: String(s?.faucet_cooldown_hours ?? 24),
                  dailyCapDollars: String((s?.faucet_daily_cap_cents ?? 50000) / 100),
                }}
                action={updateFaucet}
              />
            ) : (
              <p className="rounded-card bg-surface p-4 text-label edge">
                {s?.faucet_enabled ? `$${((s?.faucet_cents ?? 0) / 100).toFixed(2)} every ${s?.faucet_cooldown_hours}h.` : "Off."} Only an owner can change it.
              </p>
            )}
          </Section>
        )}
      </div>
    </div>
  );
}
