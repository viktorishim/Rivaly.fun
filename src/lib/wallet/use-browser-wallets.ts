"use client";

import { useEffect, useState } from "react";
import type { EIP1193Provider } from "viem";

export interface BrowserWallet {
  name: string;
  /** The wallet's own picture, as it announces it. */
  icon: string | null;
  provider: EIP1193Provider;
}

/** Wallets in this browser: the ones that announce themselves, or a wallet app's own. */
export function useBrowserWallets(): BrowserWallet[] {
  const [found, setFound] = useState<BrowserWallet[]>([]);
  useEffect(() => {
    const seen = new Map<string, BrowserWallet>();
    const on = (e: Event) => {
      const d = (e as CustomEvent<{ info: { uuid: string; name: string; icon?: string }; provider: EIP1193Provider }>).detail;
      if (!d?.info || !d.provider) return;
      seen.set(d.info.uuid, { name: d.info.name, icon: d.info.icon?.startsWith("data:image/") ? d.info.icon : null, provider: d.provider });
      setFound([...seen.values()]);
    };
    window.addEventListener("eip6963:announceProvider", on);
    window.dispatchEvent(new Event("eip6963:requestProvider"));
    const t = setTimeout(() => {
      const old = (window as { ethereum?: EIP1193Provider }).ethereum;
      if (seen.size === 0 && old) setFound([{ name: "your wallet", icon: null, provider: old }]);
    }, 400);
    return () => {
      clearTimeout(t);
      window.removeEventListener("eip6963:announceProvider", on);
    };
  }, []);
  return found;
}
