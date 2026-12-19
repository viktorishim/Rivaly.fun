"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { createPublicClient, createWalletClient, custom, getAddress, http, numberToHex, type Address, type EIP1193Provider, type Hex, type PublicClient } from "viem";
import type { RoomFacts } from "@/app/admin/actions";
import { Button, Segmented } from "@/components/ui";
import { NETWORK_CHAIN, explorerBase, type Network } from "@/lib/chain/config";
import { payoutStatus, type PayoutStatus } from "@/lib/chain/payout-status";
import {
  approvalMessage,
  approvers,
  buildCall,
  decodeProposal,
  describeCall,
  encodeProposal,
  executeArgs,
  normalSignature,
  packSignatures,
  proposalProblem,
  readSafeState,
  safeAbi,
  tryCall,
  type Described,
  type OwnerAction,
  type Proposal,
  type SafeState,
} from "@/lib/chain/safe";

// Admin → Approvals. An owner picks an action (or opens one from a link),
// checks what it does, and approves it with their own wallet. Everything is
// read from the chain by this browser; nothing goes through Rivaly's server
// except the room's name and score.

const input = "w-full rounded-control border border-line bg-background px-3 py-2 text-body text-foreground outline-none focus:border-line-strong";
const short = (a: string) => `${a.slice(0, 6)}…${a.slice(-4)}`;
const UUID = /[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}/i;
const time = (s: number) => new Date(s * 1000).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });

type Kind = OwnerAction["kind"] | "";
const KINDS: [Exclude<Kind, "">, string][] = [
  ["correct", "Correct a room's result"],
  ["release", "Release a payout on hold"],
  ["stakes", "Stop or allow new stakes"],
  ["results", "Stop or allow new results"],
  ["caps", "Change the limits"],
  ["key", "Replace a server key"],
  ["send", "Send Rivaly's USDC"],
  ["owner", "Replace an owner"],
];

interface FoundWallet {
  name: string;
  provider: EIP1193Provider;
}

/** Wallets in this browser: the ones that announce themselves, or a wallet app's own. */
function useWallets(): FoundWallet[] {
  const [found, setFound] = useState<FoundWallet[]>([]);
  useEffect(() => {
    const seen = new Map<string, FoundWallet>();
    const on = (e: Event) => {
      const d = (e as CustomEvent<{ info: { uuid: string; name: string }; provider: EIP1193Provider }>).detail;
      if (!d?.info || !d.provider) return;
      seen.set(d.info.uuid, { name: d.info.name, provider: d.provider });
      setFound([...seen.values()]);
    };
    window.addEventListener("eip6963:announceProvider", on);
    window.dispatchEvent(new Event("eip6963:requestProvider"));
    const t = setTimeout(() => {
      const old = (window as { ethereum?: EIP1193Provider }).ethereum;
      if (seen.size === 0 && old) setFound([{ name: "your wallet", provider: old }]);
    }, 400);
    return () => {
      clearTimeout(t);
      window.removeEventListener("eip6963:announceProvider", on);
    };
  }, []);
  return found;
}

function problem(e: unknown): string {
  const code = (e as { code?: number; cause?: { code?: number } })?.code ?? (e as { cause?: { code?: number } })?.cause?.code;
  if (code === 4001) return "Cancelled in your wallet.";
  const m = (e as { shortMessage?: string; message?: string })?.shortMessage ?? (e as Error)?.message ?? "Something went wrong.";
  if (/insufficient funds/i.test(m)) return "This wallet needs a little HYPE on Elysium to send the approval.";
  return m.slice(0, 200);
}

