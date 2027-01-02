import type { EIP1193Provider } from "viem";

const code = (e: unknown) => (e as { code?: number } | null)?.code;

/** The account a wallet shares with this page. */
export async function sharedAccount(provider: EIP1193Provider): Promise<string | null> {
  const [address] = await provider.request({ method: "eth_requestAccounts" });
  return address ?? null;
}

/**
 * Asks the wallet again, so someone with several accounts can choose another.
 * A wallet that already knows this page answers with the same account and shows
 * nothing, so it's made to forget the page first. Wallets that can't do that
 * get their own account picker instead.
 */
export async function anotherAccount(provider: EIP1193Provider): Promise<string | null> {
  try {
    await provider.request({ method: "wallet_revokePermissions", params: [{ eth_accounts: {} }] });
  } catch (e) {
    if (code(e) === 4001) throw e;
    try {
      await provider.request({ method: "wallet_requestPermissions", params: [{ eth_accounts: {} }] });
    } catch (e2) {
      if (code(e2) === 4001) throw e2;
    }
  }
  return sharedAccount(provider);
}

/** Calls back when the account is switched inside the wallet itself. */
export function onAccountSwitch(provider: EIP1193Provider, then: (address: string) => void): () => void {
  const heard = (accounts: readonly string[]) => {
    if (accounts[0]) then(accounts[0]);
  };
  provider.on?.("accountsChanged", heard);
  return () => provider.removeListener?.("accountsChanged", heard);
}
