# Security

Rivaly holds people's money in a smart contract, so we take reports about its safety seriously and we are grateful for them.

## Reporting a problem

Email **support@rivaly.fun** with the subject line "Security". Please don't open a public GitHub issue for a security problem: a public report can be used against users before it is fixed.

A good report says:
- what you found, and where (a contract function, a page, an API route);
- how to reproduce it, step by step;
- what an attacker could do with it.

We will reply within three working days, keep you updated while we fix it, and credit you when it is fixed if you would like that.

## What is in scope

- The `RivalyRooms` and `RivalyTransfers` contracts in [`contracts/`](contracts/), including the deployments listed in [`contracts/DEPLOYMENTS.md`](contracts/DEPLOYMENTS.md).
- The app at rivaly.fun and its API routes.
- The live-scores worker in [`worker/`](worker/).

## Please don't

- test against other people's accounts or money;
- run denial-of-service or spam tests;
- use social engineering against our team or users.

## Where things stand

Rivaly is live in beta on Elysium with real USDC.

| Review | When | Covered | Result |
|---|---|---|---|
| Internal review | December 2026 | `RivalyRooms`, `RivalyTransfers`, settlement, the relayer, database access and the match feed | No open critical or high-severity issues that we know of |
| Independent audit | Planned | The contracts | The report will be published here |

**The internal review** was done by our own team before launch. It used automated analysis, attack and invariant tests, and a full rehearsal on a copy of mainnet: stakes, results, payouts, refunds and withdrawals. It is not a replacement for an independent audit.

**Until then, limits are low:** $100 a stake, $2,000 a room and $20,000 held in total. The contract enforces them. A review lowers risk. It doesn't remove it.

**When the audit is finished** we will publish the full report, including anything we chose not to change and why, with the exact version of the code it covered.

The design, the rules the contracts enforce and the keys that control them are described in [`contracts/SPEC.md`](contracts/SPEC.md).
