// Every message the Rivaly Telegram assistant can send. No AI: the bot only
// ever says what is written here, so keep each line true of the product and
// change it the same day something changes.
//
// Two switches come from env vars (set on Vercel, then redeploy):
//   TELEGRAM_OFFICIAL_CA   the token's contract address, once it is live
//   TELEGRAM_MAINNET_LIVE  "1" once real money is live

export type ReplyFlags = { officialCa: string; mainnetLive: boolean };

export const TOKEN_DATE = "18 December";

const LINKS = `Website: rivaly.fun
How it works: rivaly.fun/docs
X: x.com/Rivaly_fun
Support: support@rivaly.fun`;

const MENU = `/about  What Rivaly is
/howto  How to play
/fees  How fees work
/status  Where Rivaly is right now
/token  Official token info
/links  Official links
/bug  Report a bug
/support  Get help
/safety  Staying safe`;

export const replies = {
  start: `I'm Ref, Rivaly's assistant. Rivaly is social prediction for sport: make a call on a match, others back you or take you on, and the winners get paid.

Ask me anything, or pick one:
${MENU}`,

  help: `I'm Ref, Rivaly's assistant. Tag me or reply to one of my messages here in the group.

${MENU}`,

  about: `Rivaly is social prediction for sport. Someone makes a call on a match, other people back it or take it on, and everyone watches together in a live room. When the result is in, the winning side splits the pot.

You play people, not a bookmaker: Rivaly never takes a side.

More: rivaly.fun/docs`,

  howto: `How to play:
1. Sign in at rivaly.fun with email or Google. A wallet is made for you, with no seed phrase.
2. Pick a match and create a prediction, or join someone else's room.
3. Choose your side and your stake.
4. Watch together in the live room.
5. When the official result is in, winners are paid automatically.

Full guide: rivaly.fun/docs`,

  fees: `Rivaly only takes a cut when you win: 5% of your profit, never your stake. 3% goes to Rivaly and 2% to the person who hosted the room.

Lose or get refunded and you pay nothing. The fee is always shown before you join a room.`,

  results: `Results come from official match data feeds, not anyone's opinion, and payouts follow from them automatically. Every stake and payout has a public on-chain receipt.

If nobody takes the other side, or a match is cancelled with no result, stakes are refunded.`,

  wallet: `When you sign in with email or Google, a wallet is made for you automatically: no seed phrase and no crypto setup. Stakes are always in USDC, a stable dollar.`,

  sports: `Football first: Premier League, Champions League, La Liga, Serie A, Bundesliga, Ligue 1, MLS and friendlies. The NFL is live too.`,

  links: `Official links:
${LINKS}

Anything else claiming to be Rivaly isn't us.`,

  support: `For help, email support@rivaly.fun or ask here. Found a bug? Post it in testnet-feedback starting with [Bug].`,

  bug: `Found a bug? Post it in the testnet-feedback topic starting with [Bug], and say what you did and what happened. Got an idea? Start it with [Idea]. The team reads every one.`,

  safety: `Rivaly is for adults (18+) only. Only play with what you can afford to lose. If you want a break, email support@rivaly.fun and the team will pause your account.

Rivaly will never DM you first or ask for your seed phrase.`,

  price: `I can't talk about price or whether to buy. Rivaly is about calling matches, and official news comes only from @Rivaly_fun.`,

  airdropAsk: `There's no Rivaly airdrop right now. Anything official is announced only by @Rivaly_fun and in this group's announcements, never in a DM or a link someone sends you.`,

  scamOffer: `Quick heads-up: Rivaly isn't running any airdrop or wallet check. Only use rivaly.fun, and never share your seed phrase with anyone.`,

  dmWarning: `Rivaly will never DM you first. If someone messages you saying they're from Rivaly, it isn't us. Keep your questions here in the group.`,

  seed: `Never share your seed phrase or private key with anyone. Rivaly will never ask for it, and your Rivaly wallet doesn't need one.`,

  lostFunds: `Sorry you're dealing with this. The team has been told and will look into it. You can also email support@rivaly.fun with your username and what happened.

Please don't accept help from anyone who DMs you: they are not Rivaly.`,

  opportunity: `Thanks for reaching out. I've passed this to the team, and they'll get in touch if it's a fit.`,

  bugThanks: `Thanks, sent to the team.`,
  ideaThanks: `Thanks, the team will read it.`,

  fallback: `Good question. I've passed it to the team and someone will reply here soon.`,

  guardNotice: `I removed a message with a contract address that isn't Rivaly's. Use /token for details.`,

  linkNotice: `I removed a message with a link. Only Rivaly's own links are allowed here right now, so please don't open links people send you.`,

  adminHelp: `Ref's admin commands:
/whoami  Show this chat's id
/setup  Refresh the bot's command menus

Reply to any message I forward here and I'll post your reply in the group, under the original message.`,
} as const;

