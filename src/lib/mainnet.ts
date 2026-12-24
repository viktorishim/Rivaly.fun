// The moment Rivaly moves to real money, in one place, so /mainnet and its
// calendar file can't disagree. Change it in the same hour the real thing changes.

export const MAINNET = {
  /** The clock counts to this. The words below say the same moment: move them together. */
  at: "2026-12-24T14:00:00Z",
  day: "Thursday 24\u00a0December",
  dayShort: "Thursday",
  date: "24\u00a0December",
  time: "2pm UTC",
  network: "Elysium",
  /** True once real money is switched on. The page then shows the floodlights on, and open pages switch over by themselves. */
  live: false as boolean,
} as const;
