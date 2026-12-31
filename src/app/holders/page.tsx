import Image from "next/image";
import Link from "next/link";
import coin from "@/components/holders/coin-face.webp";
import { HolderCheck } from "@/components/holders/holder-check";
import { HolderPerks } from "@/components/holders/holder-perks";
import { HoldersHero } from "@/components/holders/holders-hero";
import { ButtonLink } from "@/components/ui";
import { holderCheckOn } from "@/lib/holders/check";
import { pageMeta } from "@/lib/seo";
import { createAdminClient } from "@/lib/supabase/admin";
import { viewerId } from "@/lib/supabase/viewer";
import { TOKEN } from "@/lib/token";

// Where $RIVALY holders will vote, feature a room and wear the coin. /token
// explains the token; this is the part of the app it opens. The same rules
// hold here: no price, no return, and nothing described as live before it is.

export const metadata = pageMeta({
  title: "Holders",
  description: "Hold $RIVALY? Wear the coin beside your name on Rivaly. Coming next for holders: a featured room, a weekly vote on the big match, and new features first.",
  path: "/holders",
  picture: "holders",
});

const TELEGRAM = "https://t.me/Rivaly_fun";
const H2 = "text-balance font-display text-title-1 font-bold md:text-display";

/** Whether the page is open to this visitor. If we can't tell, it isn't. */
async function checkOpen(viewer: string | null): Promise<boolean> {
  try {
    return await holderCheckOn(createAdminClient({ quick: true }), viewer);
  } catch {
    return false;
  }
}

/** Shown until the page opens: sign up if you haven't, or come back later. */
function NotOpen({ signedIn }: { signedIn: boolean }) {
  return (
    <main className="mx-auto flex min-h-[70vh] max-w-md flex-col items-center justify-center px-6 py-16 text-center">
      <meta name="robots" content="noindex" />
      <Image src={coin} alt="" sizes="128px" className="h-32 w-32" priority />
      <h1 className="mt-6 text-balance font-display text-title-1 font-bold">{signedIn ? "Not open yet" : "Do you hold $RIVALY?"}</h1>
      <p className="mt-3 text-pretty text-body-lg font-normal text-secondary">
        {signedIn ? "We’re still testing the holders page. We’ll post when it opens." : "Sign up first. The holders page needs a Rivaly account."}
      </p>
      <ButtonLink href={signedIn ? "/home" : "/login?next=/holders"} variant="inverse" size="lg" className="mt-8">
        {signedIn ? "Back to matches" : "Sign up"}
      </ButtonLink>
    </main>
  );
}

export default async function HoldersPage() {
  const viewer = await viewerId().catch(() => null);
  if (!(await checkOpen(viewer))) return <NotOpen signedIn={!!viewer} />;
  return (
    <main className="mx-auto min-w-0 max-w-5xl overflow-x-clip px-4 pb-16 md:px-6 md:pt-6">
      <HoldersHero />

      <section aria-labelledby="h-perks" className="mt-10 md:mt-16">
        <h2 id="h-perks" className={H2}>Pick one and try it</h2>
        <HolderPerks community={TELEGRAM} coinOpen />
      </section>

      <section aria-labelledby="h-proof" className="mt-20 md:mt-28 lg:grid lg:grid-cols-[minmax(0,5fr)_minmax(0,7fr)] lg:gap-16">
        <div>
          <h2 id="h-proof" className={H2}>Show you hold it</h2>
          <p className="mt-4 max-w-sm text-pretty text-body-lg font-normal leading-relaxed text-secondary">All four perks need this. We never show anyone how much you hold.</p>
        </div>
        <div className="mt-8 lg:mt-0">
          <HolderCheck />
          <div className="mt-4 flex items-center gap-5 rounded-card bg-surface p-5 edge">
            <span aria-hidden className="h-14 w-10 shrink-0 rotate-[8deg] rounded-tag bg-card-red" />
            <p className="text-pretty text-body-lg font-normal leading-relaxed text-foreground">
              This only ever happens on rivaly.fun. We&rsquo;ll never message you first or ask for a recovery phrase.
            </p>
          </div>
        </div>
      </section>

      <p className="mt-20 max-w-2xl text-pretty text-body-lg font-normal leading-relaxed text-secondary md:mt-28">
        New to {TOKEN.symbol}?{" "}
        <Link href="/token" className="font-semibold text-foreground underline underline-offset-4">
          Read what it is, its rules and its official address
        </Link>
        . You never need it to play. Our plans for holders can change, and we&rsquo;ll update this page if they do.
      </p>
    </main>
  );
}
