import { SiteFooter } from "@/components/seo/site-footer";
import { pageMeta } from "@/lib/seo";

// The roadmap: six stages on one line, each broken into small steps.
// Finished stages fold up, so the page opens on what comes next.
// A step is ticked, with its month, only once people can use it. Stages still
// to come carry a rough part of the year, never a day.
// Linked from the footers only, not the menu or the company tabs.

export const metadata = pageMeta({
  title: "Roadmap",
  description:
    "What Rivaly has built and what comes next in 2027: rooms from your group chat, an independent audit, leaderboard competitions, referral bonuses and local payments.",
  path: "/roadmap",
  picture: "roadmap",
});

type State = "done" | "now" | "next" | "later";
type Step = { title: string; body: string; when?: string };
type Stage = { id: string; title: string; state: State; when: string; steps: Step[] };

const LABEL: Record<State, string> = { done: "Done", now: "Now", next: "Next", later: "Later" };

const STAGES: Stage[] = [
  {
    id: "start",
    title: "The start",
    state: "done",
    when: "Sep to Dec 2026",
    steps: [
      { title: "Live match rooms", body: "Pick a side, chat and watch the match together.", when: "Sep 2026" },
      { title: "The live stadium", body: "Both sides fight for the stands as the match swings.", when: "Sep 2026" },
      { title: "The Arena", body: "Post predictions, join free leagues and climb the leaderboard.", when: "Sep 2026" },
      { title: "Automatic payouts", body: "Winners are paid once the result is in.", when: "Oct 2026" },
      { title: "Hosts earn 2%", body: "Open a room and get 2% of what its winners make.", when: "Oct 2026" },
      { title: "Testnet", body: "Everyone could try Rivaly with test money first.", when: "Dec 2026" },
    ],
  },
  {
    id: "real-money",
    title: "Real money",
    state: "done",
    when: "Dec 2026",
    steps: [
      { title: "Mainnet", body: "Rooms with real money, open to everyone.", when: "Dec 2026" },
      { title: "12 more networks", body: "Add money from Base, Solana, Ethereum and others.", when: "Dec 2026" },
      { title: "Withdrawal PIN", body: "Every withdrawal needs your own 4‑digit PIN.", when: "Dec 2026" },
      { title: "Tips", body: "Send USDC to anyone on Rivaly with just their username.", when: "Dec 2026" },
      { title: "$RIVALY token", body: "Our community token, live on Elysium.", when: "Dec 2026" },
      { title: "First $RIVALY burn", body: "Bought from the market, then destroyed for good.", when: "Dec 2026" },
    ],
  },
  {
    id: "group-chat",
    title: "Your group chat",
    state: "next",
    when: "Early 2027",
    steps: [
      { title: "Ref in Telegram", body: "Ref is our referee bot. Someone makes a call in the chat, and Ref replies with a room your friends can join." },
      { title: "Ref in WhatsApp", body: "The same referee, in the chats where most friends already argue." },
      { title: "Rematch", body: "One tap opens a new room with the same people." },
    ],
  },
  {
    id: "safer",
    title: "Safer and fairer",
    state: "later",
    when: "First half of 2027",
    steps: [
      { title: "First holder vote", body: "People who hold $RIVALY help choose what we add next.", when: "Planned for January" },
      { title: "Independent audit", body: "Outside experts check the contracts that hold the money, and we publish their report." },
      { title: "Key export", body: "Save your wallet’s private key, so you can open the same wallet in another app." },
      { title: "Your own limits", body: "Set how much you can stake, or take a break, in Settings." },
    ],
  },
  {
    id: "compete",
    title: "Compete and earn",
    state: "later",
    when: "Mid 2027",
    steps: [
      { title: "Leaderboard competitions", body: "Free to enter, with prizes. You rank by how often you’re right, not by how much you stake." },
      { title: "Referral bonus", body: "Bring a friend to Rivaly and earn when they play." },
      { title: "Tournament specials", body: "Competitions made for the big cups and finals." },
      { title: "Season champions", body: "The best predictors of each season, kept on their profiles." },
    ],
  },
  {
    id: "bigger",
    title: "Bigger Rivaly",
    state: "later",
    when: "Late 2027",
    steps: [
      { title: "Local payments", body: "Add and withdraw money in your own currency." },
      { title: "More competitions", body: "More cups and more leagues to predict." },
      { title: "New ways to predict", body: "Fresh questions to ask about a match." },
      { title: "Predict from the chat", body: "Join a room without leaving your group." },
    ],
  },
];

