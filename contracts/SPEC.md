# Rivaly contracts: specification

Status: **live on the Elysium testnet** (see [DEPLOYMENTS.md](DEPLOYMENTS.md)). This document is the intended behaviour: where the code and this document ever disagree, the code is wrong.

Chain: Elysium (testnet 99801, later mainnet 99901). Token: USDC, 6 decimals. Solidity 0.8.30, EVM `cancun`, OpenZeppelin v5, built and tested with Foundry.

---

## 0. In plain words

- **One contract holds every room's money: `RivalyRooms`.** It keeps a separate account for each room, down to the cent.
- **Users only ever sign.** Each stake is a signed message that names the room, the side, the amount and the room's rules (host, fees, kick-off, expiry). Rivaly's server sends it to the chain and pays the gas. Nobody can change what the user signed, use it twice or use it after it expires.
- **The result comes from Rivaly's server, as today.** The server reads the match result from the data feed, decides yes, no or void, and writes it on chain with its **resolver** key. The contract doesn't decide who won. It enforces what happens to the money once the result is written.
- **30 minutes to catch a mistake.** A result becomes payable 30 minutes after it's posted. Inside that window Rivaly's owner multisig can correct it, once. Even if someone stole the resolver key, they couldn't pay out a fake result before we notice.
- **Money can only go to the right people:**
  - winnings and refunds go only to the room's own stakers;
  - the host's 2% goes only to that host;
  - Rivaly's 3% goes only to Rivaly's treasury.
  There is no function that lets anyone, including Rivaly, take a room's money anywhere else.
- **Nothing can get stuck.** If a room still has no result 1–21 days after kick-off (the room sets the exact time), **anyone** can void it and everyone gets their full stake back. Any staker can claim their own money straight from the contract, even if Rivaly's server is down.
- **It can't be changed.** No upgrades, no hidden admin switch. A new version means a new contract, and old rooms finish on the old one.

---

## 1. Who can do what

| Role | Who holds it | Can | Can never |
|---|---|---|---|
| **Owner** | Testnet: the deployer key. Mainnet: a Safe multisig (2 of 3 or more). | Change the relayer, resolver and treasury; set the caps within hard limits; pause **new** stakes; correct a result inside its 30-minute window; send stray USDC (sent to the contract by mistake) to the treasury; hand ownership over in two steps. | Move a room's money, stop payouts, refunds or voids, change a live room's rules, change the 30-minute window, or upgrade the contract. |
| **Relayer** | Server hot key (Vercel env) | Submit users' signed stakes (this opens a room on its first stake); refund a stake **before kick-off** (a stake that landed but the app couldn't record). | Stake without the user's signature, change a signed amount, room, side or rule, decide a result, or refund after kick-off. |
| **Resolver** | A separate server key (Vercel env) | Post a room's result (yes / no / void). | Stake, refund, correct a result, or make a result payable before its window ends. |
| **Guardian** | A separate key that can only stop things (§6.12) | Pause new stakes, pause results, hold one posted result for up to 24 hours, close a room's stakes early. | Move money, post or change a result, or unpause anything. Only the owner can unpause. |
| **Anyone** | Any address | Void a room past its expiry, settle a room once its window has passed, pay any staker what they're owed (always to that staker), pay a host's balance (always to that host), send collected fees (always to the treasury). | Send money anywhere other than where it belongs. |

The relayer, resolver and owner must be three different addresses, and none can be zero. The contract checks this every time a key changes. The treasury can't be zero or this contract.

**If a key is stolen, the worst case:**
- **Relayer:** it can only submit stakes users really signed, and refund stakes before kick-off to their owners. No money can be taken. The owner swaps the key.
- **Resolver:** it can post wrong results. The app spots any result that differs from its own database and alerts at once. The owner corrects each one inside 30 minutes and swaps the key. It can also void rooms, but a void only gives everyone their money back.
- **Owner:** it can change a result inside its 30-minute window, and redirect Rivaly's own fees. The money still only goes to that room's stakers. This is why the mainnet owner is a multisig with signers on separate devices.

---

## 2. Fixed numbers (constants, never changeable)

