# Multi-LoB CCIP settlement demo

Toronto USD (`TUSD`, 18 decimals) travels from Ethereum Sepolia to Arbitrum Sepolia. Three LoBs use a shared
Sender and Receiver, with separate vaults on each chain. This directory builds independently of its parent repo.

Completed: phases 1–6, including deployment/configuration on both public testnets, source verification for all 13
contracts, and three real CCIP transfers of 10 TUSD each. After the phase 6 run, each source vault holds 990 TUSD
and each destination vault holds 10 TUSD. See the [E2E verification record](docs/phase6-e2e.md#live-validation-record).
Phase 7's browser UI and backend signing are implemented, with isolated browser transfer tests and live
balance/fee-quote checks. The new UI has not yet submitted additional live transfers.

## Browser console

```bash
npm start
# In another terminal, read the local demo login code:
cat runs/demo-access-token
```

Open **http://127.0.0.1:3000**, enter the access code, choose a LoB and review a transfer before confirming it.
The page shows six vault balances, fee/gas budgets, transaction links and destination settlement progress.
No MetaMask is needed. See the [phase 7 guide](docs/phase7-console.md) for HTTPS access from the company computer,
session controls, transaction recovery and verification commands.

## Setup

Requires Foundry, Node.js 22+ with npm, and Bash. Install and check from this directory:

```bash
npm ci
npm run build
npm test
npm run format:check
```

Create a local `.env` from `.env.example`. Set both RPC URLs, `DA_DEPLOYER_PRIVATE_KEY`,
`LOB1_PRIVATE_KEY` through `LOB3_PRIVATE_KEY`, and three distinct `LOB1_ADMIN` / `LOB2_ADMIN` / `LOB3_ADMIN` addresses.
Keys accept 64 hex digits with or without `0x`. Keep `.env` untracked and set `chmod 600 .env`.
`deploy.sh` derives `DA_DEPLOYER` from its key and checks it against the public address if configured.
LoB keys must match their configured admin addresses and on-chain authorization.

`DA_DEPLOYER` signs deployment and configuration; each `LOB*_ADMIN` signs its own LoB transfers.
Contract role names such as `DEFAULT_ADMIN_ROLE` and `LOB_ADMIN_ROLE` remain unchanged.
Keystore names, password files and unlock passwords are no longer used by this demo.

Phase 7 provides a browser UI with server-side signing, so the demo computer does not need MetaMask.
The backend loads the three LoB keys from its local environment. Keys never enter the browser bundle,
API responses, command arguments or logs. LoB selection requires an authorized demo session.
The backend excludes DA deployer signing credentials; see [implementation-plan.md](implementation-plan.md).

The deployer initially administers tokens, pools, lockbox, endpoints and vault configuration. Each LoB wallet can fund
and pause its own vault and initiate its own source transfers; it cannot withdraw directly or alter shared routes.
`AccessControl` grants/revocations provide the role-management surface. DA administrators are trusted configuration
authorities. The scripts refuse unexpected admin/route changes rather than silently migrating them.

## Contracts and token accounting

```mermaid
flowchart LR
  A[LoB wallet] --> S[Shared Sender]
  V[Matching source vault] --> S
  S --> R1[Sepolia Router]
  R1 --> P1[LockRelease pool]
  P1 --> B[ERC20LockBox]
  R1 --> C[CCIP]
  C --> P2[BurnMint pool]
  P2 --> R[Shared Receiver]
  R --> D[Matching destination vault]
```

- `SourceTUSD`: Chainlink `BaseERC20`; 1,000,000 TUSD pre-minted to the deployment wallet. No subsequent public mint
  function, so the canonical supply is fixed even though `maxSupply()` returns zero.
- `DestinationTUSD`: Chainlink `CrossChainToken`; initially zero supply. Its CCIP pool receives mint/burn roles;
  the deployer holds the role-administration powers but is not granted mint/burn privileges by these scripts.
- `LoBVault`: a single token, immutable LoB ID and immutable source/destination mode. Source release always goes to
  the authorized Sender. Destination credit pulls tokens from the authorized Receiver via `SafeERC20`.
- `SharedCCIPSender`: checks caller, LoB, route, amount and global business ID; obtains tokens from that LoB vault,
  approves the Router, sends `(lobId, transactionId)` and emits `TransferInitiated`. `estimateFee()` uses the same
  message construction. Each caller supplies native ETH; excess is refunded atomically. A failed refund reverts the
  entire send. Router allowance is reset after sending. Callback gas defaults to 350,000 and DA can adjust it.
- `SharedCCIPReceiver`: authenticates the Router, source selector and Sender, and requires exactly one expected token.
  Both message IDs and business IDs are checked. Only the vault mapped to that LoB can receive settlement tokens.

LoB IDs are 1–3. Business `transactionId` values must be nonzero opaque bytes32 values with no customer PII; each ID
is unique across all LoBs. Keep IDs unique across future replacement deployments too: replay mappings belong to each
contract instance and cannot automatically carry over to a new deployment. Token pool lane configuration is bilateral;
the application exposes only the Ethereum → Arbitrum direction.

## Deployment workflow

`config/chains.json` holds selectors as strings (avoiding JavaScript uint64 precision loss) and official Router,
RMN Proxy, TokenAdminRegistry and RegistryModule addresses. `npm run config:check` compares them with active
entries from the [CCIP API](https://api.ccip.chain.link/docs). The wrapper performs this check before every broadcast
and refuses drift or an unavailable API. Inspect changes against the [official directory](https://docs.chain.link/ccip/directory/testnet)
before updating the config. Deploy scripts also check chain IDs and contract bytecode over the selected RPC, and
check registry/module and deployed token/pool types against the pinned versions.

Simulate each initial chain deployment independently; simulations do not write deployment files:

```bash
bash script/deploy.sh deploy source
bash script/deploy.sh deploy destination
```

Deploy the two chains and configure them in this order:

```bash
bash script/deploy.sh deploy source --broadcast
bash script/deploy.sh deploy destination --broadcast
bash script/deploy.sh register source --broadcast
bash script/deploy.sh register destination --broadcast
bash script/deploy.sh lane source --broadcast
bash script/deploy.sh lane destination --broadcast
bash script/deploy.sh application source --broadcast
bash script/deploy.sh application destination --broadcast
bash script/deploy.sh fund source --broadcast
bash script/deploy.sh verify source
bash script/deploy.sh verify destination
```

Or execute the same ordered workflow with:

```bash
bash script/deploy.sh all both --broadcast
```

Any single write step supports simulation by omitting `--broadcast`. Later steps require deployment records from real
preceding deployments; a fresh two-chain simulation cannot share predicted addresses without writing false records.
The wrapper checks the RPC chain and signs with `DA_DEPLOYER_PRIVATE_KEY` and uses `--slow` during broadcasts. Each transaction still
costs testnet ETH. The source deployer receives the entire pre-mint, and `fund` allocates 1,000 TUSD per source vault
by default. No additional source minting is possible. Both endpoints are unusable for transfers until trusted remote
endpoints have been configured.

Deployment scripts read `DA_DEPLOYER_PRIVATE_KEY` through Foundry environment cheatcodes and verify the
signing address before use. Dry runs execute locally without sending transactions. Set `VERIFY_CONTRACTS=1` to also verify newly deployed source
code on the explorer using `ETHERSCAN_API_KEY`; an explicit invocation flag overrides `.env`:

```bash
VERIFY_CONTRACTS=1 bash script/deploy.sh all both --broadcast
```

Broadcasts default to `RPC_GAS_ESTIMATION=1`: `--skip-simulation --slow` makes Foundry estimate each transaction
through the RPC immediately before submission. The initial script execution still runs; perform explicit dry runs
first. This avoids relying on Shanghai simulation gas for a chain whose current gas accounting differs.

See [phase 5 deployment record](docs/phase5-deployment.md) for confirmed contract addresses, transaction evidence,
state checks, source verification and the recovered gas-estimation failure.

### Raw Foundry scripts

The wrapper invokes these independent primitives. Source and destination are chosen using RPC `block.chainid`.

| Script | Operation |
| --- | --- |
| `DeployChain.s.sol` | Reuse/deploy token, pool, optional lockbox, endpoint and three vaults; set operators and mappings |
| `DeploySource.s.sol` / `DeployDestination.s.sol` | Infrastructure-only compatibility entrypoints |
| `RegisterToken.s.sol` | Claim via `getCCIPAdmin`, accept pending admin, set local pool |
| `ConfigureLane.s.sol` | Read remote deployment record and add the local pool's remote selector/token/pool |
| `ConfigureApplication.s.sol` | Connect source Sender to remote Receiver and vice versa |
| `FundVaults.s.sol` | Fund each source vault up to `INITIAL_VAULT_FUNDING` cumulative base units |
| `VerifyDeployment.s.sol` | Read-only checks of mined infrastructure, roles, mappings, funding and route |

Example raw invocation (export the variables from `.env` first):

```bash
forge script script/DeployChain.s.sol:DeployChain \
  --rpc-url "$ETHEREUM_SEPOLIA_RPC_URL" --sender "$DA_DEPLOYER" --broadcast --slow
```

Raw invocations do not run the external API check; run `npm run config:check` yourself before broadcasting them.
All contract addresses and selectors for later steps are resolved from config and deployment files, without manual
`TOKEN`, `TOKEN_POOL` or `REMOTE_*` exports.

### Records, partial failure and reruns

Broadcast-mode simulations write candidate addresses to `deployments/ethereum-sepolia.json` and
`deployments/arbitrum-sepolia.json`. These public files may be tracked when the demo becomes its own repository.
They include token, tokenPool, lockBox, endpoint and vault1–3. `status: candidate-unconfirmed` describes address
discovery, not transaction confirmation: Foundry dispatches transactions after the script body has returned.

After successful receipts, rerunning deployment reuses the same addresses; registration resumes after claim or accept,
and matching lane/remote settings are skipped. Funding compares on-chain `totalFunded()`, not the current token
balance, so transferred tokens are not replenished on reruns. Direct ERC20 transfers bypass this funding counter.
Changing `INITIAL_VAULT_FUNDING` upward intentionally adds funding.

If a broadcast stops partway through, use the matching Foundry broadcast artifacts and raw script invocation with
`--resume` to finish its pending transactions. A record with a codeless address is refused on rerun; it is not treated as
permission to deploy again. If resume is impossible, reconcile the record against receipts and RPC code explicitly
before retrying. Keep the original record and broadcast artifacts for recovery. There is no automatic redeploy or
pool migration command.

`VerifyDeployment` rereads chain state without a broadcast or file write. It verifies source supply, token metadata,
registry admin and active pool, pool/router/RMN/lockbox wiring, bilateral remote addresses, destination mint/burn roles,
DA and LoB roles, endpoint routes, pause state and cumulative funding. It prints each local vault balance. Run it on
both RPCs; one chain cannot verify bytecode on the other chain.

## Failures, pause and retry

Pausing Sender or a source vault prevents new source transfers. Pausing Receiver or a destination vault makes its
CCIP callback revert. Destination token delivery and application state changes are atomic: a failed credit rolls back
mint/release, replay markers and events for that execution. The source send remains committed; failure does not refund
source TUSD automatically. Other transfers into a paused LoB will also wait for recovery.

Unpause or fix the underlying failure, inspect the message's execution error in [CCIP Explorer](https://ccip.chain.link),
then retry the same message through CCIP's supported manual execution flow when eligible. Increase callback gas only
if the failure is gas-related. Never call the receiver directly or initiate a new business transfer merely to retry one.
See [Chainlink manual execution](https://docs.chain.link/ccip/evm/tutorials/application-developers/manual-execution).

The app's destination callback either credits the vault and emits `SettlementCompleted`, or reverts. CCIP execution
status still needs to be checked independently. Bank reconciliation, final business acceptance and customer accounting
remain off-chain processes; these Solidity events are evidence for them, not a banking reconciliation engine.

## Validation scope

Foundry tests cover three successful LoB routes, caller isolation (including fuzzing), bad routes/senders/chains/tokens,
global business-ID and message replay rejection, insufficient funds/fees, fee refunds, admin configuration boundaries,
pausing, and atomic failure followed by retry. The Router mock models the token+callback transaction boundary; it does
not model CCIP consensus, attestations or public-testnet delivery.

Script integration tests execute both deployment paths, real Chainlink registry registration and pool lane configuration,
application wiring, funding, repeat execution and drift detection. Records stay in memory during these tests, leaving no
deployment files behind. Node tests cover config, signing, E2E receipt validation and backend authorization/recovery.
Live deployments and CCIP delivery were verified in phases 5 and 6; phase 7 browser tests and live read-only
checks are described in the [console guide](docs/phase7-console.md#verification).

## Phase 6 E2E runner

```bash
npm run e2e -- --run demo --amount 10
npm run e2e -- --run demo --amount 10 --fund --broadcast
npm run e2e -- --run demo --amount 10 --watch
```

The first command prepares and quotes without sending. `--broadcast` signs offline in Node using the three LoB private keys;
`--watch` only resumes monitoring existing transfers. Use the same run name to recover after interruption. Journals
under `runs/` are gitignored and retain exact signed payloads for safe recovery. See [phase 6 E2E guide](docs/phase6-e2e.md)
for signing configuration, timeout/retry semantics, validation guarantees and live verification results.
