import Link from "next/link";
import { requireAdmin } from "@/lib/admin/guard";
import { roomFacts } from "@/app/admin/actions";
import { PageHeader } from "@/components/admin/ui";
import { ApprovalsPanel } from "@/components/admin/approvals-panel";
import { NETWORK_CHAIN, networkConfig, type Network } from "@/lib/chain/config";
import { syncNetwork } from "@/lib/chain/network";

// Where the owners of the Safe that owns RivalyRooms approve its serious
// actions. The page has no power of its own: reading this page needs an admin
// sign-in, and every action needs the owners' own wallets.

export default async function ApprovalsPage({ searchParams }: { searchParams: Promise<{ room?: string; network?: string }> }) {
  await requireAdmin();
  const { room, network: asked } = await searchParams;
  const active = await syncNetwork();
  const network: Network = asked === "mainnet" || asked === "testnet" ? asked : active === "mainnet" ? "mainnet" : "testnet";
  const cfg = networkConfig(network);
  const other: Network = network === "mainnet" ? "testnet" : "mainnet";

  return (
    <div className="max-w-2xl">
      <PageHeader
        title="Approvals"
        subtitle="Changes to the contract that need more than one owner."
        actions={
          networkConfig(other) && (
            <Link href={`/admin/approvals?network=${other}`} className="text-label text-secondary underline">
              Show {other}
            </Link>
          )
        }
      />
      {cfg ? (
        // The public address, never our own RPC's: this one is read from the browser.
        <ApprovalsPanel key={network} network={network} rpcUrl={NETWORK_CHAIN[network].rpcUrls.default.http[0]} rooms={cfg.rooms} usdc={cfg.usdc} roomId={room && /^[0-9a-f-]{36}$/.test(room) ? room : ""} factsAction={roomFacts} />
      ) : (
        <p className="text-label text-secondary">Rivaly&apos;s {network} contract isn&apos;t set up on this deployment yet.</p>
      )}
    </div>
  );
}
