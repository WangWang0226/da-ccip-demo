# Phase 6: end-to-end transfers

The runner sends one transfer for each of LoBs 1–3, using each LoB's private key from `.env`. Default transfer size is
10 TUSD. It verifies source receipts, real CCIP 2.0 execution, destination settlement events, and exact vault,
escrow and supply changes. It does not use a mock Router or the DA deployer to impersonate LoBs.

## Commands

Run from `da-ccip-demo` with Node.js 22+, Foundry and installed npm dependencies:

```bash
# Read-only preflight, fee quotes and a durable prepared run. No signing or token movement.
npm run e2e -- --run my-demo --amount 10

# Check all three local private-key signer addresses without either RPC or a transaction.
npm run e2e -- --check-signers

# Optional cumulative initial funding, then sign/send all three and watch for up to one hour.
npm run e2e -- --run my-demo --amount 10 --fund --broadcast --timeout 3600

# Resume monitoring the SAME run after interruption. Does not sign new transfers.
npm run e2e -- --run my-demo --amount 10 --watch --timeout 3600
```

`--fund` delegates to the existing `FundVaults.s.sol` primitive, which funds up to the cumulative initial target rather
than topping up spent balances. It requires `--broadcast` and `DA_DEPLOYER_PRIVATE_KEY`. Phase 5 already supplied
1,000 TUSD to each vault; rerunning funding at that target submits no additional funding transactions.

To send remaining unsubmitted LoBs after an interruption, use the same run name and `--broadcast`. A new run name
means a new set of business transactions and may spend another 10 TUSD per LoB. Do not create a new run to retry an
unresolved transaction. Reopening a completed run validates its archived balance proof and sends nothing.

## Signing and fees

The wrapper loads local `.env`. Set both RPC URLs, `LOB1_ADMIN` through `LOB3_ADMIN`, and
`LOB1_PRIVATE_KEY` through `LOB3_PRIVATE_KEY`. Keep `.env` untracked with mode 600.
Each derived signer address must match its configured admin and the on-chain LoB authorization.
All required signers are checked before the first transfer is broadcast.

Signing uses ethers `Wallet.signTransaction` in Node memory, followed by independent payload validation.
No keystore, password, external signing subprocess or private-key command argument is needed.
`--fund` uses the separate `DA_DEPLOYER_PRIVATE_KEY` through the deployment wrapper.

Each LoB needs Ethereum Sepolia ETH for its source gas and native CCIP fee. A 20% fee buffer is sent, and the
Sender refunds unused ETH in the same transaction. `E2E_MAX_CCIP_FEE_ETH` defaults to `0.01` per LoB, including the
buffer, excluding transaction gas. The runner uses live RPC gas estimation with a 30% gas-limit margin, a buffered
legacy gas price and explicit nonce/chain/calldata validation before broadcasting.

## Durable execution and result states

`runs/<name>.json` records public business IDs, baseline block snapshots, fees, signed transaction hashes and payloads,
source receipt/message IDs, destination execution proof and final balances. The directory is gitignored and journals
are mode 600. Treat signed but unbroadcast payloads as sensitive operational artifacts; do not publish whole journals.

The exact signed payload and its hash are saved atomically before RPC submission. Resume validates the signer,
chain, nonce, calldata, amount, fee, gas and hash against the same business ID. A lost RPC response reuses or rebroadcasts
that identical payload; it does not create a new nonce or business transfer. A consumed conflicting nonce stops for
manual reconciliation. Failed source receipts stop without silently creating another transfer.

One runner holds `runs/e2e.lock` across the workflow, preventing concurrent E2E runs from racing the same wallets.
After a crash, a lock is removed only when its owner process no longer exists on the same host. A completed run is
historical proof, not a claim that balances can never change in later runs.

- `prepared`: preflight and quotes completed; no transaction signed/submitted.
- `signed`: the exact signed transaction and hash are durable; submission may or may not have reached the RPC.
- `source-submitted` / `ccip-in-progress`: source receipt/message confirmation is pending or CCIP has not executed yet.
- `execution-failed`: the destination OffRamp reports FAILURE. Investigate and retry the original CCIP message after
  fixing its cause; do not resend the business transfer. The script does not automatically perform manual execution.
- `settled`: matching successful OffRamp and Receiver events were found in the destination receipt.
- Run `complete`: all three settled and the exact aggregate vault/escrow/supply invariants passed.

Exit code 0 means prepared/no-send or fully verified, depending on the selected mode. Exit 2 means still pending at
the watch timeout, not failed delivery. Exit 1 means a preflight, signing, receipt, execution or invariant error that
requires investigation. Keep the journal in every case.

## Verification boundary