export default function RoadmapPage() {
  return (
    <main className="mx-auto min-w-0 max-w-5xl px-4 pb-12 pt-3 md:px-6 md:pt-8">
      <div className="mt-8 md:mt-10 lg:grid lg:grid-cols-[minmax(0,4fr)_minmax(0,6fr)] lg:gap-16">
        <header className="lg:sticky lg:top-[calc(var(--header-height)+48px)] lg:self-start">
          <h1 className="font-display text-display text-foreground">Roadmap</h1>
          <p className="mt-3 max-w-xs text-balance text-body-lg text-secondary">What we&rsquo;ve built, what&rsquo;s next, and where 2027 takes us.</p>
          <p className="mt-4 max-w-xs text-pretty text-body text-secondary">Timing is our plan and it can move. We only tick a step once you can use it.</p>
        </header>

        <ol className="mt-12 lg:mt-2">
          {STAGES.map((stage, i) => {
            const last = i === STAGES.length - 1;
            const open = stage.state !== "done";
            return (
              <li key={stage.id} className={`relative pl-14 ${last ? "" : "pb-12"}`}>
                {!last && <Track solid={stage.state === "done"} />}
                <Marker state={stage.state} number={i + 1} />
                <details open={open} className="group">
                  <summary className="press-row -mx-2 flex cursor-pointer list-none items-start justify-between gap-4 rounded-control px-2 [&::-webkit-details-marker]:hidden">
                    <div className="min-w-0">
                      <h2 className="font-display text-title-1 text-foreground">{stage.title}</h2>
                      <span className="mt-1 block text-label text-secondary">
                        <span className={stage.state === "done" || stage.state === "now" ? "font-semibold text-yes-ink" : "font-semibold text-foreground"}>{LABEL[stage.state]}</span>
                        {" · "}
                        {stage.when}
                        {stage.state === "done" && ` · ${stage.steps.length} steps`}
                      </span>
                    </div>
                    <Chevron />
                  </summary>
                  <ul className="mt-4">
                    {stage.steps.map((step) => (
                      <li key={step.title} className="border-t border-line py-4 last:pb-0">
                        <div className="flex items-baseline justify-between gap-4">
                          <h3 className="text-body-lg font-semibold text-foreground">{step.title}</h3>
                          {step.when && <span className="shrink-0 text-caption tabular-nums text-secondary">{step.when}</span>}
                        </div>
                        <p className="mt-1 max-w-md text-pretty text-body text-secondary">{step.body}</p>
                      </li>
                    ))}
                  </ul>
                </details>
              </li>
            );
          })}
        </ol>
      </div>

      <SiteFooter />
    </main>
  );
}

/** The line between stages: blue where we've been, quiet where we haven't. */
function Track({ solid }: { solid: boolean }) {
  return <span aria-hidden className={`absolute bottom-0 left-[15px] top-9 w-0.5 ${solid ? "bg-yes" : "bg-line-strong"}`} />;
}

function Chevron() {
  return (
    <svg aria-hidden width="20" height="20" viewBox="0 0 20 20" fill="none" className="mt-1.5 shrink-0 text-tertiary transition-transform duration-200 ease-out group-open:rotate-180 motion-reduce:transition-none">
      <path d="m5 7.5 5 5 5-5" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

/** Ticked, turning, or the stage's number. */
function Marker({ state, number }: { state: State; number: number }) {
  return (
    <span aria-hidden className="absolute left-0 top-0 flex h-8 w-8 items-center justify-center">
      <svg width="32" height="32" viewBox="0 0 32 32" fill="none" className="absolute inset-0">
        {state === "done" && (
          <>
            <circle cx="16" cy="16" r="14" className="fill-yes" />
            <path d="m10.5 16.4 3.7 3.7 7.3-7.7" stroke="white" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" />
          </>
        )}
        {state !== "done" && <circle cx="16" cy="16" r="14" strokeWidth="2" className="stroke-line-strong" />}
        {state === "now" && (
          <circle cx="16" cy="16" r="14" strokeWidth="2.5" strokeLinecap="round" strokeDasharray="25 63" className="origin-center animate-spin stroke-yes [animation-duration:2.4s] motion-reduce:animate-none" />
        )}
      </svg>
      {state !== "done" && <span className={`relative text-label font-semibold tabular-nums ${state === "now" ? "text-foreground" : "text-secondary"}`}>{number}</span>}
    </span>
  );
}
