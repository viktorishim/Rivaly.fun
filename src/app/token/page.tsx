import Image from "next/image";
import Link from "next/link";
import { notFound } from "next/navigation";
import type { ReactNode } from "react";
import { Stadium } from "@/components/room/stadium";
import { SiteFooter } from "@/components/seo/site-footer";
import { CopyAddress } from "@/components/token/copy-address";
import { LaunchClock } from "@/components/token/launch-clock";
import { formatPolicyDate } from "@/lib/company";
import { MAINNET } from "@/lib/mainnet";
import { pageMeta } from "@/lib/seo";
import { APP_HOME } from "@/lib/site";
import { BURNS, TOKEN } from "@/lib/token";
import coin from "./coin.webp";

// $RIVALY: what it's for and what it isn't, told the way Rivaly tells
// everything, as two sides. Facts come from lib/token.ts. House rules for this
// page: no price, chart or return, no "holders earn", nothing described as
// live before it is, and every claim something a reader can check or hold us
// to. Linked from the footers only, once it's published.

export const metadata = pageMeta({
  title: "$RIVALY",
  description: TOKEN.address
    ? "$RIVALY is Rivaly's community token. What holders decide, how fees and burns work, and what the team holds."
    : `$RIVALY, Rivaly's community token, launches ${TOKEN.launchDay} at ${TOKEN.launchTime} on ${TOKEN.venue}. What holders decide, how fees and burns work, and where the real address will be.`,
  path: "/token",
  picture: "own",
  noindex: !TOKEN.published,
});

// The page's whole type system. Cabinet Grotesk leads, Geist explains; the
// heaviest weight belongs to the token's name alone, and every paragraph is
// text-body-lg, regular weight, with open lines.
const H2 = "text-balance font-display text-title-1 font-bold md:text-display";
const H3 = "font-display text-title-3 md:text-title-2";

const TELEGRAM = "https://t.me/Rivaly_fun";

// What nobody can do to a holder, us included. Each one is how Montra's token
// works, so check it against the live token on launch day.
const RULES: { title: string; body: string }[] = [
  { title: "We can’t make more", body: `There will only ever be ${TOKEN.supply} ${TOKEN.symbol}, and burns bring that down.` },
  { title: "We can’t pull the liquidity", body: "It’s locked in the market from the first minute, for good." },
  { title: "We can’t freeze yours", body: "Nobody can pause the token or stop you from moving or selling it." },
  { title: "We can’t raise the fee", body: `Trades carry ${TOKEN.feePct}%. We can lower it, and that’s all we can do.` },
];

// Example fixtures. Names only: a club badge here would look like the club backs the token.
const BIG_MATCHES = [
  ["Arsenal", "Liverpool"],
  ["Barcelona", "Real Madrid"],
];

// Where $RIVALY has got to. Each step reads the fact behind it, so it ticks
// itself: the token's address, the burn record and the mainnet switch.
const STEPS: { title: string; body: string; done: boolean; when: string }[] = [
  { title: `${TOKEN.symbol} launches`, body: `Live on ${TOKEN.network}.`, done: TOKEN.address !== null, when: TOKEN.launchDay },
  { title: "First burn", body: "Bought from the market, then destroyed.", done: BURNS.length > 0, when: "After launch" },
  { title: "Mainnet", body: "Rooms open with real money.", done: MAINNET.live, when: `${MAINNET.date}, ${MAINNET.time}` },
  { title: "First holder vote", body: "Holders pick what Rivaly adds.", done: false, when: "January" },
];
/** The step we're on: the first one that hasn't happened. */
const CURRENT = STEPS.findIndex((s) => !s.done);