export function ApprovalsPanel({
  network,
  rpcUrl,
  rooms,
  usdc,
  roomId,
  factsAction,
}: {
  network: Network;
  rpcUrl: string;
  rooms: Address;
  usdc: Address;
  roomId: string;
  factsAction: (roomId: string) => Promise<RoomFacts | null>;
}) {
  const chain = NETWORK_CHAIN[network];
  const reader = useMemo(() => createPublicClient({ chain, transport: http(rpcUrl) }) as PublicClient, [chain, rpcUrl]);
  const wallets = useWallets();
  const [state, setState] = useState<SafeState | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [proposal, setProposal] = useState<Proposal | null>(null);
  const [wallet, setWallet] = useState<{ provider: EIP1193Provider; address: Address } | null>(null);
  const [sent, setSent] = useState<{ hash: Hex; title: string } | null>(null);

  const refresh = useCallback(async () => {
    try {
      setState(await readSafeState(reader, { chainId: chain.id, rooms, usdc }));
      setError(null);
    } catch (e) {
      setError(problem(e));
    }
  }, [reader, chain.id, rooms, usdc]);

  useEffect(() => {
    const t = setTimeout(() => void refresh(), 0);
    return () => clearTimeout(t);
  }, [refresh]);

  // A link from another owner. It stays after the #, so it never reaches a server.
  useEffect(() => {
    const read = () => {
      if (!window.location.hash.startsWith("#a=")) return;
      const p = decodeProposal(window.location.hash);
      if (p) setProposal(p);
      else setError("That approval link is incomplete. Ask for it again.");
    };
    const t = setTimeout(read, 0);
    window.addEventListener("hashchange", read);
    return () => {
      clearTimeout(t);
      window.removeEventListener("hashchange", read);
    };
  }, []);

  async function connect(w: FoundWallet) {
    try {
      const [first] = await w.provider.request({ method: "eth_requestAccounts" });
      if (!first) return;
      const id = numberToHex(chain.id);
      if ((await w.provider.request({ method: "eth_chainId" })) !== id) {
        try {
          await w.provider.request({ method: "wallet_switchEthereumChain", params: [{ chainId: id }] });
        } catch (e) {
          if ((e as { code?: number }).code === 4001) throw e;
          await w.provider.request({
            method: "wallet_addEthereumChain",
            params: [{ chainId: id, chainName: chain.name, nativeCurrency: chain.nativeCurrency, rpcUrls: [rpcUrl], blockExplorerUrls: [explorerBase(chain.id)!] }],
          });
        }
      }
      setWallet({ provider: w.provider, address: getAddress(first) });
      setError(null);
    } catch (e) {
      setError(problem(e));
    }
  }

  function clear() {
    setProposal(null);
    window.history.replaceState(null, "", window.location.pathname + window.location.search);
    void refresh();
  }

  if (!state) return <p className={`text-label ${error ? "text-no-ink" : "text-secondary"}`}>{error ?? "Reading the contract…"}</p>;
  const isOwner = wallet !== null && state.owners.includes(wallet.address);

  return (
    <div className="flex flex-col gap-6">
      <dl className="grid grid-cols-[120px_1fr] gap-y-1.5 text-label">
        <dt className="text-secondary">Network</dt>
        <dd>{network === "mainnet" ? "Mainnet, real money" : "Testnet"}</dd>
        <dt className="text-secondary">Needs</dt>
        <dd>
          {state.threshold} of {state.owners.length} owners
        </dd>
        <dt className="text-secondary">Owners</dt>
        <dd className="flex flex-wrap gap-x-3 font-mono">
          {state.owners.map((o) => (
            <span key={o} title={o} className={wallet?.address === o ? "font-semibold text-foreground" : "text-secondary"}>
              {short(o)}
              {wallet?.address === o ? " (you)" : ""}
            </span>
          ))}
        </dd>
        <dt className="text-secondary">Stakes, results</dt>
        <dd>
          {state.stakesPaused ? <strong className="text-no-ink">stakes stopped</strong> : "stakes open"}, {state.resultsPaused ? <strong className="text-no-ink">results stopped</strong> : "results open"}
        </dd>
      </dl>

      {!wallet ? (
        <div className="rounded-card bg-surface p-4 edge">
          {wallets.length > 0 ? (
            <>
              <p className="mb-3 text-label text-secondary">Connect one of the owner wallets to approve something.</p>
              <div className="flex flex-wrap gap-2">
                {wallets.map((w) => (
                  <Button key={w.name} variant="inverse" onClick={() => void connect(w)}>
                    Connect {w.name}
                  </Button>
                ))}
              </div>
            </>
          ) : (
            <p className="text-label text-secondary">No wallet here. On a phone, open this page in your wallet app&apos;s own browser. On a computer, use the browser that has your wallet in it.</p>
          )}
        </div>
      ) : (
        !isOwner && (
          <p className="text-label text-no-ink">
            {short(wallet.address)} isn&apos;t an owner. Switch to an owner account in your wallet, then{" "}
            <button type="button" className="underline" onClick={() => setWallet(null)}>
              connect again
            </button>
            .
          </p>
        )
      )}

      {error && <p role="alert" className="text-label text-no-ink">{error}</p>}

      {sent && (
        <p className="rounded-card bg-money-tint p-4 text-label text-money-ink">
          Done: {sent.title}.{" "}
          <a href={`${explorerBase(chain.id)}/tx/${sent.hash}`} target="_blank" rel="noopener noreferrer" className="underline">
            See the transaction
          </a>
        </p>
      )}

      {proposal ? (
        <Review
          key={proposal.data + proposal.nonce}
          reader={reader}
          state={state}
          proposal={proposal}
          wallet={isOwner ? wallet : null}
          rooms={rooms}
          factsAction={factsAction}
          onSigned={setProposal}
          onSent={(hash, title) => {
            setSent({ hash, title });
            clear();
          }}
          onStale={() => void refresh()}
          onClose={clear}
        />
      ) : (
        <Choose
          state={state}
          roomId={roomId}
          onReady={(p) => {
            setSent(null);
            setError(null);
            setProposal(p);
          }}
        />
      )}
    </div>
  );
}

