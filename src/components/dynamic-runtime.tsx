"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import {
  DynamicContextProvider,
  FilterChain,
  getAuthToken,
  useDynamicContext,
  useDynamicWaas,
  useIsLoggedIn,
  useRefreshAuth,
  useRefreshUser,
  useStepUpAuthentication,
  useUserWallets,
} from "@dynamic-labs/sdk-react-core";
import { getElevatedAccessToken } from "@dynamic-labs-sdk/client";
import { ChainEnum, ProviderEnum, type TokenScope } from "@dynamic-labs/sdk-api-core";
import { SolanaWalletConnectors, isSolanaWallet } from "@dynamic-labs/solana";
import { EthereumWalletConnectors, isEthereumWallet } from "@dynamic-labs/ethereum";
import { reportWalletError, reportWalletTiming } from "@/lib/wallet/wallet-error";
import { elysium, elysiumTestnet } from "@/lib/chain/config";
import { elysiumWalletWanted } from "@/app/auth/elysium-wallet-action";
import { syncEvmWalletAddress } from "@/app/auth/wallet-sync-action";
import { publishDynamic, type BridgeWallet, type IdentityCheck } from "@/lib/wallet/dynamic-bridge";
import { IDENTITY_SCOPE } from "@/lib/withdraw-pin/types";
import { createClient } from "@/lib/supabase/client";
import { bridgeDynamicSession } from "@/app/auth/dynamic-actions";
import { prewarmDynamicAuth } from "@/app/auth/prewarm";
import { useCurrentUser } from "./current-user-provider";
import { useIsLightTheme } from "./theme-toggle";
import { RivalyWordmark } from "./rivaly-wordmark";
import { getAuthModalNext, useAuthModalState } from "@/lib/auth-modal-store";
import { clearSignOutFlag, finishDynamicLogout, signOutPending } from "@/lib/sign-out-state";
import { siteUrl } from "@/lib/site";
import { accountChangingHere } from "@/lib/tab-account";

// The Dynamic SDK and everything that talks to it directly. Loaded on its
// own, AFTER the page is usable (DynamicProvider in dynamic-provider.tsx
// decides when), so its ~740KB never holds up the app; it publishes the
// signed-in state and wallets to lib/wallet/dynamic-bridge.ts, which the rest
// of the app reads.

// Dynamic's own OAuth round-trip (opening the provider's popup, the
// redirect back) happens before onAuthSuccess ever fires, so by the time
// this screen shows, real time has already passed and more is coming —
// live-measured backend bridge latency alone runs ~0.7-1.5s. A bare
// spinner reads slower than it is; naming what's actually happening
// (verifying, then the account, then the wallet) gives the same wait
// something to say instead of nothing. Capped at 3 phrases — this is a
// utility wait, not a moment to perform on: remove friction, don't decorate it.
const BRIDGING_PHRASES = ["Verifying your login…", "Setting up your account…", "Almost there…"];

// Real hang found via a real signup recording: with no timeout, a stalled
// step (network hiccup, a hung serverless call) left the bridging overlay
// on screen indefinitely — the only way out was a manual page refresh.
// This caps the wait instead of trusting every step to always resolve.
const BRIDGE_TIMEOUT_MS = 15000;

// After signing in, how long this tab is left to show the new account by itself.
const ACCOUNT_SETTLES_MS = 10_000;

const environmentId = process.env.NEXT_PUBLIC_DYNAMIC_ENVIRONMENT_ID;

// Dynamic's wallet catalogue marks Phantom (and a few others) as Ledger-
// capable, which inserts a "Using Ledger? Toggle / Connect" screen before
// every wallet sign-in. Almost nobody signs in with a hardware wallet, so
// that screen is pure friction: report no hardware support and the wallet
// connects straight away. (Worth revisiting on mainnet if Ledger users ask.)
type ConnectorClass = ReturnType<typeof SolanaWalletConnectors>[number];
const SolanaConnectorsWithoutLedgerStep = (props: unknown): ConnectorClass[] =>
  SolanaWalletConnectors(props).map((Connector) => {
    // The catalogue's constructor types are abstract-ish; treat it as a plain class.
    const Base = Connector as unknown as new (...args: never[]) => object;
    class NoLedgerStep extends Base {
      canConnectWithHardwareWallet() {
        return false;
      }
    }
    return NoLedgerStep as unknown as ConnectorClass;
  });