| Name | Value | Why |
|---|---|---|
| `UNITS_PER_CENT` | 10,000 | 1 cent = 10,000 USDC base units. Every amount is whole cents, as in the app. |
| `MIN_STAKE_FLOOR_CENTS` | 100 ($1) | The lowest minimum stake the owner can set. |
| `MAX_STAKE_CEILING_CENTS` | 100,000,000 ($1m) | The highest maximum stake the owner can set. |
| `MAX_POOL_CEILING_CENTS` | 10,000,000,000 ($100m) | The highest room-pool cap the owner can set. |
| `MAX_TOTAL_FEE_BPS` | 600 (6%) | Rivaly's and the host's fee together, as a share of the winners' **profit**. The app charges 500 (3% + 2%). |
| `MAX_LOCK_AHEAD` | 180 days | How far ahead stakes can close, counted from when the room opens. |
| `MIN_EXPIRY_AFTER_LOCK` | 1 day | A room can't expire before the match has had time to finish. |
| `MAX_EXPIRY_AFTER_LOCK` | 21 days | The longest a stake can wait for a result. The app uses 14. |
| `CORRECTION_WINDOW` | 30 minutes | Long enough to catch and fix a wrong result before anyone is paid. |

The token (USDC, or Test USDC on testnet) and Permit2 addresses are set once in the constructor and can never change. The constructor checks that the token has 6 decimals and that Permit2 has code.

## 3. Changeable settings (owner only, inside the fixed limits)

| Setting | Limit | Testnet start |
|---|---|---|
| `minStakeCents` | ≥ 100 and ≤ `maxStakeCents` | 100 ($1) |
| `maxStakeCents` | ≤ 100,000,000 | 100,000,000 ($1m) |
| `maxPoolCents` (per room) | ≥ `maxStakeCents` and ≤ 10,000,000,000 | 10,000,000,000 ($100m) |
| `maxTotalHeldCents` (everything the contract owes) | ≥ `maxPoolCents` | 2⁶⁴−1 (no cap) |
| `stakesPaused` | true / false | false |

Caps only apply to **new** stakes. Lowering a cap never touches money already in a room.

**Why testnet starts with no extra limits (read from the code and live database, 2026-12-07):**
- **What the app enforces today:**
  - every stake is at least **$1** (`MIN_STAKE_FLOOR_CENTS`, a database trigger);
  - each room can have its own min and max, but **84 of 85 rooms chose "No limit"**;
  - the platform-wide stake cap (`platform_settings.max_stake_cents`, set in Admin) is **off**;
  - there is **no limit on room size**.
- **What the Solana program enforced:** $1 to $1m per stake (the $1m is a sanity cap, not a product limit), and nothing else.
- **What has actually happened so far:**
  - the largest room had 14 people, and the average is 2.5;
  - the largest stake and largest pool were both $2,000;
  - the median stake is $10.

So on testnet the contract matches the app: $1 minimum, the same $1m sanity cap, no limit on pool or room size. The server keeps enforcing each room's own min/max and the Admin cap, as it does today; the contract is the backstop. The pool and total caps exist so mainnet can start tight.

---

## 4. What's stored

**Room** (key: `roomId`, a `bytes32` made from the app's room UUID: the UUID's 16 bytes, then 16 zero bytes):

