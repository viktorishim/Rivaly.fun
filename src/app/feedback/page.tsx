import { pageMeta } from "@/lib/seo";
import { getCurrentProfile } from "@/lib/supabase/current-user";
import { createAdminClient } from "@/lib/supabase/admin";
import { TesterFeedback } from "@/components/tester-feedback";

// The testers' feedback form, one link for everyone (rivaly.fun/feedback).
// Signed in, each account answers once. Never indexed.
export const metadata = pageMeta({
  title: "Tester feedback",
  description: "Tell us how testing Rivaly went.",
  path: "/feedback",
  picture: "feedback",
  noindex: true,
});
export const dynamic = "force-dynamic";

export default async function FeedbackPage() {
  const profile = await getCurrentProfile();
  let done = false;
  if (profile) {
    const { count } = await createAdminClient().from("tester_responses").select("id", { count: "exact", head: true }).eq("profile_id", profile.id);
    done = (count ?? 0) > 0;
  }

  return (
    <main className="mx-auto min-w-0 max-w-xl px-4 pb-32 pt-6 md:py-12">
      <TesterFeedback done={done} account={profile ? { username: profile.username, hasWallet: Boolean(profile.evmWalletAddress) } : null} />
    </main>
  );
}