// Stable reference across renders — see the memoization note below on why
// this matters. The EVM connectors are here for the Elysium embedded wallet
// only: sign-in still offers Solana wallets alone (walletsFilter below), so
// nobody can open an account with a MetaMask-style wallet.
const walletConnectors = [SolanaConnectorsWithoutLedgerStep, EthereumWalletConnectors];
const walletsFilter = FilterChain("SOL");

// Elysium isn't in Dynamic's network list, so it's added here. Both networks
// are listed (the default first): which one Rivaly runs on is switched in
// Admin, and every signature uses the chain the server's draft names.
const ELYSIUM = Number(process.env.NEXT_PUBLIC_ELYSIUM_CHAIN_ID) === elysium.id ? elysium : elysiumTestnet;
const evmNetworks = [ELYSIUM, ELYSIUM.id === elysium.id ? elysiumTestnet : elysium].map((ELYSIUM) => (
  {
    chainId: ELYSIUM.id,
    networkId: ELYSIUM.id,
    name: ELYSIUM.name,
    vanityName: ELYSIUM.name,
    iconUrls: [siteUrl("/icon.svg")],
    nativeCurrency: { ...ELYSIUM.nativeCurrency },
    rpcUrls: [...ELYSIUM.rpcUrls.default.http],
    blockExplorerUrls: ELYSIUM.blockExplorers ? [ELYSIUM.blockExplorers.default.url] : [],
  }
));

// Covers the case onAuthSuccess alone can't: Dynamic already considers
// this browser authenticated (a previous attempt got past Dynamic but
// never finished the bridge — a network hiccup, a closed tab mid-flow)
// but there's no real Rivaly/Supabase session yet. Dynamic won't let
// someone "log in" again once it thinks they already are, so without this,
// they'd be stuck on the login screen with no way to retry. Gated on
// there being no current Rivaly user so this doesn't re-run the bridge on
// every navigation once someone is actually fully signed in — Dynamic
// stays "logged in" forever after a real login, that alone isn't a signal
// anything needs to happen.
//
// Also follows account switches: each wallet is its own Rivaly account, so
// when the wallet app switches to a different wallet and Dynamic signs in as
// that one, the Rivaly account switches with it — same page, no prompt.
function DynamicAuthWatcher({ onAuthSuccess }: { onAuthSuccess: (opts?: { stayHere?: boolean }) => void }) {
  const isLoggedIn = useIsLoggedIn();
  const { user: dynamicUser, handleLogOut } = useDynamicContext();
  const currentUser = useCurrentUser();
  const attempted = useRef(false);
  const switchedFor = useRef<string | null>(null);

  useEffect(() => {
    // Mid sign-out (or one Dynamic never confirmed, even across a reload):
    // this same shape means "finish logging out", not "sign back in".
    if (isLoggedIn && !currentUser && signOutPending()) {
      void finishDynamicLogout(handleLogOut);
      return;
    }
    if (isLoggedIn && !currentUser && !attempted.current) {
      attempted.current = true;
      onAuthSuccess();
    }
  }, [isLoggedIn, currentUser, onAuthSuccess, handleLogOut]);

  useEffect(() => {
    const address = currentUser?.dynamicWalletAddress;
    if (!isLoggedIn || !dynamicUser || !address) return;
    const credentials = dynamicUser.verifiedCredentials ?? [];
    const sameAccount = credentials.some((c) => c.address === address);
    if (sameAccount || switchedFor.current === dynamicUser.userId) return;
    switchedFor.current = dynamicUser.userId ?? null;
    onAuthSuccess({ stayHere: true });
  }, [isLoggedIn, dynamicUser, currentUser, onAuthSuccess]);

  return null;
}

const IDENTITY_SCOPES = [IDENTITY_SCOPE as TokenScope];
const heldIdentityProof = () => getElevatedAccessToken({ scope: IDENTITY_SCOPE, consume: false }) ?? null;

