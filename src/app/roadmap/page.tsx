import { SiteFooter } from "@/components/seo/site-footer";
import { pageMeta } from "@/lib/seo";

// The roadmap: one line from what's shipped to mainnet, then what follows.
// Move a step by changing its group.
// Linked from the footers only, not the menu or the company tabs.
// No dates on anything unfinished, and "Done" only for what people can use.

export const metadata = pageMeta({
  title: "Roadmap",
  description:
    "Where Rivaly is and what comes next: live match rooms, automatic payouts and host earnings are done, the $RIVALY token is live with its first burn made, and rooms are open to everyone with real money.",
  path: "/roadmap",
  picture: "roadmap",
});

type State = "done" | "now" | "next" | "later";
type Step = { title: string; body: string };

const ROADMAP: { state: State; label: string; steps: Step[] }[] = [
  {
    state: "done",
    label: "Done",
    steps: [
      { title: "Live match rooms", body: "Pick a side, chat and watch it together." },
      { title: "Automatic payouts", body: "Winners are paid once the result is in." },
      { title: "Hosts earn 2%", body: "A share of the winners’ profit in rooms you open." },
      { title: "Rivaly testnet", body: "Open to everyone, with test money." },
      { title: "$RIVALY token", body: "Live on Elysium." },
      { title: "First $RIVALY burn", body: "Bought from the market, then destroyed." },
    ],
  },
  {
    state: "now",
    label: "Doing now",
    steps: [{ title: "Mainnet", body: "Real-money rooms, open to everyone." }],
  },
  {
    state: "next",
    label: "Next",
    steps: [
      { title: "Independent audit", body: "An outside review of our contracts, with the report published." },
      { title: "Your own limits", body: "Set limits and take breaks in Settings." },
    ],
  },
  {
    state: "later",
    label: "After that",
    steps: [
      { title: "Partnerships", body: "Communities and creators take each other on." },
      { title: "Local payments", body: "Add and withdraw money in your own currency." },
      { title: "More features", body: "New ways to predict and more competitions." },
    ],
  },
];

export default function RoadmapPage() {
  const line = ROADMAP.filter((g) => g.state !== "later");
  const after = ROADMAP.find((g) => g.state === "later")!;
  return (
    <main className="mx-auto min-w-0 max-w-5xl px-4 pb-12 pt-3 md:px-6 md:pt-8">
      <div className="mt-8 md:mt-10 lg:grid lg:grid-cols-[minmax(0,4fr)_minmax(0,6fr)] lg:gap-16">
        <header className="lg:sticky lg:top-[calc(var(--header-height)+48px)] lg:self-start">
          <h1 className="font-display text-display text-foreground">Roadmap</h1>
          <p className="mt-3 max-w-xs text-balance text-body-lg text-secondary">What we&rsquo;ve built, what we&rsquo;re on, and what comes next.</p>
        </header>

        <div className="mt-12 lg:mt-2">
          {line.map((group, g) => (
            <section key={group.state} aria-labelledby={`roadmap-${group.state}`}>
              <div className="relative pb-4 pl-14">
                {g > 0 && <Track solid={group.state === "now"} className="inset-y-0" />}
                <h2 id={`roadmap-${group.state}`} className={`text-label font-semibold ${group.state === "next" ? "text-tertiary" : "text-yes-ink"}`}>
                  {group.label}
                </h2>
              </div>
              <ol>
                {group.steps.map((step, i) => {
                  const end = group.state === "next" && i === group.steps.length - 1;
                  return (
                    <li key={step.title} className={`relative pl-14 ${end ? "" : "pb-10"}`}>
                      {!end && <Track solid={group.state === "done"} className="bottom-0 top-7" />}
                      <Marker state={group.state} end={end} />
                      <h3 className={`font-display text-foreground ${end ? "text-title-1" : "text-title-2"}`}>{step.title}</h3>
                      <p className="mt-1 text-pretty text-body text-secondary">{step.body}</p>
                    </li>
                  );
                })}
              </ol>
            </section>
          ))}

          <section aria-labelledby="roadmap-later" className="mt-16 pl-14">
            <h2 id="roadmap-later" className="text-label font-semibold text-tertiary">
              {after.label}
            </h2>
            <ul className="mt-4 flex flex-col gap-6">
              {after.steps.map((step) => (
                <li key={step.title}>
                  <h3 className="text-body-lg font-semibold text-foreground">{step.title}</h3>
                  <p className="mt-0.5 text-pretty text-body text-secondary">{step.body}</p>
                </li>
              ))}
            </ul>
          </section>
        </div>
      </div>

      <SiteFooter />
    </main>
  );
}

/** The line between markers: blue where we've been, quiet where we haven't. */
function Track({ solid, className }: { solid: boolean; className: string }) {
  return <span aria-hidden className={`absolute left-[15px] w-0.5 ${solid ? "bg-yes" : "bg-line-strong"} ${className}`} />;
}

/** Ticked, turning or empty. Mainnet's is the centre circle the line runs to. */
function Marker({ state, end }: { state: State; end: boolean }) {
  return (
    <svg aria-hidden width="32" height="32" viewBox="0 0 32 32" fill="none" className="absolute left-0 top-0 -mt-0.5">
      {state === "done" && (
        <>
          <circle cx="16" cy="16" r="13" className="fill-yes" />
          <path d="m10.5 16.4 3.7 3.7 7.3-7.7" stroke="white" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" />
        </>
      )}
      {state === "now" && (
        <>
          <circle cx="16" cy="16" r="12" strokeWidth="2.5" className="stroke-line-strong" />
          <circle cx="16" cy="16" r="12" strokeWidth="2.5" strokeLinecap="round" strokeDasharray="22 54" className="origin-center animate-spin stroke-yes [animation-duration:2.4s] motion-reduce:animate-none" />
        </>
      )}
      {state === "next" && <circle cx="16" cy="16" r={end ? 14 : 12} strokeWidth={end ? 2.5 : 2} className={end ? "stroke-foreground" : "stroke-tertiary"} />}
      {end && <circle cx="16" cy="16" r="3" className="fill-foreground" />}
    </svg>
  );
}
