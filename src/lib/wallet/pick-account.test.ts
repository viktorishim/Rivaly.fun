import assert from "node:assert/strict";
import { test } from "node:test";
import type { EIP1193Provider } from "viem";
import { anotherAccount, onAccountSwitch } from "./pick-account.ts";

type Answer = (() => unknown) | undefined;
function wallet(answers: Record<string, Answer>) {
  const asked: string[] = [];
  const listeners = new Set<(a: string[]) => void>();
  const provider = {
    request: async ({ method }: { method: string }) => {
      asked.push(method);
      const answer = answers[method];
      if (!answer) throw Object.assign(new Error("unsupported"), { code: 4200 });
      return answer();
    },
    on: (_: string, f: (a: string[]) => void) => listeners.add(f),
    removeListener: (_: string, f: (a: string[]) => void) => listeners.delete(f),
  } as unknown as EIP1193Provider;
  return { provider, asked, say: (a: string[]) => listeners.forEach((f) => f(a)) };
}
const no = () => {
  throw Object.assign(new Error("no"), { code: 4001 });
};

test("the wallet forgets the page, then asks which account", async () => {
  const w = wallet({ wallet_revokePermissions: () => null, eth_requestAccounts: () => ["0xb"] });
  assert.equal(await anotherAccount(w.provider), "0xb");
  assert.deepEqual(w.asked, ["wallet_revokePermissions", "eth_requestAccounts"]);
});

test("a wallet that can't forget shows its own picker", async () => {
  const w = wallet({ wallet_requestPermissions: () => [], eth_requestAccounts: () => ["0xc"] });
  assert.equal(await anotherAccount(w.provider), "0xc");
});

test("a wallet with neither still answers, and a no stays a no", async () => {
  assert.equal(await anotherAccount(wallet({ eth_requestAccounts: () => ["0xa"] }).provider), "0xa");
  await assert.rejects(anotherAccount(wallet({ wallet_requestPermissions: no, eth_requestAccounts: () => ["0xa"] }).provider));
});

test("a switch inside the wallet is heard, a disconnect isn't one, and it can stop listening", () => {
  const w = wallet({});
  const heard: string[] = [];
  const stop = onAccountSwitch(w.provider, (a) => heard.push(a));
  w.say([]);
  w.say(["0xd"]);
  stop();
  w.say(["0xe"]);
  assert.deepEqual(heard, ["0xd"]);
});
