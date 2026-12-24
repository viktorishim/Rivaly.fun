# Deployments

Every Rivaly contract on a live chain. The source is in this folder, so anyone can read exactly what each one does. Built from this folder with the settings in `foundry.toml` (solc 0.8.30, `cancun`, optimizer 800 runs since 18 December 2026; 10,000 before) by `script/Deploy.s.sol`.

## Elysium mainnet (chain 99901), 2026-12-23

Real USDC. This is the contract the app uses.

| Contract | Address |
|---|---|
| RivalyRooms (escrow) | [`0x926A1a138Ac84c3925b6f345aD7B1Cdd09a82a22`](https://elysium.kinetiq.xyz/address/0x926A1a138Ac84c3925b6f345aD7B1Cdd09a82a22) |
| RivalyTransfers (gasless sends) | [`0xa398374482E6c0DF9F0Ab6eDa3302c461a93dcEa`](https://elysium.kinetiq.xyz/address/0xa398374482E6c0DF9F0Ab6eDa3302c461a93dcEa) |
| USDC (Elysium's, not ours) | [`0xb47c4C8F73F009CC0C0d3f92B388d13E293F0B65`](https://elysium.kinetiq.xyz/address/0xb47c4C8F73F009CC0C0d3f92B388d13E293F0B65) |
| Permit2 (Uniswap's, not ours) | `0x000000000022D473030F116dDEE9F6B43aC78BA3` |

**Who controls what** (SPEC §1):

| Role | Address | Can |
|---|---|---|
| Owner and treasury | `0xDed3D6B038e1Bdc13d685b1bAbC5234fbe7Cd14C` | A Safe that needs 2 of its 3 signers. Settings, pause and unpause, replace a key, correct a result once inside its window. Can't move a room's money. |
| Relayer | `0x7C0Ce958FDF225883d766EC4BC7762F44421375F` | Submit stakes users signed. |
| Resolver | `0x9f6B58921e95D70F5197a904Bc51aFE74beBae6b` | Post results. |
| Guardian | `0x40db26FAeA887c810B056F4c937E3F33b28A8EF8` | Only stop things: pause stakes or results, hold one result for up to 24 hours, close a room's stakes early. |

**Limits at deploy** (SPEC §3): $1 minimum stake, $100 maximum stake, $2,000 per room, $20,000 held in total.

**Checked after deploying:** the owner, keys, token and limits were read back from the chain, and the code at both addresses matches a build of this folder.

## Elysium testnet rehearsal (chain 99801), 2026-12-18

The next version of the contract (guardian, 24-hour holds, per-side caps, refund window, reopen and early close), deployed beside the live testnet contract to rehearse it. The app doesn't use it yet, and its source is published when it does. Test money only.

| Contract | Address |
|---|---|
| Test USDC (`tUSDC`, 6 decimals) | [`0x21F760B4f6e35d02D41Ddc77ee3e364D33236C47`](https://test-explorer.elysium.kinetiq.xyz/address/0x21F760B4f6e35d02D41Ddc77ee3e364D33236C47) |
| RivalyRooms (escrow) | [`0xCe58b5Ba59AcB90ef9c2D611a7A064480c813eB5`](https://test-explorer.elysium.kinetiq.xyz/address/0xCe58b5Ba59AcB90ef9c2D611a7A064480c813eB5) |
| RivalyTransfers (gasless sends) | [`0x7AdA04fB973B508340715fD5894fb75d7e1E2E0B`](https://test-explorer.elysium.kinetiq.xyz/address/0x7AdA04fB973B508340715fD5894fb75d7e1E2E0B) |

Roles as below, plus a guardian, `0xe14e21C32FfEE2761EF1F06fE4A242E2aD9b1682`, which can only stop things: pause stakes or results, hold one result for 24 hours, close a room's stakes early.

**End-to-end run 101:** stakes and a refund before kick-off; results, a correction; a guardian hold refused to a stranger, then held (payout moved to 24 hours) and released by the owner (back to 30 minutes); payouts and fees; and a room nobody resolved, voided after it expired. Every stage passed on 19 December 2026.

## Elysium testnet (chain 99801), 2026-12-07

Test money only: the token is our own **Test USDC** (SPEC §9).

| Contract | Address |
|---|---|
| Test USDC (`tUSDC`, 6 decimals) | [`0x65ec50a48Eb82731E3B677A84352f5BE5849A482`](https://test-explorer.elysium.kinetiq.xyz/address/0x65ec50a48Eb82731E3B677A84352f5BE5849A482) |
| RivalyRooms (escrow) | [`0xCc607Cc47946487255612F43E4d751eAFdcfC466`](https://test-explorer.elysium.kinetiq.xyz/address/0xCc607Cc47946487255612F43E4d751eAFdcfC466) |
| RivalyTransfers (gasless sends) | [`0x3f6791151148e4F689AB0D0d30ea831536a895Bd`](https://test-explorer.elysium.kinetiq.xyz/address/0x3f6791151148e4F689AB0D0d30ea831536a895Bd) |
| Permit2 (Uniswap's, not ours) | `0x000000000022D473030F116dDEE9F6B43aC78BA3` |

**Who controls what** (SPEC §1):

| Role | Address | Can |
|---|---|---|
| Owner and treasury | `0x78CC13C7763d3A0559Fa2215b33eCabE70f9eC9d` | Settings, pause new stakes, correct a result once inside its 30-minute window. Can't move anyone's money. Mainnet: a Safe multisig. |
| Relayer | `0xc7436Ed2254EE16F24C5ABb0289769a07b8586c6` | Submit stakes users signed; refund a stake before kick-off. |
| Resolver | `0x775AC8aC969Fc505497E26d850C8BE5290a08C03` | Post results. |
| Welcome wallet | `0xD25acc18EFd5F643A91ABa3Db2eFF7F460a11Ca5` | Send sign-up grants. Not a contract role. |

**Limits at deploy** (SPEC §3): $1 minimum stake, $1m maximum stake, $100m per room, no total cap.

**End-to-end run** (`script/E2E.s.sol`, run 1): win/lose, void, a one-sided room, a corrected result, a refund before kick-off, host and Rivaly fees, a gasless withdraw, and voiding an expired room, with every payout checked against the app's `planSettlement`. Status: stages 1–3 (stakes, refund, results, correction, payouts, fees, gasless send) passed 2026-12-07; stage 4 (void an expired room) runs once R5 expires (unix 1796743041).

Source verification: `forge verify-contract --verifier sourcify --verifier-url https://contracts.conduit.xyz/ <address> <path>:<Contract>`.
