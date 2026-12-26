"use client";

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { dynamic, requestDynamic, useDynamicState, whenDynamicReady, type BridgeWallet } from "./dynamic-bridge";
import { syncWalletAddress } from "@/app/auth/wallet-sync-action";
import { openAuthModal } from "@/lib/auth-modal-store";
import { createClient } from "@/lib/supabase/client";
import { useCurrentUser } from "@/components/current-user-provider";
import { reportWalletTiming } from "./wallet-error";

// A wallet as the app sees it — published by the Dynamic runtime through the
// bridge (dynamic-bridge.ts), so nothing here imports Dynamic's SDK.
export type UserWallet = BridgeWallet;

export interface WalletState {
  /** This account has a saved wallet address (balance can be read). */
  isReal: boolean;
  /**
   * Where this account's money is: always Elysium. `balanceAddress` is the
   * Elysium wallet the balance belongs to (and the deposit address).
   * `address` is the same wallet: the one that signs stakes and withdrawals.
   * (Dynamic's sign-in still makes a Solana wallet too; it holds no money and
   * only keeps the account's identity.)
   */
  chain: "elysium";
  balanceAddress: string | null;
  address: string | null;
  usdcBalance: number;
  /** False until the first successful read. Keeps a not-yet-known balance
   *  from rendering as a confident "$0.00", which would be a lie. */
  hasLoaded: boolean;
  /** Real USDC (mainnet) or test USDC (testnet). Null until the server has said which. */
  realMoney: boolean | null;
  /** Deposits from other networks are on (mainnet only, switched in Admin). */
  otherNetworks: boolean;
  /** Withdrawals to other networks are on (its own switch). */
  withdrawNetworks: boolean;
  /** Tips are on for this account. */
  tips: boolean;
  /** The Elysium wallet object that can actually sign — matched to `address`. */
  signingWallet: UserWallet | null;
  /**
   * Can this user stake right now:
   * ready — the account's wallet is live and can sign;
   * loading — Dynamic is restoring the session or still creating/saving the
   *   Elysium wallet (made a moment after sign-in, the first time);
   * no_wallet — the Elysium wallet never appeared (rare; offer a fresh sign-in);
   * mismatch — Dynamic has a different Elysium wallet than this account's;
   * expired — the wallet login timed out while this page was open. Rivaly
   *   never signs anyone out mid-use: the stake button keeps its normal label
   *   and a tap is a quick sign-in that comes straight back to the stake;
   * unavailable — the sign-in/wallet kit couldn't load (blocked, offline, or
   *   still nothing after a minute). Offered as a retry instead of an endless
   *   "getting ready".
   */
  status: "signed_out" | "loading" | "ready" | "no_wallet" | "mismatch" | "expired" | "unavailable";
  connectedAddress: string | null;
  /** Fresh wallet sign-in, then back to `next` — only for the rare states above. */
  reconnect: (next: string) => Promise<void>;
  refresh: () => void;
}

const WalletContext = createContext<WalletState | null>(null);

// Balances are re-read this often while the app is visible.
const ELYSIUM_POLL_MS = 6_000;

// Through our server (it holds the chain settings).
interface Read {
  usdc: number;
  realMoney: boolean;
  otherNetworks: boolean;
  withdrawNetworks: boolean;
  tips: boolean;
}
async function readBalance(address: string): Promise<Read> {
  const res = await fetch(`/api/wallet/balance?address=${encodeURIComponent(address)}`, { cache: "no-store" });
  if (!res.ok) throw new Error("balance unavailable");
  const body = (await res.json()) as { usdc: number; network?: string; otherNetworks?: boolean; withdrawNetworks?: boolean; tips?: boolean };
  const realMoney = body.network === "mainnet";
  return { usdc: body.usdc, realMoney, otherNetworks: realMoney && body.otherNetworks === true, withdrawNetworks: realMoney && body.withdrawNetworks === true, tips: body.tips === true };
}

