import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { createPublicClient, defineChain } from "viem";
import { chainTransport } from "./transport.ts";

type Answer = { status?: number; result?: unknown; error?: { code: number; message: string } };

/** A stand-in endpoint: answers every call the same way and counts them. */
async function endpoint(answer: Answer | "hang") {
  const calls: string[] = [];
  const server: Server = createServer((req, res) => {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      const { id, method } = JSON.parse(body);
      calls.push(method);
      if (answer === "hang") return;
      res.writeHead(answer.status ?? 200, { "content-type": "application/json" });
      res.end(JSON.stringify(answer.error ? { jsonrpc: "2.0", id, error: answer.error } : { jsonrpc: "2.0", id, result: answer.result }));
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    calls,
    close: () => {
      server.closeAllConnections();
      server.close();
    },
  };
}

async function pair(provider: Answer | "hang", own: Answer) {
  const a = await endpoint(provider);
  const b = await endpoint(own);
  const chain = defineChain({ id: 99901, name: "Test", nativeCurrency: { name: "HYPE", symbol: "HYPE", decimals: 18 }, rpcUrls: { default: { http: [b.url] } } });
  const client = createPublicClient({ chain, transport: chainTransport({ chain, rpcUrl: a.url }) });
  return { a, b, chain, client, close: () => (a.close(), b.close()) };
}

const HASH = `0x${"ab".repeat(32)}` as const;

test("the provider answers: the network's endpoint isn't asked", async () => {
  const p = await pair({ result: "0x10" }, { result: "0x20" });
  assert.equal(await p.client.getBlockNumber({ cacheTime: 0 }), BigInt(16));
  assert.deepEqual(p.b.calls, []);
  p.close();
});

test("the provider is over its limit, broken or silent: the network's endpoint answers", async () => {
  for (const bad of [
    { status: 429, error: { code: 429, message: "Monthly capacity limit exceeded" } },
    { error: { code: 429, message: "Your app has exceeded its compute units per second capacity" } },
    { error: { code: -32005, message: "limit exceeded" } },
    { status: 403, error: { code: -32600, message: "not enabled for this app" } },
    { status: 503 },
    "hang",
  ] as const) {
    const p = await pair(bad, { result: "0x20" });
    assert.equal(await p.client.getBlockNumber({ cacheTime: 0 }), BigInt(32), JSON.stringify(bad));
    assert.equal(p.a.calls.length, 1, "the provider is asked once, not again and again");
    p.close();
  }
});

test("a transaction the provider refuses to take goes out through the network's endpoint", async () => {
  const p = await pair({ status: 429, error: { code: 429, message: "limit" } }, { result: HASH });
  assert.equal(await p.client.sendRawTransaction({ serializedTransaction: "0x02" }), HASH);
  assert.deepEqual(p.b.calls, ["eth_sendRawTransaction"]);
  p.close();
});

test("an answer from the contract is final: a revert isn't asked twice", async () => {
  const p = await pair({ error: { code: 3, message: "execution reverted" } }, { result: "0x" });
  await assert.rejects(p.client.call({ to: "0x0000000000000000000000000000000000000001", data: "0x" }));
  assert.deepEqual(p.b.calls, []);
  p.close();
});

test("no separate provider: one endpoint, no backup", async () => {
  const own = await endpoint({ result: "0x20" });
  const chain = defineChain({ id: 99901, name: "Test", nativeCurrency: { name: "HYPE", symbol: "HYPE", decimals: 18 }, rpcUrls: { default: { http: [own.url] } } });
  const client = createPublicClient({ chain, transport: chainTransport({ chain, rpcUrl: own.url }) });
  assert.equal(client.transport.type, "http");
  assert.equal(await client.getBlockNumber({ cacheTime: 0 }), BigInt(32));
  own.close();
});
