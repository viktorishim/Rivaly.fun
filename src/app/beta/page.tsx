import { pageMeta } from "@/lib/seo";
import { getCurrentProfile } from "@/lib/supabase/current-user";
import { syncNetwork } from "@/lib/chain/network";
import { betaAccess, hasAccess } from "@/lib/beta/access";
import { BetaPage, type BetaPageState } from "@/components/beta/beta-page";

// Where an access code's link lands (/beta#RIVALY-…). Never indexed.
export const metadata = pageMeta({
  title: "Private beta",
  description: "Enter your access code to stake on Rivaly.",
  path: "/beta",
  noindex: true,
});
export const dynamic = "force-dynamic";

export default async function Beta() {
  const profile = await getCurrentProfile();
  const { limited } = await betaAccess(profile?.id ?? null);
  // Codes can be entered before staking with real money opens: it's saved for then.
  const mine = profile ? await hasAccess(profile.id).catch(() => false) : false;
  const mainnet = (await syncNetwork()) === "mainnet";
  const state: BetaPageState = mainnet && !limited ? "open" : mine ? (mainnet ? "in" : "early") : "code";
  return (
    <main className="mx-auto min-w-0 max-w-lg px-4 pb-32 pt-6 md:px-6 md:py-12">
      <BetaPage state={state} />
    </main>
  );
}