// One balance read for the whole app. Every wallet surface (top bar chip,
// /wallet, Profile's PNL card, both deposit entry points) used to call its
// own balance hook, which meant the same fetch several times per page.
//
// The address comes from profiles.dynamic_wallet_address — server-rendered
// with the page — rather than from Dynamic's client-side primaryWallet.
// That fixes a real production bug: the Supabase session outlives Dynamic's
// own client session, so on a fresh load primaryWallet was frequently null
// while the user was very much signed in, which left the deposit sheet
// stuck on "Setting up your wallet address" and the balance silently
// reading 0. It also guarantees the balance shown and the deposit address
// given out always belong to the same wallet, which wasn't true when a user
// connected a second external wallet and Dynamic made that one primary.
export function WalletProvider({ children }: { children: React.ReactNode }) {
  const profile = useCurrentUser();
  // The sign-in (Solana) wallet: identity only. Saved if missing, nothing else.
  const signInAddress = profile?.dynamicWalletAddress ?? null;
  const chain = "elysium" as const;
  // The wallet whose balance is shown, and the one that signs. An account whose
  // Elysium wallet is still being created has none yet (the balance reads
  // "checking…", and the stake button "Getting your wallet ready…").
  const balanceAddress = profile?.elysium ? (profile?.evmWalletAddress ?? null) : null;
  const address = balanceAddress;
  const dyn = useDynamicState();
  const wallets = dyn.wallets;
  const sdkHasLoaded = dyn.load === "ready";
  const dynamicLoggedIn = dyn.loggedIn;
  const router = useRouter();
  const [syncing, setSyncing] = useState(false);
  const [walletTimedOut, setWalletTimedOut] = useState(false);
  const syncedFor = useRef<string | null>(null);

  // The wallets Dynamic has for this user right now. Dynamic builds this list
  // from its own logged-in user.
  const dynamicSolAddress = wallets.find((w) => w.isSolana)?.address ?? null;
  // The Rivaly wallet is Dynamic's embedded one; an outside EVM wallet
  // (MetaMask, Rabby) is only a way to sign in.
  const dynamicEvmAddress = wallets.find((w) => w.isEvm && w.isEmbedded)?.address ?? null;

  // True once Dynamic has been logged in at any point on this page load.
  // (State adjusted during render — React's pattern for deriving from a
  // changing value; it only ever flips false → true once.)
  const [wasLoggedIn, setWasLoggedIn] = useState(false);
  if (dynamicLoggedIn && !wasLoggedIn) setWasLoggedIn(true);

  // Opening the app with a wallet login that has already expired: nobody was
  // mid-anything, so sign out of Rivaly too rather than show a signed-in
  // screen whose wallet can't sign. The next action asks for one sign-in.
  // Only ever on arrival — if the login lapses while the page is open, the
  // user is left alone (status "expired" above). The short grace period
  // rides out Dynamic settling right after load.
  useEffect(() => {
    if (!profile || !sdkHasLoaded || dynamicLoggedIn || wasLoggedIn) return;
    const id = window.setTimeout(() => {
      void createClient()
        .auth.signOut()
        .then(() => router.refresh());
    }, 1500);
    return () => window.clearTimeout(id);
  }, [profile, sdkHasLoaded, dynamicLoggedIn, wasLoggedIn, router]);

  // Rolling login: while someone is actually using Rivaly, renew Dynamic's
  // session so its expiry keeps moving forward (Dynamic re-arms its logout
  // timer from the renewed token). Active = tab visible + a tap, key or
  // scroll in the last few minutes; renew at most every 30 minutes. So you
  // stay signed in while you use it, and sign in again only after a real
  // break longer than the session length set in Dynamic's dashboard.
  useEffect(() => {
    if (!profile || !dynamicLoggedIn) return;
    let lastActivity = Date.now();
    let lastRenew = Date.now();
    const onActivity = () => {
      lastActivity = Date.now();
    };
    const events = ["pointerdown", "keydown", "scroll", "visibilitychange"] as const;
    events.forEach((e) => window.addEventListener(e, onActivity, { passive: true }));
    const id = window.setInterval(() => {
      const now = Date.now();
      const active = document.visibilityState === "visible" && now - lastActivity < 5 * 60_000;
      if (!active || now - lastRenew < 30 * 60_000) return;
      lastRenew = now;
      void dynamic.refreshAuth().catch(() => undefined);
    }, 60_000);
    return () => {
      window.clearInterval(id);
      events.forEach((e) => window.removeEventListener(e, onActivity));
    };
  }, [profile, dynamicLoggedIn]);

  // Save a missing wallet address the moment Dynamic's wallet exists. A fresh
  // signup's embedded wallet is created a beat after login, so the address
  // often wasn't in the token the sign-in bridge saw. Refresh Dynamic's user,
  // hand its fresh token to the server (which verifies it and only ever fills
  // a missing address), then reload. Re-runs whenever a new wallet appears.
  useEffect(() => {
    if (!profile || signInAddress || !dynamicLoggedIn || !dynamicSolAddress) return;
    if (syncedFor.current === dynamicSolAddress) return;
    syncedFor.current = dynamicSolAddress;
    let cancelled = false;
    void (async () => {
      setSyncing(true);
      try {
        await dynamic.refreshUser().catch(() => undefined);
        const res = await syncWalletAddress(dynamic.getAuthToken());
        if (res.filled && !cancelled) router.refresh();
      } finally {
        if (!cancelled) setSyncing(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [profile, signInAddress, dynamicLoggedIn, dynamicSolAddress, router]);

  // The kit loads in the background (it's big — tens of seconds on a slow
  // phone connection is normal). Only a real failure, or still nothing a
  // minute after it started, reads as "unavailable" with a retry.
  const [sdkSlow, setSdkSlow] = useState(false);
  useEffect(() => {
    if (!profile || dyn.load !== "loading") return;
    const id = window.setTimeout(() => setSdkSlow(true), 60_000);
    return () => window.clearTimeout(id);
  }, [profile, dyn.load]);
  const sdkUnavailable = dyn.load === "failed" || (sdkSlow && !sdkHasLoaded);

  // Waiting on the Elysium wallet shouldn't spin forever if it never comes.
  // Its creation waits up to 15s for Dynamic's own first, so allow well past that.
  useEffect(() => {
    if (!profile || address || !dynamicLoggedIn) return;
    const id = window.setTimeout(() => setWalletTimedOut(true), 45_000);
    return () => window.clearTimeout(id);
  }, [profile, address, dynamicLoggedIn]);

  // A balance is only ever shown for the wallet it was read from. Stored with
  // its owner, so switching accounts on the same page (sign out, sign in as
  // someone else — no reload) can never show the previous account's money,
  // and a slow read for the old wallet landing late is simply ignored.
  const [read, setRead] = useState<(Read & { owner: string }) | null>(null);
  const current = read && read.owner === balanceAddress ? read : null;
  const usdcBalance = current?.usdc ?? 0;
  const hasLoaded = current !== null;
  const realMoney = current?.realMoney ?? null;
  const otherNetworks = current?.otherNetworks ?? false;
  const withdrawNetworks = current?.withdrawNetworks ?? false;
  const tips = current?.tips ?? false;

  // Signing needs the wallet object, and it must be this account's Elysium
  // wallet — never just whichever wallet Dynamic considers primary.
  const signingWallet = useMemo(
    () => (address ? wallets.find((w) => w.isEvm && w.address.toLowerCase() === address.toLowerCase()) ?? null : null),
    [wallets, address],
  );

  const retryTimer = useRef<number | undefined>(undefined);
  // The address the page is on right now — a read for any other wallet is dropped.
  const liveAddress = useRef(balanceAddress);
  useEffect(() => {
    liveAddress.current = balanceAddress;
    window.clearTimeout(retryTimer.current);
  }, [balanceAddress]);
  const load = useCallback(async () => {
    if (!balanceAddress) return;
    const owner = balanceAddress;
    // Keep this wallet's last known-good value on failure — a stale-but-real
    // number beats a zero that never happened — and retry a few times with
    // backoff so a blip on the first read doesn't leave "—" up until the next
    // focus.
    async function attemptRead(attempt: number): Promise<void> {
      window.clearTimeout(retryTimer.current);
      try {
        const balance = await readBalance(owner);
        if (liveAddress.current === owner) setRead({ owner, ...balance });
      } catch {
        if (attempt < 4 && liveAddress.current === owner) retryTimer.current = window.setTimeout(() => void attemptRead(attempt + 1), 2000 * 2 ** attempt);
      }
    }
    await attemptRead(0);
  }, [balanceAddress]);
  useEffect(() => () => window.clearTimeout(retryTimer.current), []);

  useEffect(() => {
    if (!balanceAddress) return;
    // One read on mount / when the address first becomes known.
    void load();
  }, [balanceAddress, load]);

  // Live: a light re-read every few seconds while the tab is visible, so any
  // deposit, withdrawal, stake or payout shows up shortly after it lands —
  // including money sent from outside Rivaly.
  useEffect(() => {
    if (!balanceAddress) return;
    const id = window.setInterval(() => {
      if (document.visibilityState === "visible") void load();
    }, ELYSIUM_POLL_MS);
    return () => window.clearInterval(id);
  }, [balanceAddress, load]);

  // And straight away when the tab regains focus.
  useEffect(() => {
    if (!balanceAddress) return;
    const onWake = () => {
      if (document.visibilityState === "visible") void load();
    };
    window.addEventListener("focus", onWake);
    document.addEventListener("visibilitychange", onWake);
    return () => {
      window.removeEventListener("focus", onWake);
      document.removeEventListener("visibilitychange", onWake);
    };
  }, [balanceAddress, load]);

  // Defined outside the memo below on purpose: as an inline arrow inside it,
  // refresh got a new identity on every balance change, and consumers keying
  // an effect on it (the deposit sheet's poll) would tear down and restart
  // that effect each time. This way its identity only changes with the address.
  const refresh = useCallback(() => void load(), [load]);

  const connectedAddress = dynamicEvmAddress;
  const status: WalletState["status"] = !profile
    ? "signed_out"
    : signingWallet
      ? "ready"
      : sdkUnavailable
        ? "unavailable"
        : sdkHasLoaded && !dynamicLoggedIn && wasLoggedIn
        ? "expired"
        : !sdkHasLoaded || !dynamicLoggedIn || syncing
        ? "loading" // restoring, or the arrival check is about to sign out
        : !address
          ? walletTimedOut
            ? "no_wallet"
            : "loading"
          : dynamicEvmAddress
            ? "mismatch"
            : "loading";

  // How long this page waited for a wallet that can sign (ms since the page
  // started loading): once per page load, to the server log. kit = Dynamic's
  // kit up and its login known; ready = the Elysium wallet can sign.
  const kitAt = useRef<number | null>(null);
  useEffect(() => {
    if (sdkHasLoaded && kitAt.current === null) kitAt.current = performance.now();
  }, [sdkHasLoaded]);
  const readyReported = useRef(false);
  useEffect(() => {
    if (status !== "ready" || readyReported.current) return;
    readyReported.current = true;
    reportWalletTiming("wallet-ready", { kit: kitAt.current ?? NaN, ready: performance.now() });
  }, [status]);

  // Dynamic won't reopen its login while it believes someone is logged in,
  // so clear it first; the sign-in that follows restores both sessions and
  // returns to `next`.
  const reconnect = useCallback(
    async (next: string) => {
      // The kit may still be on its way (or failed): ask for it and wait; if it
      // never comes, reload into `next` so a fresh page can try again.
      if (!sdkHasLoaded) {
        requestDynamic();
        try {
          await whenDynamicReady();
        } catch {
          window.location.assign(next);
          return;
        }
      }
      if (dynamicLoggedIn) await dynamic.logOut().catch(() => undefined);
      openAuthModal({ next });
    },
    [sdkHasLoaded, dynamicLoggedIn],
  );

  const value = useMemo<WalletState>(
    () => ({
      isReal: balanceAddress !== null,
      chain,
      balanceAddress,
      address,
      usdcBalance,
      hasLoaded,
      realMoney,
      otherNetworks,
      withdrawNetworks,
      tips,
      signingWallet,
      status,
      connectedAddress,
      reconnect,
      refresh,
    }),
    [chain, balanceAddress, address, usdcBalance, hasLoaded, realMoney, otherNetworks, withdrawNetworks, tips, signingWallet, status, connectedAddress, reconnect, refresh],
  );

  return <WalletContext.Provider value={value}>{children}</WalletContext.Provider>;
}

export function useWallet(): WalletState {
  const state = useContext(WalletContext);
  if (!state) {
    // Mounted at the root layout, so this only happens if a surface renders
    // outside it — worth failing loudly rather than silently showing zeros.
    throw new Error("useWallet must be used inside WalletProvider");
  }
  return state;
}
