import { notFound } from "next/navigation";
import { syncNetwork } from "@/lib/chain/network";
import { getCurrentProfile } from "@/lib/supabase/current-user";
import { pageMeta } from "@/lib/seo";
import { FaucetClient } from "@/components/faucet/faucet-client";
import { faucetState } from "./state";

// Test USDC faucet: testnet only, so the page is gone on mainnet. No sign-in: paste a Rivaly wallet address. Signed in,
// your own address is already filled in.

export const metadata = pageMeta({
  title: "Test USDC faucet",
  description: "Top up your Rivaly testnet wallet with Test USDC to try social prediction rooms. Test money only — it has no value.",
  path: "/faucet",
  picture: "faucet",
  noindex: true,
});

export default async function FaucetPage() {
  if ((await syncNetwork()) !== "testnet") notFound();
  const me = await getCurrentProfile();
  const mine = (me?.elysium ? me.evmWalletAddress : null) ?? null;
  return (
    <main className="mx-auto flex min-h-[calc(100dvh-8rem)] max-w-md flex-col px-4 pb-12 pt-6 md:pt-14">
      <FaucetClient initial={await faucetState(mine)} myWallet={mine} />
    </main>
  );
}