// "Is it really you?" for an already signed-in person (the withdrawal PIN):
// Dynamic's step-up check. It picks the way they sign in, as Dynamic's own
// prompt does, and never the embedded Rivaly wallet. The result is a
// short-lived token the server verifies; nothing here is trusted on its own.
function useIdentityCheck() {
  const { user } = useDynamicContext();
  const wallets = useUserWallets();
  const stepUp = useStepUpAuthentication();

  const method = useMemo<(IdentityCheck & { id: string }) | null>(() => {
    const credentials = (user?.verifiedCredentials ?? []).filter((c) => c.signInEnabled);
    const email = credentials.find((c) => c.format === "email" && c.email);
    if (email) return { kind: "email", label: email.email!, id: email.id };
    const wallet = wallets.find((w) => !w.connector?.isEmbeddedWallet && credentials.some((c) => c.id === w.id));
    if (wallet) return { kind: "wallet", label: wallet.connector?.name ?? "your wallet", id: wallet.id };
    const google = credentials.find((c) => c.format === "oauth" && c.oauthProvider === ProviderEnum.Google);
    return google ? { kind: "google", label: "Google", id: google.id } : null;
  }, [user, wallets]);

  // Read through a ref: the SDK's functions change on every step, and the
  // bridge store shouldn't re-publish to the whole app each time.
  const latest = useRef({ stepUp, method });
  useEffect(() => {
    latest.current = { stepUp, method };
  });

  const actions = useMemo(
    () => ({
      sendIdentityCode: async () => {
        const { stepUp, method } = latest.current;
        return method?.kind === "email" && (await stepUp.sendOtp({ credentialId: method.id })) !== null;
      },
      checkIdentityCode: async (code: string) => {
        const res = await latest.current.stepUp.verifyOtp({ verificationToken: code, requestedScopes: IDENTITY_SCOPES });
        return res ? (res.elevatedAccessToken ?? heldIdentityProof()) : null;
      },
      askWalletOrGoogle: async () => {
        const { stepUp, method } = latest.current;
        const before = heldIdentityProof();
        if (method?.kind === "wallet") await stepUp.verifyWallet({ walletId: method.id, requestedScopes: IDENTITY_SCOPES });
        else if (method?.kind === "google") await stepUp.verifySocial({ provider: ProviderEnum.Google, requestedScopes: IDENTITY_SCOPES });
        // Neither call says how it went; a new token does.
        const now = heldIdentityProof();
        return now !== before ? now : null;
      },
      heldIdentityProof,
    }),
    [],
  );
  const kind = method?.kind;
  const label = method?.label;
  const identity = useMemo<IdentityCheck | null>(() => (kind && label ? { kind, label } : null), [kind, label]);
  return { identity, actions };
}

// Publishes Dynamic's state to the bridge store whenever it changes. The
// wallet objects are wrapped so the rest of the app never imports the SDK.
function DynamicPublisher() {
  const { sdkHasLoaded, user, handleLogOut } = useDynamicContext();
  const loggedIn = useIsLoggedIn();
  const wallets = useUserWallets();
  const refreshAuth = useRefreshAuth();
  const refreshUser = useRefreshUser();
  const { identity, actions: identityActions } = useIdentityCheck();

  const bridged = useMemo<BridgeWallet[]>(
    () =>
      wallets.map((w) => {
        const wallet = w as unknown as BridgeWallet;
        return {
          address: w.address,
          isSolana: isSolanaWallet(w),
          isEvm: isEthereumWallet(w),
          isEmbedded: Boolean(w.connector?.isEmbeddedWallet),
          signTypedData: isEthereumWallet(w)
            ? async (data) => {
                // The chain the server's draft was made for, never a guess.
                const chainId = Number((data as { domain?: { chainId?: number | bigint } }).domain?.chainId ?? ELYSIUM.id);
                const client = await w.getWalletClient(String(chainId));
                return client.signTypedData({ ...data, account: client.account } as Parameters<typeof client.signTypedData>[0]);
              }
            : undefined,
          getSigner: () => wallet.getSigner(),
          sendBalance: (args) => wallet.sendBalance(args),
        };
      }),
    [wallets],
  );
  const userId = user?.userId ?? null;
  const credentials = useMemo(() => (user?.verifiedCredentials ?? []).flatMap((c) => (c.address ? [c.address] : [])), [user]);

  useEffect(() => {
    if (!sdkHasLoaded) return;
    publishDynamic(
      { loggedIn, wallets: bridged, userId, credentialAddresses: credentials, identity },
      {
        logOut: () => handleLogOut(),
        refreshAuth: () => refreshAuth(),
        refreshUser: () => refreshUser(),
        getAuthToken: () => getAuthToken(),
        ...identityActions,
      },
    );
  }, [sdkHasLoaded, loggedIn, bridged, userId, credentials, identity, identityActions, handleLogOut, refreshAuth, refreshUser]);

  return null;
}

