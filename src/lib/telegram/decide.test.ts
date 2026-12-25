import { test } from "node:test";
import assert from "node:assert/strict";
import { decide, type Incoming } from "./decide.ts";
import { replies, statusReply, tokenReply } from "./replies.ts";

const flags = { officialCa: "" };
const group = (text: string, over: Partial<Incoming> = {}): Incoming => ({
  text,
  isPrivate: false,
  isAdminChat: false,
  botUsername: "rivalyassistantbot",
  repliedToBot: false,
  watchNames: ["founderhandle"],
  flags,
  ...over,
});
const dm = (text: string) => group(text, { isPrivate: true });

test("ordinary chat is left alone", () => {
  for (const t of ["gm", "what a goal by Saka", "lol", "the fees on my bank are mad", "token of appreciation to the ref", "press the button"]) {
    assert.deepEqual(decide(group(t)), {}, t);
  }
});

test("commands answer, and commands for other bots are ignored", () => {
  assert.equal(decide(group("/fees")).reply, replies.fees);
  assert.equal(decide(group("/fees@RivalyAssistantBot")).reply, replies.fees);
  assert.deepEqual(decide(group("/warn@MissRose_bot")), {});
  assert.equal(decide(group("/ca")).reply, tokenReply(flags));
  assert.deepEqual(decide(group("/notacommand")), {});
  assert.equal(decide(dm("/notacommand")).reply, replies.help);
  assert.equal(decide(dm("/start")).reply, replies.start);
});

test("admin chat: commands only", () => {
  const admin = (t: string) => group(t, { isAdminChat: true });
  assert.deepEqual(decide(admin("/whoami")), { special: "whoami" });
  assert.deepEqual(decide(admin("/setup")), { special: "setup" });
  assert.equal(decide(admin("/help")).reply, replies.adminHelp);
  assert.deepEqual(decide(admin("wen token?")), {});
});

test("unofficial contract addresses are guarded, the official one is not", () => {
  const ca = "0x1234567890123456789012345678901234567890";
  assert.deepEqual(decide(group(`buy ${ca}`)), { guard: true });
  assert.notDeepEqual(decide(group(`is ${ca} real?`, { flags: { officialCa: ca } })), { guard: true });
  assert.equal(decide(dm(`is ${ca} real?`)).guard, undefined);
});

test("bugs and ideas go to the team", () => {
  assert.deepEqual(decide(group("[Bug] faucet does nothing")), { reply: replies.bugThanks, forward: "bug" });
  assert.deepEqual(decide(group("[idea] dark mode")), { reply: replies.ideaThanks, forward: "idea" });
});

test("airdrop: asking gets a friendly answer, offering gets a notice and a forward", () => {
  assert.equal(decide(group("is there an airdrop?")).reply, replies.airdropAsk);
  assert.equal(decide(group("is there an airdrop?")).forward, undefined);
  assert.equal(decide(group("airdrop is great")).reply, undefined);
  const offer = decide(group("Claim your RIVALY airdrop https://rivaly-claim.xyz"));
  assert.equal(offer.reply, replies.scamOffer);
  assert.equal(offer.forward, "scam");
  assert.equal(decide(group("verify your wallet to get rewards")).forward, "scam");
});

test("safety topics always answer", () => {
  assert.equal(decide(group("someone asked for my seed phrase")).reply, replies.seed);
  assert.equal(decide(group("admin dm me pls")).reply, replies.dmWarning);
  const lost = decide(group("I lost my money in a room"));
  assert.equal(lost.reply, replies.lostFunds);
  assert.equal(lost.forward, "lostFunds");
});

test("FAQ questions get the written answer", () => {
  assert.equal(decide(group("wen token")).reply, tokenReply(flags));
  assert.equal(decide(group("when mainnet?")).reply, statusReply(flags));
  assert.equal(decide(group("is it real money?")).reply, statusReply(flags));
  assert.equal(decide(group("how do fees work?")).reply, replies.fees);
  assert.equal(decide(group("how do I play")).reply, replies.howto);
  assert.equal(decide(group("what is rivaly?")).reply, replies.about);
  assert.equal(decide(group("who decides the result?")).reply, replies.results);
  assert.equal(decide(group("does it have nfl?")).reply, replies.sports);
  assert.equal(decide(group("wen moon")).reply, replies.price);
});

test("partnerships are forwarded as opportunities", () => {
  const d = decide(group("Hi team, we'd love a partnership with Rivaly"));
  assert.equal(d.reply, replies.opportunity);
  assert.equal(d.forward, "opportunity");
});

test("complaints are forwarded without an argument", () => {
  assert.deepEqual(decide(group("this is a scam")), { forward: "complaint", autoTopic: undefined, reply: undefined });
});

test("mentions of the team are forwarded quietly", () => {
  assert.deepEqual(decide(group("hey @founderhandle loving this")), { forward: "mention" });
  assert.deepEqual(decide(group("saw @Rivaly_fun post today")), { forward: "mention" });
});

test("tagging the bot with something unknown hands it to a human", () => {
  assert.deepEqual(decide(group("@RivalyAssistantBot who designed the logo")), { reply: replies.fallback, forward: "question" });
  assert.deepEqual(decide(dm("who designed the logo")), { reply: replies.fallback, forward: "question" });
  assert.deepEqual(decide(group("who designed the logo", { repliedToBot: true })), { reply: replies.fallback, forward: "question" });
  assert.equal(decide(group("@RivalyAssistantBot")).reply, replies.help);
  assert.deepEqual(decide(group("@RivalyAssistantBot thanks")), {});
  assert.equal(decide(dm("hello")).reply, replies.start);
});

test("tagging the bot about a known topic answers even without a question mark", () => {
  assert.equal(decide(group("@RivalyAssistantBot fees")).reply, replies.fees);
});

test("token and status replies say what is live", () => {
  const live = { officialCa: "0xabcabcabcabcabcabcabcabcabcabcabcabcabca" };
  assert.match(tokenReply(live), /0xabcabc/);
  assert.match(statusReply(live), /live with real money/);
  assert.doesNotMatch(statusReply(live), /launches on/);
  assert.match(statusReply(flags), /live with real money/);
});

test("no message still talks about the test version", () => {
  const all = [...Object.values(replies), statusReply(flags), tokenReply(flags), statusReply({ officialCa: "0x1" }), tokenReply({ officialCa: "0x1" })];
  for (const text of all) assert.doesNotMatch(text, /testnet|test money|in beta|launches on/i);
});

test("names in a welcome read naturally", async () => {
  const { joinNames } = await import("./replies.ts");
  assert.equal(joinNames(["Ada"]), "Ada");
  assert.equal(joinNames(["Ada", "Tom"]), "Ada and Tom");
  assert.equal(joinNames(["Ada", "Tom", "Musa"]), "Ada, Tom and Musa");
  assert.equal(joinNames(["Ada", "Tom", "Musa", "Kemi"]), "Ada, Tom, Musa and 1 other");
  assert.equal(joinNames(["Ada", "Tom", "Musa", "Kemi", "Lu"]), "Ada, Tom, Musa and 2 others");
});