// ── Step 1: pick an action ───────────────────────────────────────────────

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <label className="flex flex-col gap-1.5 text-label text-secondary">
      {label}
      {children}
    </label>
  );
}

function Choose({ state, roomId, onReady }: { state: SafeState; roomId: string; onReady: (p: Proposal) => void }) {
  const [kind, setKind] = useState<Kind>(roomId ? "correct" : "");
  const [room, setRoom] = useState(roomId);
  const [outcome, setOutcome] = useState<"yes" | "no" | "void" | "">("");
  const [on, setOn] = useState<"on" | "off" | "">("");
  const [role, setRole] = useState<"relayer" | "resolver" | "guardian">("resolver");
  const [to, setTo] = useState("");
  const [remove, setRemove] = useState("");
  const [amount, setAmount] = useState("");
  const [caps, setCaps] = useState({ stake: String(state.caps.maxStakeCents / 100), pool: String(state.caps.maxPoolCents / 100), total: String(state.caps.maxTotalHeldCents / 100) });
  const [link, setLink] = useState("");
  const [error, setError] = useState<string | null>(null);

  const cents = (v: string) => (/^\d{1,9}(\.\d{1,2})?$/.test(v.trim()) ? Math.round(Number(v) * 100) : NaN);

  function action(): OwnerAction | string {
    const id = UUID.exec(room)?.[0].toLowerCase();
    switch (kind) {
      case "correct":
        return !id ? "Paste the room's link." : !outcome ? "Pick the right result." : { kind, roomId: id, outcome };
      case "release":
        return id ? { kind, roomId: id } : "Paste the room's link.";
      case "stakes":
      case "results":
        return on ? { kind, on: on === "on" } : "Pick stop or allow.";
      case "caps":
        return { kind, maxStakeCents: cents(caps.stake), maxPoolCents: cents(caps.pool), maxTotalHeldCents: cents(caps.total) };
      case "key":
        return { kind, role, address: to };
      case "send":
        return { kind, to, cents: cents(amount) };
      case "owner":
        return remove ? { kind, remove, add: to } : "Pick the owner to replace.";
      default:
        return "Pick an action.";
    }
  }

  function next() {
    const a = action();
    if (typeof a === "string") return setError(a);
    try {
      onReady({ ...buildCall(state, a), chainId: state.chainId, safe: state.safe, nonce: state.nonce, signatures: [] });
    } catch (e) {
      setError(problem(e));
    }
  }

  return (
    <div className="flex flex-col gap-6">
      <form
        className="flex flex-col gap-4 rounded-card bg-surface p-4 edge"
        onSubmit={(e) => {
          e.preventDefault();
          next();
        }}
      >
        <Field label="What needs doing?">
          <select
            value={kind}
            onChange={(e) => {
              setKind(e.target.value as Kind);
              setTo("");
              setOn("");
              setError(null);
            }}
            className={input}
          >
            <option value="" disabled>
              Pick an action
            </option>
            {KINDS.map(([id, label]) => (
              <option key={id} value={id}>
                {label}
              </option>
            ))}
          </select>
        </Field>
        {(kind === "correct" || kind === "release") && (
          <Field label="Room link">
            <input value={room} onChange={(e) => setRoom(e.target.value)} placeholder="https://www.rivaly.fun/rooms/…" className={input} />
          </Field>
        )}
        {kind === "correct" && (
          <div className="flex flex-col gap-1.5 text-label text-secondary">
            The right result
            <Segmented
              options={[
                { id: "yes", label: "YES wins" },
                { id: "no", label: "NO wins" },
                { id: "void", label: "Refund all" },
              ]}
              value={outcome as "yes"}
              onChange={setOutcome}
              className="self-start"
            />
          </div>
        )}
        {(kind === "stakes" || kind === "results") && (
          <Segmented
            options={[
              { id: "off", label: "Stop" },
              { id: "on", label: "Allow" },
            ]}
            value={on as "on"}
            onChange={setOn}
            className="self-start"
          />
        )}
        {kind === "caps" && (
          <div className="grid gap-4 sm:grid-cols-3">
            <Field label="Largest stake ($)">
              <input inputMode="decimal" value={caps.stake} onChange={(e) => setCaps({ ...caps, stake: e.target.value })} className={input} />
            </Field>
            <Field label="Largest room ($)">
              <input inputMode="decimal" value={caps.pool} onChange={(e) => setCaps({ ...caps, pool: e.target.value })} className={input} />
            </Field>
            <Field label="Everything ($)">
              <input inputMode="decimal" value={caps.total} onChange={(e) => setCaps({ ...caps, total: e.target.value })} className={input} />
            </Field>
          </div>
        )}
        {kind === "key" && (
          <Field label="Which key">
            <select value={role} onChange={(e) => setRole(e.target.value as typeof role)} className={input}>
              <option value="resolver">Resolver (posts results)</option>
              <option value="relayer">Relayer (sends stakes and payouts)</option>
              <option value="guardian">Guardian (holds and stops)</option>
            </select>
          </Field>
        )}
        {kind === "owner" && (
          <Field label="Owner to replace">
            <select value={remove} onChange={(e) => setRemove(e.target.value)} className={input}>
              <option value="" disabled>
                Pick an owner
              </option>
              {state.owners.map((o) => (
                <option key={o} value={o}>
                  {o}
                </option>
              ))}
            </select>
          </Field>
        )}
        {kind === "send" && (
          <Field label="Amount ($)">
            <input inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} className={input} />
          </Field>
        )}
        {(kind === "key" || kind === "owner" || kind === "send") && (
          <Field label={kind === "send" ? "Send to (an address on Elysium)" : kind === "owner" ? "New owner's address" : "New key's public address"}>
            <input value={to} onChange={(e) => setTo(e.target.value)} placeholder="0x…" autoComplete="off" spellCheck={false} className={`${input} font-mono`} />
          </Field>
        )}
        {error && <p role="alert" className="text-label text-no-ink">{error}</p>}
        <Button type="submit" variant="inverse" className="self-start" disabled={!kind}>
          Check it
        </Button>
      </form>

      <form
        className="flex flex-col gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          const p = decodeProposal(link);
          if (p) onReady(p);
          else setError("That isn't an approval link.");
        }}
      >
        <Field label="Or paste a link from another owner">
          <span className="flex gap-2">
            <input value={link} onChange={(e) => setLink(e.target.value)} className={input} />
            <Button type="submit" disabled={!link.trim()}>
              Open
            </Button>
          </span>
        </Field>
      </form>
    </div>
  );
}