const ERROR_MESSAGES: Record<string, string> = {
  missing_code: "That sign-in link was incomplete — try again.",
  auth_failed: "That sign-in link expired or was already used — try again.",
};

// The Elysium wallet, created in the background (no prompt) for accounts the
// Elysium switch covers, the first time they're signed in without one, then
// its address saved to the account (the server reads it from the verified
// token, never from here). Solana wallets are untouched; everyone else gets
// nothing new. Tried once per account per page load; a failure is retried on
// the next load, and the save is a no-op once the address is on the account.
//
// Dynamic's own "create on sign up" also makes the EVM wallet at sign-in (it
// has to stay on: it makes everyone's Solana wallet too). Creating ours at the
// same moment races it, and the loser shows Dynamic's "Let's try that again"
// screen, which reloads the page when closed. So we give Dynamic's a head
// start and only create one ourselves if none has appeared by then.
const DYNAMIC_HEAD_START_MS = 15_000;

function ElysiumWalletProvisioner() {
  const { sdkHasLoaded, user } = useDynamicContext();
  const loggedIn = useIsLoggedIn();
  const wallets = useUserWallets();
  const currentUser = useCurrentUser();
  const refreshUser = useRefreshUser();
  const refreshAuth = useRefreshAuth();
  const router = useRouter();
  const { createWalletAccount, dynamicWaasIsEnabled } = useDynamicWaas();
  const triedFor = useRef<string | null>(null);
  // Only a Dynamic-made (embedded) EVM wallet counts. Someone who signed in
  // with MetaMask, Rabby or another outside EVM wallet still needs their
  // Rivaly wallet made: the server never uses an outside wallet for money
  // (lib/wallet/evm-credential.ts), so counting it here left them with none.
  const hasEvm =
    wallets.some((w) => isEthereumWallet(w) && Boolean(w.connector?.isEmbeddedWallet)) ||
    (user?.verifiedCredentials ?? []).some(
      (c) => ["eip155", "evm"].includes(String(c.chain ?? "").toLowerCase()) && Boolean(c.address) && c.walletProvider === "embeddedWallet",
    );
  // Every account has its Solana wallet; none listed yet means the list is still loading.
  const walletsLoaded = wallets.length > 0;
  const userId = currentUser?.id ?? null;
  // Read by the wait below, which outlives the render it started in.
  const hasEvmNow = useRef(hasEvm);
  useEffect(() => {
    hasEvmNow.current = hasEvm;
  }, [hasEvm]);

  useEffect(() => {
    if (!sdkHasLoaded || !loggedIn || !userId || !walletsLoaded) return;
    if (!hasEvm && !dynamicWaasIsEnabled) return;
    if (triedFor.current === userId) return;
    triedFor.current = userId;
    void (async () => {
      if (!hasEvm) {
        if (!(await elysiumWalletWanted().catch(() => false))) return;
        const createStarted = Date.now();
        try {
          const deadline = Date.now() + DYNAMIC_HEAD_START_MS;
          while (!hasEvmNow.current && Date.now() < deadline) await new Promise((r) => setTimeout(r, 500));
          // Still none: Dynamic didn't make one, so we do.
          if (!hasEvmNow.current) await createWalletAccount([ChainEnum.Evm]);
          // A fresh sign-in token that lists the new wallet, for the server to read.
          await refreshUser();
          await refreshAuth();
        } catch (e) {
          reportWalletError("wallet-create", e, Date.now() - createStarted);
          return;
        }
      }
      const saved = await syncEvmWalletAddress(getAuthToken()).catch(() => null);
      // Just saved: reload the account so its Elysium balance shows.
      if (saved?.filled) router.refresh();
    })();
  }, [sdkHasLoaded, loggedIn, userId, walletsLoaded, hasEvm, dynamicWaasIsEnabled, createWalletAccount, refreshUser, refreshAuth, router]);

  return null;
}