const QUESTIONS: { q: string; a: ReactNode }[] = [
  {
    q: "Who holds the supply?",
    a: `Whoever buys it. All of it starts in one open market, with no presale and nothing set aside for the team, and the team ${TOKEN.address ? "bought none" : "won’t buy any"} at launch. If anyone on the team buys later, we’ll announce it here first, with the wallet.`,
  },
  {
    q: "Will I earn by holding it?",
    a: "No. Fees aren’t paid to holders, and there’s no staking or yield. Hold it if you want a say in Rivaly.",
  },
  {
    q: "Do stakes in rooms pay for burns?",
    a: `No. Stakes go to the people who win, and the host’s share stays with the host. Burns come from the fees Rivaly keeps, like our 3% of the winners’ profit. The founder can add personal money too, and we mark every burn that includes it. Burns are our own decision, so they can change or stop.`,
  },
  {
    q: "Can the price fall?",
    a: "Yes. It’s a new token and the market sets its price, so it can fall a long way and you could lose what you put in. Burns lower the supply, but they don’t promise a higher price.",
  },
  {
    q: "Is there an airdrop?",
    a: "No. Anyone offering you one is trying to scam you. We’ll never message you first or ask for your password.",
  },
];

export default function TokenPage() {
  if (!TOKEN.published && process.env.NODE_ENV === "production") notFound();
  return (
    <main className="mx-auto min-w-0 max-w-5xl px-4 pb-12 pt-3 md:px-6 md:pt-8">
      {/* The band is a match board: the token above Rivaly's seam, its launch below, and the coin across both. */}
      <header className="relative mb-28 text-white lg:mb-24">
        <div className="rounded-t-card bg-yes px-5 pb-16 pt-8 md:px-12 lg:pb-28 lg:pr-[44%] lg:pt-14">
          <h1 className="font-display text-[clamp(3.25rem,15vw,5.5rem)] font-extrabold leading-none tracking-[-0.03em]">{TOKEN.symbol}</h1>
          <p className="mt-4 text-balance font-display text-title-1 font-medium">The people who play Rivaly help decide what it becomes.</p>
          <p className="mt-4 hidden max-w-sm text-pretty text-body-lg font-normal leading-relaxed text-white/85 lg:block">
            {TOKEN.symbol} is the community token of Rivaly, the place to predict sport against each other.
          </p>
        </div>
        <div className="-mt-7 rounded-b-card bg-black px-5 pb-60 pt-12 [clip-path:polygon(0_28px,100%_0,100%_100%,0_100%)] md:px-12 lg:-mt-14 lg:pb-12 lg:pt-20 lg:[clip-path:polygon(0_56px,100%_0,100%_100%,0_100%)]">
          <div className="lg:max-w-[54%]">
            {TOKEN.address ? (
              <p className="text-balance font-display text-title-1 font-bold">
                Live on {TOKEN.venue}, on {TOKEN.network}
              </p>
            ) : (
              <>
                <p className="text-balance font-display text-title-1 font-bold">
                  Launching {TOKEN.launchDay}, {TOKEN.launchTime}
                </p>
                <div className="mt-5">
                  <LaunchClock at={TOKEN.launchAt} />
                </div>
                <p className="mt-5 max-w-sm text-pretty text-body-lg font-normal leading-relaxed text-white/80">
                  It launches on {TOKEN.venue}, a token market on {TOKEN.network}.
                </p>
              </>
            )}
            <a href={TELEGRAM} target="_blank" rel="noopener" className="press mt-6 inline-flex h-12 items-center rounded-control bg-white px-5 text-body font-semibold text-black">
              {TOKEN.address ? "Join the community" : "Follow the launch"}
            </a>
          </div>
        </div>
        <Image
          src={coin}
          alt="The $RIVALY coin, gold with Rivaly’s blue and green halves"
          priority
          sizes="(min-width: 1024px) 420px, 280px"
          className="absolute -bottom-16 left-1/2 w-[280px] -translate-x-1/2 lg:bottom-auto lg:left-auto lg:right-6 lg:top-1/2 lg:w-[40%] lg:max-w-[420px] lg:-translate-y-1/2 lg:translate-x-0"
        />
      </header>

      <div className="mb-20 md:mb-28">
        <Status />
      </div>

      <section aria-labelledby="t-rules" className="lg:grid lg:grid-cols-[minmax(0,5fr)_minmax(0,7fr)] lg:gap-16">
        <div>
          <h2 id="t-rules" className={H2}>Rules even we can&rsquo;t change</h2>
          <p className="mt-4 max-w-sm text-pretty text-body-lg font-normal leading-relaxed text-secondary">
            In a Rivaly room, we&rsquo;re the referee and never a player. {TOKEN.symbol} works the same way: no presale, and nothing set aside for the team.
          </p>
        </div>
        <ul className="mt-8 lg:mt-0">
          {RULES.map((r) => (
            <li key={r.title} className="border-t border-line py-5 first:border-0 first:pt-0 lg:first:pt-1">
              <h3 className={H3}>{r.title}</h3>
              <p className="mt-1 text-pretty text-body-lg font-normal leading-relaxed text-secondary">{r.body}</p>
            </li>
          ))}
        </ul>
      </section>

      <section aria-labelledby="t-vote" className="mt-20 grid gap-8 md:mt-28 md:grid-cols-2 md:items-center md:gap-16">
        <div>
          <h2 id="t-vote" className={H2}>You pick. We build it.</h2>
          <p className="mt-4 max-w-md text-pretty text-body-lg font-normal leading-relaxed text-secondary">
            Holders vote on the leagues, sports and features Rivaly adds. We only put forward what we&rsquo;re ready to build, so the winner gets made.
          </p>
          <p className="mt-4 max-w-md text-pretty text-body-lg font-normal leading-relaxed text-secondary">The team doesn&rsquo;t vote. The first one is planned for January.</p>
        </div>
        <VoteCard />
      </section>

      <section aria-labelledby="t-app" className="mt-20 md:mt-28">
        <h2 id="t-app" className={`max-w-lg ${H2}`}>What holders will get in the app</h2>
        <p className="mt-2 text-body-lg font-normal leading-relaxed text-secondary">We’re building these after launch.</p>
        <div className="mt-8 grid gap-10 md:grid-cols-2 md:gap-8">
          <Plan title="Feature your room" body="Put a room you host in Exploding now, where everyone sees it. It’s marked as featured.">
            <div className="flex w-full flex-col gap-2">
              <p className="text-label font-medium text-secondary">Exploding now</p>
              <div className="flex h-16 items-center justify-between gap-3 rounded-control bg-yes px-3 text-white">
                <span className="text-label font-semibold">Your room</span>
                <span className="rounded-tag bg-white px-2 py-1 text-caption font-semibold text-black">Featured</span>
              </div>
            </div>
          </Plan>
          <Plan title="Choose the big match" body="Holders vote each week, and the winning match goes to the top of Rivaly for everyone.">
            <div className="flex w-full flex-col gap-2">
              <p className="text-label font-medium text-secondary">Example vote</p>
              {BIG_MATCHES.map(([home, away], i) => (
                <div key={home} className={`flex h-12 items-center gap-2 rounded-control px-3 ${i === 0 ? "bg-yes text-white" : "bg-surface-elevated text-secondary"}`}>
                  <span className="text-label font-semibold">
                    {home} v {away}
                  </span>
                  {i === 0 && (
                    <svg width="18" height="18" viewBox="0 0 18 18" className="ml-auto shrink-0">
                      <path d="m4 9.5 3.5 3.5L14 5.5" stroke="currentColor" strokeWidth="2" fill="none" strokeLinecap="round" strokeLinejoin="round" />
                    </svg>
                  )}
                </div>
              ))}
            </div>
          </Plan>
          <Plan title="Get there early" body="New features open to holders first, while there’s still time to shape them.">
            <div className="flex w-full flex-col gap-2 text-label font-semibold">
              <span className="flex h-12 items-center rounded-control bg-yes px-3 text-white">Holders get it first</span>
              <span className="ml-[38%] flex h-12 items-center rounded-control bg-surface-elevated px-3 text-secondary">Then everyone</span>
            </div>
          </Plan>
          <Plan title="Wear it on your profile" body="A holder badge beside your name, in every room you join.">
            <div className="flex w-full items-center gap-3">
              <span className="flex h-12 w-12 shrink-0 items-center justify-center rounded-full bg-no font-display text-title-3 text-white">Y</span>
              <div>
                <p className="flex items-center gap-1.5 text-body-lg font-semibold text-foreground">
                  yourname
                  <Image src={coin} alt="" sizes="28px" className="h-7 w-7" />
                </p>
                <p className="text-label text-secondary">$RIVALY holder</p>
              </div>
            </div>
          </Plan>
        </div>
      </section>

      {/* The ground from a real Rivaly room: proof there is a product, with no example numbers that could read as traction. */}
      <section aria-labelledby="t-product" className="relative mt-20 overflow-hidden rounded-card bg-black text-white md:mt-28">
        <div aria-hidden className="relative h-56 overflow-hidden md:h-96">
          <Stadium homeTeam="Chelsea" awayTeam="Arsenal" sport="soccer" energy={{ yes: 0.7, no: 0.7 }} flare={null} flareKey={0} />
        </div>
        <div className="relative grid gap-5 px-5 py-6 md:grid-cols-[1fr_auto] md:items-center md:px-10 md:py-8">
          <div>
            <h2 id="t-product" className={H2}>The app is already here</h2>
            <p className="mt-2 max-w-xl text-pretty text-body-lg font-normal leading-relaxed text-white/80">
              Pick a match, take a side and watch it with the people you&rsquo;re up against. Rivaly is live, so you can see how it works before you decide anything.
            </p>
          </div>
          <Link href={APP_HOME} className="press inline-flex h-12 items-center justify-self-start rounded-control bg-white px-5 text-body font-semibold text-black">
            Open Rivaly
          </Link>
        </div>
      </section>

      <section aria-labelledby="t-burns" className="mt-20 md:mt-28">
        <h2 id="t-burns" className={`max-w-2xl ${H2}`}>Bought from the market, then burned for good</h2>
        {/* Two sources, one burn: Rivaly's two sides, cut along its seam. */}
        <div className="relative mt-8 overflow-hidden rounded-card bg-yes text-white">
          <span aria-hidden className="absolute inset-0 bg-no [clip-path:polygon(0_54%,100%_46%,100%_100%,0_100%)] md:[clip-path:polygon(56%_0,100%_0,100%_100%,44%_100%)]" />
          <div className="relative grid md:grid-cols-2 md:gap-[16%]">
            <div className="px-5 pb-12 pt-6 md:py-10 md:pl-10 md:pr-0">
              <h3 className={H3}>From the app</h3>
              <p className="mt-2 max-w-sm text-pretty text-body-lg font-normal leading-relaxed text-white/90">We plan to use {TOKEN.burnPct}% of the fees Rivaly keeps in the app, about once a month.</p>
            </div>
            <div className="px-5 pb-6 pt-8 md:py-10 md:pl-0 md:pr-10">
              <h3 className={H3}>From the founder</h3>
              <p className="mt-2 max-w-sm text-pretty text-body-lg font-normal leading-relaxed text-white/90">Rivaly&rsquo;s founder can add personal money to any burn. When that happens, we say so.</p>
            </div>
          </div>
        </div>
        <BurnRecord />
        <p className="mt-6 max-w-2xl text-pretty text-body-lg font-normal leading-relaxed text-secondary">
          The rest of our app fees, and our share of {TOKEN.symbol} trading fees, pay for the work on Rivaly, from match data to development and testing. Montra, the market {TOKEN.symbol} trades on, keeps {TOKEN.montraPct}% of
          each trade. For the first minute after launch the fee starts higher, to slow down bots.
        </p>
      </section>

      <section aria-labelledby="t-path" className="mt-20 md:mt-28">
        <h2 id="t-path" className={H2}>Where we&rsquo;re going</h2>
        <ol className="mt-8 grid md:grid-cols-4">
          {STEPS.map((s, i) => {
            const current = i === CURRENT;
            return (
              <li key={s.title} aria-current={current ? "step" : undefined} className="relative pb-8 pl-8 last:pb-0 md:pb-0 md:pl-0 md:pr-6 md:pt-8">
                {i < STEPS.length - 1 && (
                  <span
                    aria-hidden
                    className={`absolute bottom-0 left-[7px] top-4 w-0.5 md:bottom-auto md:left-4 md:right-0 md:top-[7px] md:h-0.5 md:w-auto ${s.done ? "bg-yes" : "bg-line-strong"}`}
                  />
                )}
                <span
                  aria-hidden
                  className={`absolute left-0 top-1 flex h-4 w-4 items-center justify-center rounded-full md:top-0 ${s.done ? "bg-yes text-white" : `border-2 bg-background ${current ? "border-yes" : "border-tertiary"}`}`}
                >
                  {s.done && (
                    <svg width="10" height="10" viewBox="0 0 10 10" fill="none">
                      <path d="M2 5.2 4.2 7.4 8 3" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
                    </svg>
                  )}
                </span>
                <p className={`text-label font-medium ${s.done || current ? "text-yes-ink" : "text-tertiary"}`}>{s.done ? "Done" : current ? `Next: ${s.when}` : s.when}</p>
                <h3 className={`mt-1 ${H3}`}>{s.title}</h3>
                <p className="mt-1 max-w-xs text-pretty text-body-lg font-normal leading-relaxed text-secondary">{s.body}</p>
              </li>
            );
          })}
        </ol>
      </section>

      <section aria-labelledby="t-questions" className="mt-20 md:mt-28 lg:grid lg:grid-cols-[minmax(0,4fr)_minmax(0,7fr)] lg:gap-12">
        <h2 id="t-questions" className={H2}>Good to know</h2>
        <div className="mt-6 lg:mt-0">
          {QUESTIONS.map(({ q, a }) => (
            <details key={q} className="group border-t border-line first:border-0">
              <summary className="flex min-h-11 cursor-pointer list-none items-center justify-between gap-4 py-4 text-body-lg font-semibold text-foreground [&::-webkit-details-marker]:hidden">
                {q}
                <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden className="shrink-0 text-tertiary transition-transform duration-150 group-open:rotate-180">
                  <path d="M2.5 4.5 6 8l3.5-3.5" stroke="currentColor" strokeWidth="1.5" fill="none" strokeLinecap="round" strokeLinejoin="round" />
                </svg>
              </summary>
              <p className="max-w-xl pb-5 text-pretty text-body-lg font-normal leading-relaxed text-secondary">{a}</p>
            </details>
          ))}
        </div>
      </section>

      <p className="mt-12 max-w-2xl text-pretty text-label font-normal leading-relaxed text-secondary">
        Our plans for burns, votes and holder features can change. If they do, we&rsquo;ll update this page.
      </p>
      <p className="mt-4 max-w-2xl text-pretty text-label font-normal leading-relaxed text-secondary">
        Rivaly doesn&rsquo;t set or control the price of {TOKEN.symbol}. The market does, through supply and demand, and we make no promises about it. {TOKEN.symbol} is a
        community token. It isn&rsquo;t a share in Rivaly and gives no right to its revenue or profits.
      </p>

      <SiteFooter />
    </main>
  );
}

