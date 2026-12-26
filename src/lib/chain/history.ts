// Elysium wallet history: every Test USDC movement into or
// out of a user's Elysium wallet, read from the chain's Transfer logs and
// saved to wallet_transactions, the same table Solana's history uses. As on
// Solana (wallet/reconcile.ts), the chain is the record: the user's own saved
// wallet is the only input, and every amount, party and time comes off the chain.
//
//   readWalletMoves()      one net row per transaction that moved the wallet's USDC
//   syncElysiumHistory()   saves the moves not logged yet (newest first, a batch at a time)
//
// No secrets here; server-side in practice (it writes with the service role),
// tested against a local chain in history.anvil.test.ts.

import { parseAbiItem, type AbiEvent, type Address, type Hex, type Log, type PublicClient } from "viem";
import type { createAdminClient } from "@/lib/supabase/admin";
import { historyFromBlock, type ChainConfig } from "./config.ts";

type Admin = ReturnType<typeof createAdminClient>;

const TRANSFER = parseAbiItem("event Transfer(address indexed from, address indexed to, uint256 value)");
/** A huge block range can be refused by the RPC; split it until it isn't. */
const MIN_SPLIT_BLOCKS = BigInt(10_000);
/** Rows saved per pass (each needs its block's time); the rest follow on the next load. */
export const HISTORY_BATCH = 40;

export interface WalletMove {
  hash: Hex;
  blockNumber: bigint;
  /** Net change to the wallet, in token units (= micros: Test USDC has 6 decimals). */
  delta: bigint;
  counterparty: Address | null;
}

export async function eventLogs(reader: PublicClient, what: { address: Address; event: AbiEvent; args: object }, from: bigint, to: bigint): Promise<Log[]> {
  try {
    return (await reader.getLogs({ ...what, fromBlock: from, toBlock: to } as Parameters<PublicClient["getLogs"]>[0])) as Log[];
  } catch (e) {
    if (to - from < MIN_SPLIT_BLOCKS) throw e;
    const mid = from + (to - from) / BigInt(2);
    return [...(await eventLogs(reader, what, from, mid)), ...(await eventLogs(reader, what, mid + BigInt(1), to))];
  }
}
const transferLogs = (reader: PublicClient, token: Address, args: { from: Address } | { to: Address }, from: bigint, to: bigint) => eventLogs(reader, { address: token, event: TRANSFER, args }, from, to);

/** Every transaction that changed `owner`'s Test USDC, as one net row each, newest first. */
export async function readWalletMoves(reader: PublicClient, cfg: ChainConfig, owner: Address): Promise<WalletMove[]> {
  const fromBlock = historyFromBlock(cfg.chain.id) ?? BigInt(0);
  // cacheTime 0: viem otherwise reuses a block number for seconds, missing a move just made.
  const latest = await reader.getBlockNumber({ cacheTime: 0 });
  const [out, inn] = await Promise.all([
    transferLogs(reader, cfg.usdc, { from: owner }, fromBlock, latest),
    transferLogs(reader, cfg.usdc, { to: owner }, fromBlock, latest),
  ]);

  const me = owner.toLowerCase();
  const rooms = cfg.rooms.toLowerCase();
  const byTx = new Map<Hex, { blockNumber: bigint; delta: bigint; parties: string[] }>();
  const seen = new Set<string>(); // a self-transfer shows up in both lists
  for (const log of [...out, ...inn]) {
    const { args, transactionHash, blockNumber, logIndex } = log as Log & { args: { from: Address; to: Address; value: bigint } };
    if (!transactionHash || blockNumber === null) continue;
    const id = `${transactionHash}:${logIndex}`;
    if (seen.has(id)) continue;
    seen.add(id);
    const from = args.from.toLowerCase();
    const to = args.to.toLowerCase();
    const row = byTx.get(transactionHash) ?? { blockNumber, delta: BigInt(0), parties: [] };
    if (to === me) row.delta += args.value;
    if (from === me) row.delta -= args.value;
    row.parties.push(from === me ? args.to : args.from);
    byTx.set(transactionHash, row);
  }

  const moves: WalletMove[] = [];
  for (const [hash, r] of byTx) {
    if (r.delta === BigInt(0)) continue; // nothing moved on balance (e.g. sent to itself)
    // A room on the other side wins, as on Solana: it's what the row is about.
    const viaRooms = r.parties.find((p) => p.toLowerCase() === rooms) as Address | undefined;
    const other = r.parties.find((p) => p.toLowerCase() !== me) as Address | undefined;
    moves.push({ hash, blockNumber: r.blockNumber, delta: r.delta, counterparty: viaRooms ?? other ?? null });
  }
  return moves.sort((a, b) => (a.blockNumber === b.blockNumber ? 0 : a.blockNumber > b.blockNumber ? -1 : 1));
}

/** Saves the moves not logged yet for this user. Returns how many rows were added. */
export async function syncElysiumHistory(admin: Admin, reader: PublicClient, cfg: ChainConfig, userId: string, owner: Address): Promise<number> {
  const moves = await readWalletMoves(reader, cfg, owner);
  if (moves.length === 0) return 0;

  const { data: known } = await admin
    .from("wallet_transactions")
    .select("tx_signature")
    .eq("user_id", userId)
    .in("tx_signature", moves.map((m) => m.hash));
  const logged = new Set(((known ?? []) as { tx_signature: string }[]).map((r) => r.tx_signature.toLowerCase()));
  const missing = moves.filter((m) => !logged.has(m.hash.toLowerCase())).slice(0, HISTORY_BATCH);
  if (missing.length === 0) return 0;

  const times = new Map<bigint, number>();
  await Promise.all(
    [...new Set(missing.map((m) => m.blockNumber))].map(async (n) => {
      times.set(n, Number((await reader.getBlock({ blockNumber: n })).timestamp));
    }),
  );

  const rows = missing.map((m) => ({
    user_id: userId,
    type: m.delta > BigInt(0) ? "deposit" : "withdrawal",
    amount_micros: Number(m.delta > BigInt(0) ? m.delta : -m.delta),
    counterparty_address: m.counterparty,
    tx_signature: m.hash,
    // The real on-chain time, so the list reads in the order things happened.
    created_at: new Date((times.get(m.blockNumber) ?? Math.floor(Date.now() / 1000)) * 1000).toISOString(),
  }));
  // (user_id, tx_signature) is unique: two loads at once can't log a row twice.
  const { data, error } = await admin
    .from("wallet_transactions")
    .upsert(rows, { onConflict: "user_id,tx_signature", ignoreDuplicates: true })
    .select("id");
  if (error) throw new Error(error.message);
  return data?.length ?? 0;
}

export type HistoryLabel = "deposit" | "withdrawal" | "stake" | "payout";

/** What a row is, for the list: a room on the other side makes it a stake or a payout. */
export function historyLabel(cfg: ChainConfig, type: "deposit" | "withdrawal", counterparty: string | null): HistoryLabel {
  if (counterparty && counterparty.toLowerCase() === cfg.rooms.toLowerCase()) return type === "deposit" ? "payout" : "stake";
  return type;
}
