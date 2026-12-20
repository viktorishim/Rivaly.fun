import Link from "next/link";
import { WalletActions } from "@/components/wallet-actions";
import { WalletHistory } from "@/components/wallet/wallet-history";
import { HostingEarnings } from "@/components/wallet/hosting-earnings";
import { WalletSignedOut } from "@/components/wallet/wallet-signed-out";
import { BetaNotice } from "@/components/beta/beta-notice";
import { getCurrentProfile } from "@/lib/supabase/current-user";
import { syncNetwork } from "@/lib/chain/network";

export const metadata = { title: "Wallet" };

// often overlooked
// but critical to trust. The user should never wonder "where is my money?"
// Signed out, there's no
// money to show, so the page is just the way in.
export default async function WalletPage() {
  const me = await getCurrentProfile();
  if (!me) {
    return (
      <main className="mx-auto max-w-4xl px-4 pb-12 pt-4 md:px-6 md:pt-12 lg:max-w-[688px]">
        <WalletSignedOut />
      </main>
    );
  }

  const testMoney = (await syncNetwork()) === "testnet";
  return (
    <main className="mx-auto max-w-4xl px-4 pb-12 pt-4 md:px-6 md:pt-12 lg:max-w-[688px]">
      <WalletActions />
      <BetaNotice from="wallet" className="mt-4">
        You need an access code before you can stake. Withdrawing never needs one.
      </BetaNotice>
      {/* The faucet only exists on testnet. */}
      {me.elysium && testMoney && (
        <Link href="/faucet" className="press-row mt-4 flex items-center justify-between rounded-card bg-surface px-4 py-3 edge">
          <span className="text-body text-foreground">Need test money?</span>
          <span className="text-label text-secondary">Faucet →</span>
        </Link>
      )}
      <HostingEarnings />
      <div className="mt-10">
        <p className="text-title-3 font-display text-foreground">Transaction history</p>
        <WalletHistory />
      </div>
    </main>
  );
}
