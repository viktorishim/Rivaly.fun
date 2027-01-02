import Image from "next/image";
import Link from "next/link";
import coin from "@/components/holders/coin-face.webp";
import { HolderCheck } from "@/components/holders/holder-check";
import { HolderPerks } from "@/components/holders/holder-perks";
import { SpinCoin } from "@/components/holders/spin-coin";
import { ButtonLink } from "@/components/ui";
import { holderCheckOn } from "@/lib/holders/check";
import { pageMeta } from "@/lib/seo";
import { createAdminClient } from "@/lib/supabase/admin";
import { viewerId } from "@/lib/supabase/viewer";
import { HOLDER_MIN, TOKEN } from "@/lib/token";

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
    <main className="mx-auto min-w-0 max-w-5xl overflow-x-clip px-4 pb-16 md:px-6">
      <header className="flex flex-col items-center pt-4 text-center md:pt-10 lg:grid lg:grid-cols-2 lg:gap-16 lg:text-left">
        <SpinCoin className="w-52 md:w-64 lg:order-last lg:w-full lg:max-w-sm lg:justify-self-center" />
        <div className="w-full max-w-lg">
          <h1 className="mt-4 whitespace-nowrap font-display text-[clamp(2.75rem,13vw,4.5rem)] font-extrabold leading-none tracking-[-0.03em] lg:mt-0">Take your seat</h1>
          <p className="mx-auto mt-4 max-w-sm text-balance text-body-lg font-normal text-secondary lg:mx-0">
            Hold {HOLDER_MIN.toLocaleString("en-GB")} {TOKEN.symbol} and wear the coin beside your name.
          </p>
          <div className="mt-8">
            <HolderCheck />
          </div>
        </div>
      </header>

      <section aria-labelledby="h-perks" className="mt-16 md:mt-24">
        <h2 id="h-perks" className="font-display text-title-1 font-bold">What holders get</h2>
        <HolderPerks community={TELEGRAM} coinOpen />
      </section>

      <div className="mt-16 max-w-xl space-y-3 text-pretty text-body text-secondary md:mt-24">
        <p>We only check wallets on rivaly.fun. We&rsquo;ll never message you first or ask for a recovery phrase.</p>
        <p>
          You never need {TOKEN.symbol} to play, and plans for holders can change.{" "}
          <Link href="/token" className="font-semibold text-foreground underline underline-offset-4">
            About {TOKEN.symbol}
          </Link>
        </p>
      </div>
    </main>
  );
}
