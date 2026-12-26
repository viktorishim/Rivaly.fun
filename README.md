<div align="center">

<img src="docs/assets/cover.jpg" alt="Rivaly: predict sport with your friends, not against a bookie" width="100%" />

# Rivaly

**Social prediction for sport.**
Make a call on a match, someone takes the other side, you watch it together, and the winners split the pool, paid on-chain. People play people, never the house.

[**Live app**](https://www.rivaly.fun) · [How it works](https://www.rivaly.fun/docs) · [Contract on the Elysium explorer](https://elysium.kinetiq.xyz/address/0x926A1a138Ac84c3925b6f345aD7B1Cdd09a82a22) · [X / @Rivaly_fun](https://x.com/Rivaly_fun)

![Elysium mainnet](https://img.shields.io/badge/Elysium-mainnet-3D6BFF)
![Solidity](https://img.shields.io/badge/contract-Solidity%20%2B%20Foundry-363636?logo=solidity)
![Next.js](https://img.shields.io/badge/Next.js-16-000000?logo=next.js)
![Supabase](https://img.shields.io/badge/Supabase-Postgres%20%2B%20Realtime-3ECF8E?logo=supabase&logoColor=white)
![Status](https://img.shields.io/badge/status-beta-3D6BFF)
![Licence](https://img.shields.io/badge/licence-AGPL--3.0%20%7C%20contracts%20MIT-blue)

</div>

---

## The problem

Predicting sport has always been social. Every weekend, group chats call the match, argue about it, and say "bet you". 38% of US sports bettors already bet with friends ([Conjointly, 2025](https://conjointly.com/blog/sports-betting-us-2025/)).

But the products built for it make you do it alone:
- **Sportsbooks** make money when you lose.
- **Prediction markets** hand you an order book.
- **The group-chat bet** never gets paid ("I'll send it Friday").

## What Rivaly does

| | |
|---|---|
| **1 · Make a call** | Pick a match and a prediction: "Arsenal to win", "Over 2.5 goals". It takes four taps and becomes a room with a pool. |
| **2 · Someone takes the other side** | Share the link in the group chat. Anyone can back YES or NO, with $1 minimum stakes in USDC. |
| **3 · Watch it together** | The room has live scores, a match timeline, line-ups, stats and a chat for everyone with a stake. All of it is fed by official match data. |
| **4 · Winners split the pool** | When the result is certain, the room settles itself. Winners share the pool pro rata, paid by the contract. A void or one-sided room refunds everyone. |

<div align="center">
<img src="docs/assets/room.jpg" width="49%" alt="A live room: the call, the pool and both sides" />
<img src="docs/assets/watch.jpg" width="49%" alt="Watching together: live timeline and the room chat" />
</div>

**Rivaly is the referee, never a player.** It never takes a side. When fees are on, they're 5% of the winners' *profit*, never of a stake: 3% to Rivaly and 2% to the room's host, so the people who bring their crowd earn when that crowd plays. Losers never pay a fee.

<div align="center">
<img src="docs/assets/payout.jpg" width="80%" alt="The fewer people agree with you, the more you win" />
</div>

## Where it is today

Rivaly is **live on Elysium in beta**, with real USDC. Anyone can sign up and stake.

Rooms cover football (Premier League, Champions League, La Liga, Bundesliga, Serie A, Ligue 1 and MLS) and the NFL. Every room settles automatically from official match data.

## Architecture

```mermaid
flowchart LR
    U["Phone / web app<br/>email or Google sign-in<br/>Dynamic embedded wallet"] --> N["Next.js on Vercel<br/>TypeScript · server actions<br/>checks every signed stake"]
    N <--> S[("Supabase<br/>Postgres + row-level security<br/>Realtime to every room")]
    W["Worker on Render<br/>one live stream per provider"] --> S
    F["Official match data<br/>TxLINE · Big Balls Data"] --> W
    N --> P["RivalyRooms contract<br/>Solidity on Elysium<br/>one account per room"]
    U -. signs stake .-> N
```

| Layer | Stack |
|---|---|
| App & backend | Next.js 16 (App Router, React 19, TypeScript), Tailwind v4, on Vercel |
| Data & live updates | Supabase: Postgres with row-level security on every table, Realtime, Storage |
| Identity & wallets | Dynamic: email / Google sign-in with an embedded wallet. No seed phrase, no gas token needed |
| Money | USDC on Elysium, held by the `RivalyRooms` contract (Solidity, Foundry). Rivaly pays all network fees |
| Live sport | An always-on TypeScript worker on Render streaming TxLINE and Big Balls Data |

### How a stake works

```mermaid
sequenceDiagram
    participant U as User (embedded wallet)
    participant A as Rivaly server
    participant C as RivalyRooms contract
    U->>A: Back YES, $10
    A->>A: Validate room, balance, minimum stake
    A->>U: The stake's exact terms to sign (EIP-712)
    U->>A: Signature (no gas)
    A->>A: Check the signature matches the terms
    A->>C: Relayer submits it and pays the gas
    C-->>A: USDC is in the room's account
    A->>A: Only now record the stake, with its transaction as the receipt
```

A stake is a signed message naming the room, the side, the amount and the room's rules (host, fees, kick-off, expiry). The contract checks the signature itself, so nobody, including Rivaly's server, can change what the user signed, use it twice or use it after it expires.

### How a room settles

- The worker writes every match event as it happens.
- [`resolve.ts`](src/lib/settlement/resolve.ts) decides each market from the official result.
- Two safeguards protect against paying out on a wrong result:
  - a market decided **before** full time is held for a **10-minute safety window** (VAR);
  - if **two data records disagree**, nothing pays until it's resolved.
- Rivaly's server posts the result on chain. It becomes payable **30 minutes** later; inside that window it can be corrected once.
- The payout plan is computed in [`planSettlement`](src/lib/settlement), and the contract uses the same arithmetic. A parity test checks the two agree.

## The contract

[`RivalyRooms`](contracts/src/RivalyRooms.sol) is live on Elysium mainnet at [`0x926A1a138Ac84c3925b6f345aD7B1Cdd09a82a22`](https://elysium.kinetiq.xyz/address/0x926A1a138Ac84c3925b6f345aD7B1Cdd09a82a22). Every deployment is listed in [contracts/DEPLOYMENTS.md](contracts/DEPLOYMENTS.md), and the full design is in [contracts/SPEC.md](contracts/SPEC.md).

**What it enforces, whatever the server does:**
- A room's USDC can only go to **the people who staked in that room** (winnings or refunds), the host's fee to that host, and Rivaly's fee to its treasury. There is no function that sends a room's money anywhere else.
- Fees come only from winners' profit, and the contract caps them at **6% in total**.
- Stakes close at kick-off. A stake can only be refunded **before kick-off**.
- If a room still has no result after its expiry (the app sets 14 days after kick-off; the contract allows 1–21), **anyone** can void it and everyone gets their full stake back.
- Any staker can claim what they're owed straight from the contract, even if Rivaly's server is down.
- No upgrades. A new version means a new contract, and old rooms finish on the old one.
- **Low limits at launch:** $1 to $100 a stake, $2,000 a room and $20,000 held in total.

**Who holds which key:**

| Key | Can | Can't |
|---|---|---|
| Relayer (Rivaly server) | Submit stakes users signed; refund a stake before kick-off | Stake without a signature, change what was signed, decide a result |
| Resolver (Rivaly server) | Post results from official match data | Make a result payable before its 30-minute window ends |
| Guardian | The emergency brake: pause stakes or results, hold a posted result for up to 24 hours, close a room's stakes early | Move money, post or change a result, unpause |
| Owner (a Safe: any 2 of 3 signers) | Settings within fixed limits, pause and unpause, replace a key, correct a result once inside its window | Move a room's money, change a live room's rules, upgrade the contract |

**Known limits:** the contract doesn't decide results itself. Rivaly's server posts them from official match data, and the 30-minute window is the safeguard: a posted result can be held for up to 24 hours and corrected once. An independent security audit of the contracts is planned.

## Quality

- **290+ app tests:** settlement, fees, markets, the stake and send flows, the match feed and minute handling, plus end-to-end runs against a local chain.
- **100+ contract tests (Foundry):** unit tests, attacks and refusals, invariants, and the payout parity check against the app.
- **Row-level security on every table.** Stakes and entries can only be written by the server, after the contract holds the stake.

## Repository

```
src/app/          pages and server actions: rooms, arena, wallet, profile, admin
src/components/   UI (src/components/ui/ is the design-system kit)
src/lib/          settlement, markets, fees, the Elysium chain layer, data providers
supabase/         migrations: schema, RLS policies, triggers, SQL functions
worker/           the live-scores worker (TxLINE + Big Balls Data)
contracts/        RivalyRooms, RivalyTransfers and RivalyTips (Solidity), tests and deploy scripts
docs/             README assets
```

The Solana version of Rivaly (the earlier beta) is kept at the git tag [`solana-archive`](https://github.com/viktorishim/Rivaly.fun/tree/solana-archive).

## Roadmap

- **Mainnet:** live with real USDC. The limits on stakes and rooms start low.
- **Security:** an independent audit of the contracts, with the report published here.
- **Results:** move from server-posted to a decentralised oracle.
- **Local payments:** cards and mobile money in, USDC underneath, invisible to fans.
- **As liquidity grows:** in-play windows and peer-to-peer cash-out (sell your side to another fan, never to the house).

## Security

The contracts and the systems around them were reviewed internally before launch, with automated analysis, attack tests and a rehearsal on a copy of mainnet. An independent security audit of the contracts is planned, and its report will be published. What was covered, and where things stand, is in [SECURITY.md](SECURITY.md).

Secrets (the database service key, the relayer, resolver and welcome-wallet keys, API tokens) live only in the hosting providers' environment settings and are never committed. To report a vulnerability, see [SECURITY.md](SECURITY.md): email **support@rivaly.fun** rather than opening a public issue.

## Licence

- **The contracts** ([`contracts/`](contracts/)) are **MIT**, so anyone can read, verify, reuse and build on the code that holds the money.
- **The app** (everything else) is **AGPL-3.0** ([LICENSE](LICENSE)): open source, and anyone who runs a modified copy as a service must publish their changes too.