| Field | Meaning |
|---|---|
| `host`, `rivalyBps`, `hostBps`, `lockAt`, `expiresAt` | The room's rules, fixed by its first stake. Nobody can change them later. |
| `yesCents`, `noCents` | The total on each side. |
| `positionCount` | How many stakes are in the room now (refunded ones aren't counted). |
| `stakers[]` | Stakers in the order their stakes landed. Settlement reads this list. |
| `outcome` | `None`, `Yes`, `No` or `Void`. |
| `resolvedAt` | When the result was posted. Payable from `resolvedAt + 30 min`. |
| `corrected` | Whether the owner has already used the room's one correction. |
| `settled` | Whether the split has been fixed for good. Fees are booked at the same moment. |
| `distributableCents`, `rivalyFeeCents`, `hostFeeCents`, `dustStaker`, `dustCents` | The fixed split, written at settlement. |

**Position** (key: `roomId` + staker address; **one per person per room**, as the app's database already requires):

| Field | Meaning |
|---|---|
| `side` | Yes or no. |
| `amountCents` | The stake. |
| `seq` | Its place in `stakers[]`, so a tie goes to whoever staked first. |
| `status` | `Active`, `Refunded` (taken back before kick-off) or `Paid`. |

**Balances:**
- `hostBalanceCents[host]`: host fees from settled rooms that the host hasn't claimed yet.
- `treasuryAccruedCents`: Rivaly's fees not yet sent.
- `liabilitiesCents`: everything the contract owes anyone. Stakes add to it; payouts, refunds and fee transfers take from it.

---

## 5. A room's life

```
            first stake                  lockAt                  resolver posts result
 (none) ───────────────► OPEN ─────────► LOCKED ───────────────► RESOLVED ── 30 min ──► PAYABLE ──► settled
                          │  stakes,        │  no stakes,           │  owner may correct            claims
                          │  refunds        │  no refunds           │  once, inside the window
                          │                 │
                          │ resolver: void  │ unresolved at expiresAt: anyone can void
                          └─────────────────┴──────────────────────────────────────────────► VOIDED ──► payable now
```

- Stakes and refunds happen only while the room is **open**: before `lockAt`, with no result yet.
- A result of **yes or no** can only be posted from `lockAt` until `expiresAt`.
- A **void** can be posted by the resolver at any time before `expiresAt`, for example for a postponed match. Like any result, it waits out the 30-minute window, because the owner might need to correct a wrong void.
- At `expiresAt` with no result, **anyone** can void the room. This void is final straight away, with no window, because it only gives everyone their money back.
- "Locked" isn't stored. It simply means the time is past `lockAt`.

---

## 6. Functions

Every function that moves USDC is protected against re-entry. Each one finishes all its checks and updates its records before it calls the token.

### 6.1 `stake(Stake s, PermitTransferFrom permit, bytes signature, UsdcPermit usdcPermit)`
**Who:** relayer only. **When:** not paused.

`s` is what the user signed: `roomId`, `side`, `amountCents`, `host`, `rivalyBps`, `hostBps`, `lockAt`, `expiresAt`, plus `staker`, the signer.

1. **If the room doesn't exist yet**, this stake opens it with the signed rules. It checks:
   - `rivalyBps + hostBps ≤ 600`;
   - `host` isn't zero or this contract (the server always sets it to the room creator's own wallet);
   - `now < lockAt ≤ now + 180 days`;
   - `lockAt + 1 day ≤ expiresAt ≤ lockAt + 21 days`.

   It emits `RoomOpened`.
2. **If the room already exists**, the signed rules must match the stored rules exactly. Otherwise it reverts with `TermsMismatch`.
3. It checks that:
   - the room is open (`now < lockAt` and no result);
   - `side` is yes or no;
   - this person has no active position in the room yet. Someone whose stake was refunded before kick-off (6.2) can stake again, as on Solana; settlement then counts only their new stake;
   - `minStakeCents ≤ amountCents ≤ maxStakeCents`;
   - the room's pool stays ≤ `maxPoolCents`;
   - `liabilitiesCents` stays ≤ `maxTotalHeldCents`.
4. **First stake ever** (`usdcPermit` given): it calls `USDC.permit(staker → Permit2)` inside try/catch. The contract fills in the owner (the staker) and the spender (Permit2) itself, so the relayer can't aim this permit at anything else. If someone else already submitted that permit, the call fails harmlessly. Step 5 then still works, because Permit2 already has the allowance.
5. It pulls the money through Permit2's `permitWitnessTransferFrom`, with the `Stake` struct as the witness and this contract as the receiver:
   - the permit must be for the USDC token;
   - the amount must equal `amountCents × 10,000` exactly;
   - Permit2 checks the signature, the deadline and the one-time nonce.
6. It checks that the contract's USDC balance rose by exactly that amount. Otherwise it reverts with `TransferShort`. This guards against the token ever changing how it behaves.
7. It records the position (`seq` = its place in the list), adds to the side total and to `liabilitiesCents`, and emits `Staked`.

### 6.2 `refundStake(roomId, staker)`
**Who:** relayer only. **When:** the room is open: before `lockAt`, with no result.

This is for a stake that landed on chain but that the app couldn't record. It marks the position `Refunded`, takes it off the side total, the count and `liabilitiesCents`, sends the full stake to the staker and emits `StakeRefunded`. After kick-off it reverts with `RefundAfterLock`: the stake then plays and is paid like any other. This is the rule from the earlier Solana security review.

If that person stakes again, their new stake gets a new place in `stakers[]`, and settlement skips the old one.

### 6.3 `resolve(roomId, outcome)`
**Who:** resolver only. **When:** the room exists, has no result, and `now < expiresAt`. Yes and no also need `now ≥ lockAt`; void doesn't.

It stores `outcome` and `resolvedAt = now`, then emits `Resolved(roomId, outcome, payableAt)`.

### 6.4 `correctResult(roomId, newOutcome)`
**Who:** owner only. **When:**
- a result has been posted;
- the room isn't settled;
- `now < resolvedAt + 30 min`;
- the room hasn't been corrected before;
- `newOutcome` differs from the current one and obeys the same rule as `resolve` (yes or no only after `lockAt`).

It stores the new outcome and `corrected = true`, and emits `ResultCorrected`. It does **not** restart the window, so payouts still start 30 minutes after the first result.

### 6.5 `voidExpired(roomId)`
**Who:** anyone. **When:** the room has no result and `now ≥ expiresAt`.

It sets the outcome to void and marks the room settled straight away: a void is a full refund, so no split needs working out. Then it emits `Voided`.

### 6.6 `settle(roomId)`
**Who:** anyone. **When:**
- the room has a result and isn't settled;
- the window has passed, or it is an expiry void.

`claim` runs it automatically when needed, so nobody has to call it on its own. It fixes the split for good, using **the same arithmetic as `planSettlement`** in `src/lib/settlement/payouts.ts`:

```
pool    = yesCents + noCents
winning = (outcome Yes) ? yesCents : (outcome No) ? noCents : 0

if winning == 0:                       // void, or nobody backed the winning side
    refund everyone in full; no fee; done

profit        = pool - winning
rivalyFee     = floor(profit * rivalyBps / 10_000)
hostFee       = floor(profit * hostBps   / 10_000)
distributable = pool - rivalyFee - hostFee

share(position) = floor(amount * distributable / winning)      // each winner
dust            = distributable - sum of every winner's share  // a few cents at most
dustStaker      = the largest winning stake; on a tie, whoever staked first
```

A void, or a room where nobody backed the winning side, is settled in one step without walking the list: everyone simply gets their stake back.

**No limit on room size.** For a room with winners, `settle(roomId, maxSteps)` walks `stakers[]` in staking order, skipping refunded positions. It sums the shares and keeps the largest winner so far, stopping after `maxSteps` positions. A cursor saved on the room lets the next call carry on where the last one stopped. A room of any size settles in as many calls as it needs, and no single call can run out of gas. Most rooms (a handful of people) finish in one call.

When the cursor reaches the end, the split is final:
- it stores `distributableCents`, `dustStaker` and `dustCents`;
- it adds `hostFee` to `hostBalanceCents[host]` and `rivalyFee` to `treasuryAccruedCents`;
- it emits `Settled` with every number above.

Until then nothing can be paid out. Nothing in the room can change between calls either: stakes and refunds are closed and the result is past its window.

### 6.7 `claim(roomId, staker)` and `claimMany(roomId, stakers[])`
**Who:** anyone. The money **only ever goes to `staker`**.

1. If the room isn't settled yet, it first runs `settle` on up to 500 positions. If the room still isn't finished after that, it reverts with `NotSettled`, and the caller runs `settle` again first. Only rooms of more than 500 people ever need that.
2. It works out what is owed:
   - a refund, for a void or for nobody on the winning side: the full stake;
   - a winner: `share`, plus `dustCents` if this is the `dustStaker`;
   - a loser: 0.
3. It marks the position `Paid`, takes the amount off `liabilitiesCents`, transfers it and emits `Paid(roomId, staker, cents, isWinner)`.

`claim` reverts with `NothingOwed` for a loser or a position that's already paid or refunded. `claimMany` skips those instead, so the server can pay a whole room in one go.

### 6.7a Limits on refunds, pools and roles

- **Half the cap each side.** One side of a room can hold at most `maxPoolCents / 2`, so nobody can fill a room from one side and lock rivals out. `maxPoolCents` must be at least twice `maxStakeCents`.
- **Refunds only for 15 minutes.** `refundStake` works for 15 minutes after the stake (and never after kick-off), so a stolen relayer key can't clear rivals off one side just before a match.
- **Fees move only for the right people.** `claimHostFees` is for the host, the relayer or the owner; `collectTreasury` for the relayer, the treasury or the owner. The money still only goes to the host or the treasury.

### 6.8 `claimHostFees(host)`
**Who:** the host, the relayer or the owner. It sends `hostBalanceCents[host]` to `host`, sets the balance to 0 and emits `HostFeesClaimed`. The $1 minimum is the app's rule, not the contract's: paying a host early never harms anyone.

### 6.9 `collectTreasury()`
**Who:** the relayer, the treasury or the owner. It sends `treasuryAccruedCents` to the current treasury, sets it to 0 and emits `TreasuryCollected`.

### 6.10 `sweepSurplus()`
**Who:** owner. It sends only the USDC **above** what the contract owes (`balance − liabilitiesCents × 10,000`) to the treasury: money someone sent to the contract directly by mistake. By construction it can't touch money owed to anyone. It emits `SurplusSwept`.

### 6.11 Owner settings
- `setRelayer`, `setResolver`, `setTreasury`, `setCaps`, `pauseStakes`, `unpauseStakes`.
- Two-step ownership (`transferOwnership` + `acceptOwnership`). `renounceOwnership` is disabled, so the correction window can never be lost by accident.

Each one emits an event.

### 6.12 Emergency stops (guardian, added 2026-12-16)

The guardian is a fourth key, separate from the owner, relayer and resolver. It can only stop things. The owner can do everything the guardian can.

| Function | Who | What it does |
|---|---|---|
| `pauseStakes()` / `unpauseStakes()` | guardian or owner / owner | Stops new stakes |
| `pauseResults()` / `unpauseResults()` | guardian or owner / owner | Stops new results. Results already posted go on. Expiry keeps running, so the owner must answer before a room's 14 days are up, or it refunds |
| `holdResult(roomId)` | guardian or owner | Inside the first 30 minutes, stretches a room's window to 24 hours from when the result was posted |
| `releaseHold(roomId)` | owner | Back to the normal window |
| `closeStakes(roomId)` | guardian or owner | Moves `lockAt` to now, for a match that kicks off early. Never later |
| `reopenRoom(roomId)` | owner | Undoes a void posted before kick-off, inside its window: stakes open again |

### 6.13 Views (free reads for the app and the explorer)
`room(roomId)`, `position(roomId, staker)`, `owed(roomId, staker)`, `payableAt(roomId)`, `stakers(roomId, from, count)`, `hostBalance(host)`, `liabilities()`, `surplus()`.

---

## 7. What users sign (EIP-712)

**A stake:** Permit2 `PermitWitnessTransferFrom`, with this contract as the `spender` and this witness:

```
Stake(bytes32 roomId,uint8 side,uint64 amountCents,address host,uint16 rivalyBps,uint16 hostBps,uint40 lockAt,uint40 expiresAt)
```
Permit2 witness type string:
```
Stake witness)Stake(bytes32 roomId,uint8 side,uint64 amountCents,address host,uint16 rivalyBps,uint16 hostBps,uint40 lockAt,uint40 expiresAt)TokenPermissions(address token,uint256 amount)
```

The signature binds these, so none of them can be changed after the user signs:
- the chain, through Permit2's domain;
- this exact contract, as the spender;
- the token and the amount;
- the room and side, and the room's rules;
- a one-time nonce and a deadline.

The rules are written out in full, not hidden behind a hash, so the signed message shows exactly what the user agreed to. Rivaly's own confirm step shows them in plain words ("$5 on YES · 5% of winnings").

**Once per wallet:** a USDC EIP-2612 `permit` for Permit2, with no limit on the amount (the industry standard for Permit2). Permit2 still moves nothing without a fresh signature for each stake or send.

The spike on 2026-12-07 proved this flow on chain 99801 with a Dynamic embedded wallet. The witness here adds the room's rules to it.

---

## 8. `RivalyTransfers`: gasless sends

A small separate contract that **never holds money**. It lets a user send USDC (a withdrawal) without paying gas.

`send(PermitTransferFrom permit, address owner, address to, bytes signature)`, which anyone can call (in practice the relayer):
- The permit must be for USDC.
- The witness `Send(address to)` binds the destination, so the relayer can't change where the money goes. A plain Permit2 permit leaves the destination open; that is why this contract exists.
- `to` can't be zero, this contract or `RivalyRooms`. Money sent straight to the escrow would be stray and would end up in the treasury.
- The full permitted amount moves from `owner` to `to`, and the contract emits `Sent(owner, to, amount)`.

Witness type string:
```
Send witness)Send(address to)TokenPermissions(address token,uint256 amount)
```

It has no owner, no settings and no other functions.

## 8a. `RivalyTips`: tips between accounts

One person sends USDC to another, and Rivaly's fee is paid beside it. The sender signs both figures. In the app the sender types what they pay: 2% of it is the fee and the rest is the tip.

- The sender signs one Permit2 batch transfer whose witness is `Tip(address from, address to, uint256 amount, uint256 fee)`, so nobody submitting it can change the wallet it comes from, the person, the tip or the fee.
- `tip(Tip t, bytes signature)` makes both payments in one transaction. Either both happen or neither does. `tipWithUsdcPermit` also carries the one-time USDC permit a new wallet needs.
- Money goes straight from the sender's wallet to the person and to the treasury. The contract never holds any.
- The fee can never be more than 5% of the tip (`MAX_FEE_BPS`). The app charges 2% of what the sender pays.
- The token, Permit2, the rooms contract and the treasury address are fixed at deployment. There is no owner and there are no settings.
- It refuses a zero amount, and a tip to the sender, the zero address, the USDC token, Permit2, the rooms contract or itself.
- Anyone may submit a signed tip. A nonce works once.
- `Tipped` carries the nonce, so one event matches one signed tip. The app counts a tip as sent only when it finds that event, never because the nonce is used: a sender can also cancel a nonce.
- If the treasury of `RivalyRooms` changes, the app stops tips until `RivalyTips` is deployed again with the new address.

## 9. `TestUSDC` (testnet only)

- An ERC-20 with EIP-2612 `permit` and 6 decimals, named "Test USDC" (`tUSDC`).
- Only its owner can `mint` (the deployer, then the welcome wallet for sign-up grants).
- It is never deployed to mainnet. The fork tests run the same suite against the real Elysium USDC.

---

## 10. Events

| Event | When |
|---|---|
| `RoomOpened(roomId, host, rivalyBps, hostBps, lockAt, expiresAt)` | First stake |
| `Staked(roomId, staker, side, amountCents, seq)` | Every stake |
| `StakeRefunded(roomId, staker, amountCents)` | Refund before kick-off |
| `Resolved(roomId, outcome, payableAt)` | Result posted |
| `ResultCorrected(roomId, oldOutcome, newOutcome)` | Owner correction |
| `Voided(roomId)` | Void after expiry |
| `Settled(roomId, outcome, pool, distributable, rivalyFee, hostFee, dustStaker, dustCents)` | Split fixed |
| `Paid(roomId, staker, cents, isWinner)` | Winnings or refund paid |
| `HostFeesClaimed(host, cents)` · `TreasuryCollected(treasury, cents)` · `SurplusSwept(treasury, units)` | Fee and stray-money transfers |
| `RelayerSet` · `ResolverSet` · `TreasurySet` · `CapsSet` · `StakesPaused` · `StakesUnpaused` · OpenZeppelin ownership events | Settings |

Receipts and "why did this happen" in the app link to these events (Principle 5).

## 11. Errors

Every refusal has its own named error, so tests can check that each one fires for the right reason:

`NotRelayer` · `NotResolver` · `StakesPaused` · `RoomNotOpen` · `TermsMismatch` · `BadTerms` · `FeeTooHigh` · `BadSide` · `AlreadyStaked` · `StakeOutOfRange` · `PoolCapReached` · `NotSettled` · `TotalCapReached` · `WrongToken` · `WrongAmount` · `TransferShort` · `NoPosition` · `RefundAfterLock` · `AlreadyResolved` · `NotResolved` · `TooEarly` · `Expired` · `NotExpired` · `BadOutcome` · `WindowClosed` · `WindowOpen` · `AlreadyCorrected` · `SameOutcome` · `AlreadySettled` · `NothingOwed` · `BadAddress` · `KeysNotDistinct` · `CapOutOfBounds` · `RenounceDisabled`

---

## 12. The rules that must always hold (invariants)

Foundry checks each one after thousands of random sequences of actions, including hostile ones:

1. **Solvent:** the contract's USDC ≥ `liabilitiesCents × 10,000`, and `liabilitiesCents` = active stakes + unpaid winnings and refunds + host balances + uncollected treasury fees.
2. **Exact:** for every settled room, winners' payouts + Rivaly's fee + the host's fee = the pool, to the cent. For a refunded room, refunds = the pool.
3. **Paid once:** each position is paid at most once, and a refunded position is never paid.
4. **One result:** a room's result is posted once. The owner can correct it once, only inside the window. Nothing changes after settlement.
5. **Kick-off is a wall:** no stake and no relayer refund once `now ≥ lockAt`.
6. **Fees only on profit:** total fees ≤ 6% of the winners' profit, and zero for a refunded room. A winner always gets back at least their stake.
7. **Nothing stuck:** past `expiresAt`, an unresolved room can always be voided, and every active position can always be claimed.
8. **No path out:** the owner, relayer and resolver, alone or together, can never move USDC anywhere other than:
   - a room's own stakers;
   - that room's host (its host fee only);
   - the treasury (fees and stray money only).

Plus two more:

9. **Same answer as the app:** for every room, `settle` matches `planSettlement` to the cent (at least 10,000 random rooms generated by the TypeScript code).
10. **Rules are frozen:** a room's host, fees and expiry never change after its first stake. Its kick-off lock can only move earlier (`closeStakes`).

---

## 12a. What the contract trusts

- **The resolver, for results.** The 30-minute window and the owner's correction are the safety net (§1).
- **Elysium's sequencer, for the time.** Kick-off, expiry and the window are all time rules. Block times are set by the sequencer, a single operator, so they can differ slightly from real time. The app stops taking stakes 60 seconds before kick-off, and every other window is 30 minutes or longer, so a skew of seconds changes nothing.
- **The token and Permit2.** Both addresses are fixed at deployment. The contract also checks that each stake arrives in full (6.1, step 6).

## 13. Deliberately left out

- **No upgrades.** No proxy, `delegatecall` or `selfdestruct`.
- **No calls to anything except** the fixed USDC and Permit2 addresses.
- **No owner withdraw.** No function sends a room's money to the owner.
- **No native coin.** The contracts can't receive HYPE.
- **No rescue of other tokens.** It would need a call to an arbitrary address. A token sent by mistake stays put.
- **No adding to a stake, and no leaving after joining.** Both match the app today.
- **No on-chain result oracle.** Results come from Rivaly's server through the resolver key, with the correction window as the safety net. Permissionless result proofs are listed as later work in the plan.

## 14. What the app must do

- **Record stakes in chain order.** The app must sort by the `seq` from each `Staked` event, so its own `planSettlement` picks the same winner for the rounding leftover.
- **Watch every result on chain against the database.** If they disagree, hold the room with the guardian key and alert at once, so the owner has 24 hours to correct it.
- **Read `payableAt(roomId)` from the contract**, never `resolvedAt + 30 minutes`: a held room pays later. Don't send results while `resultsPaused()`, and never treat a refused job as final.
- **Limit what one account has open across all rooms**, and alert as `liabilitiesCents` nears the total cap.
- **Pay rooms out.** After the window, call `claimMany` for each room, so "winner paid" stays automatic.
- **Keep the product rules on the server, as today:**
  - the room's own min/max stake;
  - the Admin stake cap;
  - restricted accounts, and the stakes-paused and new-rooms-paused switches;
  - one stake per person per room;
  - only matches we can score;
  - stakes close 60 seconds before kick-off;
  - fees on or off;
  - the host's $1 claim minimum.
- **Use the kick-off time as the room's `lockAt`**, and kick-off plus 14 days as `expiresAt`, as the Solana code does.
  - A postponed or cancelled match is voided by the resolver, as `resolve.ts` already does.
  - For a room that already exists, read `lockAt` from the chain. If a match's kick-off moves, the room still locks at the time it was opened with.
- **Rooms open per host** (20 today) only existed because each Solana room cost the escrow rent. On Elysium there's no rent, so that limit can be revisited. It is the app's rule, not the contract's.
- **Keep the relayer and resolver funded.** Alert when either runs low on HYPE.

---

## 15. Design decisions

1. **Host earnings are paid on chain.** The amounts are public against the host's wallet address, never their name. The privacy policy says so.
2. **No limit on room size**, as in the app today. Settlement runs in steps, so any size works (6.6).
3. **Testnet limits match the app:**
   - $1 minimum and a $1m sanity cap per stake;
   - no pool or total cap;
   - the server keeps each room's own limits and the Admin cap.

   Mainnet caps are set when mainnet launches (§3).
4. **The one-time USDC permit to Permit2 has no amount limit.** This is the Permit2 standard. Every stake and send still needs its own fresh signature, so the permit alone can't move anyone's money.