/** The official address, or a red card for every copy that turns up before it. */
function Status() {
  return (
    <section aria-label="Official address" className="grid gap-4 lg:grid-cols-2 lg:items-center lg:gap-16">
      {TOKEN.address ? (
        <>
          <p className="text-pretty text-body-lg font-normal leading-relaxed text-foreground">The only official address, on {TOKEN.network}. Compare every character before you buy.</p>
          <div data-live-token>
            <CopyAddress address={TOKEN.address} />
          </div>
        </>
      ) : (
        <>
          <div className="flex items-start gap-5">
            <span aria-hidden className="mt-1 h-16 w-11 shrink-0 rotate-[8deg] rounded-tag bg-card-red md:h-20 md:w-14" />
            <h2 className={H2}>Don&rsquo;t trust any {TOKEN.symbol} before we launch</h2>
          </div>
          <p className="text-pretty text-body-lg font-normal leading-relaxed text-secondary">
            Until the real address is on this page, treat every {TOKEN.symbol} you see as fake. Copies using our name are already on {TOKEN.venue}, and none of them are ours. We&rsquo;ll post
            the address here and on @Rivaly_fun right after we launch at {TOKEN.launchTime} on Friday.
          </p>
        </>
      )}
    </section>
  );
}

/** What a vote will look like: Rivaly's two sides, marked as an example and with no made-up numbers. */
function VoteCard() {
  return (
    <figure>
      <div className="rounded-card bg-surface p-5 edge md:p-7">
        <p className={`text-balance ${H3}`}>Which league should Rivaly add next?</p>
        <div aria-hidden className="mt-6 flex h-28 overflow-hidden rounded-control text-white md:h-32">
          <span className="flex flex-1 items-end bg-yes p-4 font-display text-title-3 [clip-path:polygon(0_0,100%_0,calc(100%-20px)_100%,0_100%)]">Championship</span>
          <span className="-ml-4 flex flex-1 items-end justify-end bg-no p-4 text-right font-display text-title-3 [clip-path:polygon(20px_0,100%_0,100%_100%,0_100%)]">Eredivisie</span>
        </div>
      </div>
      <figcaption className="mt-3 text-label font-normal text-secondary">An example of a holder vote, Championship against Eredivisie. Voting isn&rsquo;t open yet.</figcaption>
    </figure>
  );
}

