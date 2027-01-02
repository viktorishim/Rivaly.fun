// $RIVALY's facts in one place, so the /token page can't disagree with
// itself. Every one must stay true of what's on Montra: change it in the same
// hour the real thing changes.

export const TOKEN = {
  symbol: "$RIVALY",
  /** The page is public. False makes it a 404 on the public site. */
  published: true as boolean,
  /** The official contract address. Null until it exists: the page then says any address is fake. */
  address: "0x3afe5444a57aa0f660b2bb8d03945216c3ff6144" as string | null,
  /** When it launches. The clock counts to launchAt, and the words say the same moment in UTC. Move them together. */
  launchAt: "2026-12-18T14:00:00Z",
  launchDay: "Friday 18\u00a0December",
  launchTime: "2pm UTC",
  /** Where it launches. */
  venue: "Montra",
  network: "Elysium",
  supply: "1 billion",
  /** Trading fee set at launch, percent. It can be lowered later, never raised (Montra's rule). */
  feePct: 3,
  /** The part of every trade Montra keeps, percent of the trade (the same at every fee). */
  montraPct: 0.4,
  /** The part of the fees Rivaly keeps in the app that goes to burns, percent. Never the host's share, and never a stake. */
  burnPct: 70,
} as const;

/** The coin's own page where it trades. */
export const TOKEN_PAGE = `https://montramarkets.xyz/token/${TOKEN.address}`;

/** Whole $RIVALY someone needs, across the wallets they've shown are theirs, to count as a holder. */
export const HOLDER_MIN = 1_000_000;

export type Burn = {
  date: string;
  /** $RIVALY destroyed. */
  amount: number;
  /** The market purchases this burn used, oldest first. */
  buyTxs: string[];
  burnTx: string;
  /** True when the founder added personal money to this burn: always said on the page. */
  founderAdded?: boolean;
  /** How much of it was the founder's own money, in dollars. */
  founderUsd?: number;
};

const TX = "https://elysium.kinetiq.xyz/tx/";

/** Every burn, newest first, each with its transactions. Empty until one has happened. */
export const BURNS: Burn[] = [
  {
    date: "2026-12-23",
    amount: 37_077_931,
    buyTxs: [
      `${TX}0x6ecb561d90441761dabd2c0e626e42fb89fef79e624abbe10f9f43b9730efcce`,
      `${TX}0xa7e469b2a0c3b2ab0de379ed4f1b5969f2d126aac0ae031af53da5e08e452c78`,
      `${TX}0x95395bd80ace062ea0153563ab6ae35cec1e59254889975661369ec814593350`,
      `${TX}0x510bd1154b22f5965a554da8320bd3519141a569c94e86f7790d234e344a006e`,
    ],
    burnTx: `${TX}0xe28669b40d400853b6f5d3b86dd50531b2c8aaddb06ffdb38cb633134f6b7c8b`,
    founderAdded: true,
    founderUsd: 20,
  },
];