// The actual sign-in/sign-up UI is Dynamic's own prebuilt modal, not a
// custom-built one — it already covers Google, email OTP, and 150+ wallets
// out of the box, and any look-and-feel changes happen in Dynamic's own
// dashboard (Design settings), not in this codebase. This component is just
// the bridge: every openAuthModal() call anywhere in the app (the nav CTA,
// a protected action's redirect, the /login route shim) bumps openId in
// auth-modal-store.ts, and this watcher reacts to that by calling Dynamic's
// setShowAuthFlow(true) — it has to live inside DynamicContextProvider's
// tree since that hook only works for its descendants, which DynamicAuthBridge
// itself (the component that renders DynamicContextProvider) isn't.
function AuthFlowTrigger({ onUrlError }: { onUrlError: (message: string) => void }) {
  const { setShowAuthFlow } = useDynamicContext();
  const { error, openId } = useAuthModalState();
  const seen = useRef(0);

  useEffect(() => {
    if (openId === seen.current) return;
    seen.current = openId;
    if (error) onUrlError(ERROR_MESSAGES[error] ?? error);
    setShowAuthFlow(true);
    // Fire-and-forget — see prewarm.ts for why. Never awaited: the modal
    // must open immediately regardless of whether this succeeds.
    void prewarmDynamicAuth();
  }, [openId, error, setShowAuthFlow, onUrlError]);

  return null;
}