function Plan({ title, body, children }: { title: string; body: string; children: ReactNode }) {
  return (
    <div>
      <div aria-hidden className="flex h-40 items-center rounded-card bg-surface px-5 edge">{children}</div>
      <h3 className={`mt-4 ${H3}`}>{title}</h3>
      <p className="mt-1 text-pretty text-body-lg font-normal leading-relaxed text-secondary">{body}</p>
    </div>
  );
}

function BurnRecord() {
  return (
    <div className="mt-10 rounded-card bg-surface p-5 edge md:p-7">
      <h3 className={H3}>Burn record</h3>
      {BURNS.length === 0 ? (
        <p className="mt-1 text-body-lg font-normal leading-relaxed text-secondary">Every burn will be listed here, with links to the purchase and the burn so anyone can check it.</p>
      ) : (
        <ul className="mt-3">
          {BURNS.map((b) => (
            <li key={b.burnTx} className="flex flex-wrap items-baseline justify-between gap-x-6 gap-y-1 border-t border-line py-4 first:border-0">
              <p className="text-body-lg font-normal leading-relaxed text-secondary">
                <span className="font-semibold tabular-nums text-foreground">{b.amount.toLocaleString("en-GB")} {TOKEN.symbol}</span>, {formatPolicyDate(b.date)}
                {b.founderAdded && `. Includes ${b.founderUsd ? `$${b.founderUsd} of ` : ""}the founder’s personal money`}
              </p>
              <p className="flex flex-wrap gap-4 text-label text-yes-ink">
                {b.buyTxs.map((tx, i) => (
                  <a key={tx} href={tx} className="underline underline-offset-4">
                    {b.buyTxs.length > 1 ? `Purchase ${i + 1}` : "Purchase"}
                  </a>
                ))}
                <a href={b.burnTx} className="underline underline-offset-4">Burn</a>
              </p>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