// ── Step 2: check it and approve ─────────────────────────────────────────

function Review({
  reader,
  state,
  proposal,
  wallet,
  rooms,
  factsAction,
  onSigned,
  onSent,
  onStale,
  onClose,
}: {
  reader: PublicClient;
  state: SafeState;
  proposal: Proposal;
  wallet: { provider: EIP1193Provider; address: Address } | null;
  rooms: Address;
  factsAction: (roomId: string) => Promise<RoomFacts | null>;
  onSigned: (p: Proposal) => void;
  onSent: (hash: Hex, title: string) => void;
  onStale: () => void;
  onClose: () => void;
}) {
  const what: Described | null = describeCall(state, proposal);
  const blocked = proposalProblem(state, proposal);
  const [refused, setRefused] = useState<string | null | undefined>(undefined);
  const [facts, setFacts] = useState<RoomFacts | null>(null);
  const [payout, setPayout] = useState<PayoutStatus | null>(null);
  const [signed, setSigned] = useState<Map<Address, Hex>>(new Map());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const room = what?.roomId;

  useEffect(() => {
    let gone = false;
    void approvers(proposal, state.owners).then((m) => !gone && setSigned(m));
    return () => {
      gone = true;
    };
  }, [proposal, state.owners]);

  useEffect(() => {
    let gone = false;
    if (!blocked) void tryCall(reader, state, proposal).then((r) => !gone && setRefused(r));
    if (room) {
      void factsAction(room).then((f) => !gone && setFacts(f), () => undefined);
      void payoutStatus(reader, rooms, room).then((s) => !gone && setPayout(s), () => undefined);
    }
    return () => {
      gone = true;
    };
  }, [blocked, reader, state, proposal, room, rooms, factsAction]);

  const mine = wallet ? signed.has(wallet.address) : false;
  const others = [...signed.keys()].filter((a) => a !== wallet?.address).length;
  const last = others >= state.threshold - 1;
  const ready = !blocked && refused === null;

  async function approve() {
    if (!wallet || !what) return;
    setBusy(true);
    setError(null);
    try {
      const chain = NETWORK_CHAIN[state.chainId === NETWORK_CHAIN.mainnet.id ? "mainnet" : "testnet"];
      const client = createWalletClient({ account: wallet.address, chain, transport: custom(wallet.provider) });
      if (!last) {
        const signature = normalSignature(await client.signTypedData(approvalMessage(proposal)));
        const next = { ...proposal, signatures: [...signed.values(), signature] };
        if (!(await approvers(next, state.owners)).has(wallet.address)) throw new Error("Your wallet signed with a different account. Switch to your owner account and try again.");
        window.history.replaceState(null, "", `${window.location.pathname}${window.location.search}#a=${encodeProposal(next)}`);
        onSigned(next);
        return;
      }
      const { request } = await reader.simulateContract({
        account: wallet.address,
        address: state.safe,
        abi: safeAbi,
        functionName: "execTransaction",
        args: executeArgs(proposal, packSignatures(signed, wallet.address, state.threshold)),
      });
      const hash = await client.writeContract({ ...request, chain, account: wallet.address });
      const receipt = await reader.waitForTransactionReceipt({ hash, timeout: 60_000 });
      if (receipt.status !== "success") throw new Error("The contract refused it. Nothing changed.");
      onSent(hash, what.title);
    } catch (e) {
      setError(problem(e));
      onStale();
    } finally {
      setBusy(false);
    }
  }

  const url = typeof window === "undefined" ? "" : `${window.location.origin}/admin/approvals?network=${state.chainId === NETWORK_CHAIN.mainnet.id ? "mainnet" : "testnet"}#a=${encodeProposal({ ...proposal, signatures: [...signed.values()] })}`;

  return (
    <div className="rounded-card bg-surface p-4 edge">
      <h2 className="text-title-3 text-foreground">{what?.title ?? "Unknown action"}</h2>
      {what && what.lines.length > 0 && (
        <ul className="mt-2 flex flex-col gap-1 text-body text-secondary">
          {what.lines.map((l) => (
            <li key={l} className="break-words">
              {l}
            </li>
          ))}
        </ul>
      )}
      {room && (
        <div className="mt-4 border-t border-line pt-4 text-body">
          <p className="font-semibold text-foreground">{facts?.prediction ?? `Room ${room}`}</p>
          {facts?.match && (
            <p className="text-secondary">
              {facts.match}
              {facts.score ? `, ${facts.score}` : ""}
            </p>
          )}
          {payout?.outcome && (
            <p className="mt-1 text-secondary">
              The contract says <strong className="text-foreground">{payout.outcome === "void" ? "refund" : payout.outcome.toUpperCase()}</strong>
              {payout.settled ? ". The payout is fixed." : ` and pays from ${time(payout.payableAt)}${payout.held ? " (on hold)" : ""}.`}
            </p>
          )}
        </div>
      )}

      <div className="mt-4 flex flex-col gap-3 border-t border-line pt-4">
        {blocked || refused ? (
          <p role="alert" className="text-body text-no-ink">{blocked ?? refused}</p>
        ) : (
          <p className="text-label text-secondary">
            {signed.size} of {state.threshold} approvals{signed.size > 0 && <>: <span className="font-mono">{[...signed.keys()].map(short).join(", ")}</span></>}
          </p>
        )}
        {ready && mine && !last && (
          <>
            <p className="text-body text-foreground">You&apos;ve approved this. Send the link to another owner to finish it.</p>
            <Button
              variant="inverse"
              className="self-start"
              onClick={() => {
                void navigator.clipboard.writeText(url).then(() => setCopied(true), () => setError("Copy the address from your browser instead."));
              }}
            >
              {copied ? "Link copied" : "Copy the link"}
            </Button>
          </>
        )}
        {error && <p role="alert" className="text-label text-no-ink">{error}</p>}
        <div className="flex flex-wrap gap-2">
          {ready && !(mine && !last) && (
            <Button variant="primary" pending={busy} disabled={!wallet} onClick={() => void approve()}>
              {!wallet ? "Connect an owner wallet to approve" : last ? "Approve and do it now" : "Approve"}
            </Button>
          )}
          <Button variant="ghost" onClick={onClose} disabled={busy}>
            {mine && !last ? "Start another" : "Back"}
          </Button>
        </div>
      </div>
    </div>
  );
}