The runner resolves the source Router's active OnRamp, requires `OnRamp 2.0.0`, and finds the destination Router's
enabled `OffRamp 2.0.0` whose source config trusts that OnRamp. It does not call a legacy OffRamp getter with a V2 ABI.
Both RPC chain IDs, token/registry mappings, endpoint routes, LoB addresses/operators and pause states are checked.

For each transfer it requires:

1. A successful source receipt from the matching LoB wallet with one authentic `TransferInitiated` event.
2. That message ID's destination OffRamp state is SUCCESS.
3. Receiver business-ID and message-ID markers are set.
4. A matching `SettlementCompleted` event for the expected LoB, amount, message ID and vault.
5. A successful destination receipt containing the corresponding OffRamp `ExecutionStateChanged` SUCCESS event.

Event queries are filtered by business ID and use bounded 2,000-block ranges for public RPC compatibility. After all
three receipts pass, exact before/after deltas are checked: each source vault −amount, each destination vault +amount,
source LockBox +3×amount, canonical supply unchanged, representation supply +3×amount, no token residue on endpoints.
The proof assumes no unrelated transfers touch these demo vaults during the run; concurrent changes fail reconciliation.

Source finality, offchain attestation and destination execution can take time. The monitor remains read-only while
waiting, and it prints CCIP Explorer links for inspection. It checks the on-chain execution state rather than relying
on an indexer's freshness. A banking reconciliation/acceptance state remains outside this PoC.

## Live validation record

Run `phase6-2026-11-26` completed at `2026-11-26T16:27:38.643Z`. Each LoB transferred 10 TUSD from Ethereum Sepolia to Arbitrum Sepolia using its own admin key. All three source receipts and destination receipts succeeded.

| LoB | Source transaction | Destination transaction | CCIP message |
| --- | --- | --- | --- |
| 1 | [0x5a6113ba6d…](https://sepolia.etherscan.io/tx/0x5a6113ba6d57b96c2e04f2d2f684ec0dfdede6764dd9191d8bb2c72bf9be7f7d) | [0xedd3ad0923…](https://sepolia.arbiscan.io/tx/0xedd3ad09234893ab5716b18376bfa8448d57848a984d33b84529e9cf42b03e8b) | [0xfdf2d2fa4f…](https://ccip.chain.link/msg/0xfdf2d2fa4f51af0c62ab4ab7ecc96f5c22ad54005671041a79f765509d7dca47) |
| 2 | [0x7cc6765590…](https://sepolia.etherscan.io/tx/0x7cc67655908c5bb1645bb288f20a119a8c87aeb1587484802e76ffbe81ab297a) | [0x39d792602e…](https://sepolia.arbiscan.io/tx/0x39d792602e14844e8bc53de020bf55c772687d58e193446143046a472111e07a) | [0x58958269da…](https://ccip.chain.link/msg/0x58958269da1698e8edd2dd2e3509ca8abff128abef9841e91f9c52bc1f94b1e9) |
| 3 | [0xca98db6203…](https://sepolia.etherscan.io/tx/0xca98db620388b4ac49b27e36ef86c0c97aebfc795b917ecda92f1f8726d5126b) | [0x3f5223d401…](https://sepolia.arbiscan.io/tx/0x3f5223d4017fad41ad251265208219ae0d8a87fd102fd7470cb2c320c9f79615) | [0x819185b16d…](https://ccip.chain.link/msg/0x819185b16d1f768478727f37477f53af5bb2663d417b24d2cb53d2d06a4c61fd) |

| LoB vault | Ethereum Sepolia before → after | Arbitrum Sepolia before → after |
| --- | --- | --- |
| LoB1 | 1,000 → 990 TUSD | 0 → 10 TUSD |
| LoB2 | 1,000 → 990 TUSD | 0 → 10 TUSD |
| LoB3 | 1,000 → 990 TUSD | 0 → 10 TUSD |

Verified on-chain:

- All three message IDs report OffRamp execution state `SUCCESS` (`2`).
- Each destination receipt contains the matching OffRamp success and Receiver `SettlementCompleted` events, with the correct LoB, business ID, amount, message ID and vault.
- All three Receiver business-ID and message-ID markers are set.
- Source LockBox: 0 → 30 TUSD; source total supply remains 1,000,000 TUSD.
- Destination total supply: 0 → 30 TUSD; Sender and Receiver token balances remain zero.

Source finality delayed delivery: all three source transactions were initially mined beyond the finalized head and settled after finality advanced. No manual CCIP execution or repeated business transfers were needed.

The [public verification record](phase6-validation.json) contains full hashes, business IDs, block numbers and before/after balances in base units. It excludes signing keys and signed raw payloads. The private recovery journal remains gitignored under `runs/`.

To reopen this completed run without sending new transactions:

```bash
npm run e2e -- --run phase6-2026-11-26 --amount 10 --watch
```