// One global success handler for every way Dynamic can authenticate
// someone (Google, Apple, email OTP, or a connected wallet) — mounted at
// the provider level rather than duplicated per-page, since "a Dynamic
// login just succeeded" should always mean the same thing everywhere:
// bridge it into a real Supabase session, then continue wherever the user
// was headed. See src/app/auth/dynamic-actions.ts for what the bridge
// itself does.
export function DynamicRuntime() {
  const router = useRouter();
  const [bridging, setBridging] = useState(false);
  const [bridgeError, setBridgeError] = useState<string | null>(null);
  const [phraseIndex, setPhraseIndex] = useState(0);
  // Dynamic's own modal has no "auto" that follows Rivaly's manual
  // light/dark toggle (its own "auto" only follows the OS's
  // prefers-color-scheme) — this keeps the two in sync explicitly instead.
  // A separate top-level prop from `settings`, so changing it can't trip
  // the settings-memoization issue described below.
  const isLightTheme = useIsLightTheme();

  // Advances through BRIDGING_PHRASES on a fixed clock rather than tying
  // each phrase to a real step finishing — the real steps don't have even,
  // predictable durations (see the login-speed numbers this was measured
  // against), and a phrase that visibly stalls mid-word reads worse than
  // one that just keeps moving.
  useEffect(() => {
    if (!bridging) return;
    const id = setInterval(() => {
      setPhraseIndex((i) => Math.min(i + 1, BRIDGING_PHRASES.length - 1));
    }, 900);
    return () => clearInterval(id);
  }, [bridging]);

  // Guards against a real double-fire: Dynamic's own onAuthSuccess event
  // and DynamicAuthWatcher's recovery effect both call this same function,
  // and nothing previously stopped both from running concurrently for the
  // same real login (the watcher's isLoggedIn && !currentUser condition
  // can be true for a moment even during a completely normal login, before
  // the bridge has had a chance to establish a session). Two concurrent
  // bridge attempts racing generateLink against each other is exactly the
  // kind of thing that invalidates the other's magic-link token underneath
  // it — a re-entrant call while one is already running is just a no-op.
  const inFlightRef = useRef(false);

  const handleAuthSuccess = useCallback(async (opts?: { stayHere?: boolean }) => {
    if (inFlightRef.current) return;
    if (signOutPending()) return; // never re-bridge a session the user just signed out of
    const dynamicJwt = getAuthToken();
    if (!dynamicJwt) return;

    inFlightRef.current = true;
    setBridgeError(null);
    setPhraseIndex(0);
    setBridging(true);

    // Found via a real signup recording: with no timeout, a stalled step
    // left this overlay on screen indefinitely — the sign-in had actually
    // already gone through underneath it, invisible behind the stuck full-
    // screen state, and the only way out was a manual refresh. This just
    // stops blocking the UI past a reasonable wait; it doesn't cancel the
    // underlying work, so a slow-but-eventually-successful attempt still
    // redirects on its own if it finishes after the timeout fires.
    let timedOut = false;
    const timeoutId = setTimeout(() => {
      timedOut = true;
      inFlightRef.current = false;
      setBridging(false);
      setBridgeError("That's taking longer than expected — try again.");
    }, BRIDGE_TIMEOUT_MS);

    // How long each part took (ms), to the server log; measures only.
    const signInTimes: Record<string, number> = {};
    const signInStarted = performance.now();
    let signInOk = false;
    const accountChanged = accountChangingHere();
    try {
      const result = await bridgeDynamicSession(dynamicJwt);
      signInTimes.bridge = performance.now() - signInStarted;
      if (!result.ok) {
        if (!timedOut) setBridgeError(result.error);
        return;
      }

      const supabase = createClient();
      const sessionStarted = performance.now();
      const { error } = await supabase.auth.verifyOtp({
        token_hash: result.hashedToken,
        type: "magiclink",
      });
      signInTimes.session = performance.now() - sessionStarted;
      if (error) {
        if (!timedOut) setBridgeError("Couldn't sign you in — try again.");
        return;
      }
      signInOk = true;

      // Read off the auth-modal store rather than the URL — the modal can
      // now open over any page (not just a dedicated /login?next=...
      // route), so by the time a login actually finishes, the page the
      // user is sitting on may have no relationship to where they were
      // headed. The store is the one place that value still reliably
      // exists.
      const next = opts?.stayHere ? `${window.location.pathname}${window.location.search}` : getAuthModalNext();
      const destination = result.usernameIsPlaceholder
        ? `/auth/complete-profile?next=${encodeURIComponent(next)}`
        : next;

      router.push(destination);
      router.refresh();
    } finally {
      clearTimeout(timeoutId);
      // The page takes a moment to come back as the new account.
      setTimeout(accountChanged, signInOk ? ACCOUNT_SETTLES_MS : 0);
      // sincePageStart: how far into this page load the sign-in finished
      // (covers Dynamic's own login steps before ours started).
      reportWalletTiming("sign-in", { ...signInTimes, total: performance.now() - signInStarted, sincePageStart: performance.now() }, signInOk);
      // The runtime is mounted once at the root and never
      // unmounts on a client-side navigation — router.push above changes
      // the page underneath, not this component, so bridging has to be
      // explicitly cleared here. This exact line was missing before: the
      // success path used to just navigate away and leave bridging stuck
      // true forever, which is why the overlay never went away on its own.
      if (!timedOut) {
        setBridging(false);
        inFlightRef.current = false;
      }
    }
  }, [router]);

  // DynamicContextProvider takes this whole object as one `settings` prop —
  // a fresh object/array/function on every render (which a plain inline
  // literal here would be) reads as "the config changed" and can tear down
  // and re-register its internal auth-success listener mid-flight, which is
  // exactly the kind of thing that silently drops an in-progress OAuth
  // redirect's completion event. Memoizing keeps it referentially stable.
  const settings = useMemo(
    () => ({
      environmentId: environmentId ?? "",
      walletConnectors,
      walletsFilter,
      overrides: { evmNetworks },
      // The sign-in modal's consent line links these.
      termsOfServiceUrl: siteUrl("/terms"),
      privacyPolicyUrl: siteUrl("/privacy"),
      events: {
        // A genuine sign-in from the modal — it overrides any unfinished sign-out.
        onAuthSuccess: () => {
          clearSignOutFlag();
          void handleAuthSuccess();
        },
      },
    }),
    [handleAuthSuccess],
  );

  return (
    <DynamicContextProvider settings={settings} theme={isLightTheme ? "light" : "dark"}>
      <DynamicPublisher />
      <DynamicAuthWatcher onAuthSuccess={handleAuthSuccess} />
      <ElysiumWalletProvisioner />
      <AuthFlowTrigger onUrlError={setBridgeError} />

      {/* A dimmed overlay, not an opaque full-page takeover — same
          backdrop-plus-centered-card treatment Dynamic's own "Logging you
          in" step already uses, so this reads as one continuous moment
          instead of two different UI languages back to back. The page
          stays dimly visible underneath instead of vanishing behind a flat
          background, which also makes it obvious this is a brief overlay
          on top of something, not a new screen you've navigated to. */}
      {bridging && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-sm">
          <div className="flex flex-col items-center gap-4 rounded-card bg-surface-elevated px-10 py-8 shadow-pop">
            <RivalyWordmark height={28} />
            <p key={phraseIndex} className="stagger-in font-display text-body text-secondary" role="status">
              {BRIDGING_PHRASES[phraseIndex]}
            </p>
          </div>
        </div>
      )}
      {bridgeError && !bridging && (
        <div className="fixed inset-x-0 bottom-[calc(1.5rem+env(safe-area-inset-bottom))] z-50 mx-auto w-fit rounded-control bg-surface px-4 py-3 text-body text-no-ink shadow-pop">
          {bridgeError}
        </div>
      )}
    </DynamicContextProvider>
  );
}