export function statusReply(f: ReplyFlags): string {
  const money = f.mainnetLive
    ? "Rivaly is live with real money: USDC on Elysium. Anyone can sign up and stake. Only stake what you can afford to lose."
    : "Rivaly is in beta and uses test money for now. Real money comes once it has been tested and checked, and we'll announce the date here first.";
  const token = f.officialCa
    ? "The Rivaly token is live: use /token for the official address."
    : `The Rivaly token launches on ${TOKEN_DATE}.`;
  return `${money} ${token}

${f.mainnetLive ? "Rivaly runs on Elysium" : "Rivaly is moving to Elysium"}, part of the Hyperliquid ecosystem. Official news comes only from @Rivaly_fun and this group's announcements.`;
}

export function tokenReply(f: ReplyFlags): string {
  if (f.officialCa) {
    return `The only official Rivaly token contract:
${f.officialCa}

Any other address is not ours.`;
  }
  return `The Rivaly token launches on ${TOKEN_DATE}. Until then there is no official token: any RIVALY token you see is not ours, even if it uses our logo.

Never trust an address sent in a DM or a reply.`;
}

/** Shown in Telegram's "/" menu. Members see these in the group and in DMs. */
export const MEMBER_COMMANDS = [
  { command: "help", description: "What I can do" },
  { command: "about", description: "What Rivaly is" },
  { command: "howto", description: "How to play" },
  { command: "fees", description: "How fees work" },
  { command: "status", description: "Where Rivaly is right now" },
  { command: "token", description: "Official token info" },
  { command: "links", description: "Official links" },
  { command: "bug", description: "Report a bug" },
  { command: "support", description: "Get help" },
  { command: "safety", description: "Staying safe" },
];

export const ADMIN_COMMANDS = [
  { command: "whoami", description: "Show this chat's id" },
  { command: "setup", description: "Refresh the command menus" },
  { command: "help", description: "Admin help" },
];

/** "Ada", "Ada and Tom", "Ada, Tom and Musa", "Ada, Tom, Musa and 3 others" */
export function joinNames(names: string[]): string {
  const shown = names.slice(0, 3);
  const rest = names.length - shown.length;
  if (rest > 0) return `${shown.join(", ")} and ${rest} ${rest === 1 ? "other" : "others"}`;
  if (shown.length <= 1) return shown[0] ?? "";
  return `${shown.slice(0, -1).join(", ")} and ${shown[shown.length - 1]}`;
}

/** Ref's greeting when people join the group. Rose only runs the captcha. */
export function welcomeText(names: string[]): string {
  return `Welcome to Rivaly, ${joinNames(names)}.

Make a call on a match, others back you or take you on, and the winners get paid.

Our team will never message you first, and we will never ask for your seed phrase.`;
}

export const WELCOME_BUTTONS = {
  inline_keyboard: [
    [
      { text: "Open Rivaly", url: "https://www.rivaly.fun" },
      { text: "How it works", url: "https://www.rivaly.fun/docs" },
    ],
    [{ text: "Follow on X", url: "https://x.com/Rivaly_fun" }],
  ],
};
