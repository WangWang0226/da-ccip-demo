# Phase 5 deployment record

Status on 2026-11-15: **complete**. All 13 contracts are deployed and explorer-verified. Both on-chain state verifiers
passed, and all three source vaults hold 1,000 TUSD each. No business cross-chain transfer has been initiated.
The keystore signer matched `DA_DEPLOYER`. The first source creation failed out of gas and was recovered using live
RPC gas estimation; its evidence is retained below.

## Confirmed deployments

| Component | Ethereum Sepolia | Arbitrum Sepolia |
| --- | --- | --- |
| TUSD | [0x8C77b4bD94980705f0135D3A8581bF589eA54b97](https://sepolia.etherscan.io/address/0x8C77b4bD94980705f0135D3A8581bF589eA54b97#code) | [0xd7889e02b3Bf463F0693ffC8E9b987c6cac0f545](https://sepolia.arbiscan.io/address/0xd7889e02b3Bf463F0693ffC8E9b987c6cac0f545#code) |
| Token pool | [0x463a547f3836ee7Edc08538000145b6cB03E3e47](https://sepolia.etherscan.io/address/0x463a547f3836ee7Edc08538000145b6cB03E3e47#code) | [0x99148A041961a32441C3182E78Fb8a44FE428Aeb](https://sepolia.arbiscan.io/address/0x99148A041961a32441C3182E78Fb8a44FE428Aeb#code) |
| LockBox | [0x00B2cc1305C7A8E3B683a4e15Bee583EcF1A1a40](https://sepolia.etherscan.io/address/0x00B2cc1305C7A8E3B683a4e15Bee583EcF1A1a40#code) | Not used |
| Shared Sender / Receiver | [0xc149023eB7893aEFBe962b508D400E9B927744Ac](https://sepolia.etherscan.io/address/0xc149023eB7893aEFBe962b508D400E9B927744Ac#code) | [0xb05ba08433DDC5a1C605FF3985716212aF83F2F1](https://sepolia.arbiscan.io/address/0xb05ba08433DDC5a1C605FF3985716212aF83F2F1#code) |
| LoB 1 vault | [0x3ef21391D7964d66F4621991B6057A6B7fCeC387](https://sepolia.etherscan.io/address/0x3ef21391D7964d66F4621991B6057A6B7fCeC387#code) | [0xe79Ca72158f0108d22947fAdeBA581519C760955](https://sepolia.arbiscan.io/address/0xe79Ca72158f0108d22947fAdeBA581519C760955#code) |
| LoB 2 vault | [0x92dDc812181E07da3465ce0ffa1C7c96b2219eD4](https://sepolia.etherscan.io/address/0x92dDc812181E07da3465ce0ffa1C7c96b2219eD4#code) | [0x5180A98E9246caEfF05976A66002dF85F157aFce](https://sepolia.arbiscan.io/address/0x5180A98E9246caEfF05976A66002dF85F157aFce#code) |
| LoB 3 vault | [0xAD7b96533EF9A959D1523C13A853194d86d745D9](https://sepolia.etherscan.io/address/0xAD7b96533EF9A959D1523C13A853194d86d745D9#code) | [0xc915888BF9D91de1fa620978202E901fbe4723B3](https://sepolia.arbiscan.io/address/0xc915888BF9D91de1fa620978202E901fbe4723B3#code) |

Address discovery files are `deployments/ethereum-sepolia.json` and `deployments/arbitrum-sepolia.json`. Their
`candidate-unconfirmed` field describes the script's pre-dispatch recording context; the independently confirmed
receipts and state verification in this report establish that these addresses are now deployed and configured.

## Confirmed state and receipts

`VerifyDeployment` passed at Ethereum block **12143367** and Arbitrum block **329600454**. It verified token metadata,
canonical supply, CCIP admin, registry administrator and active pool, pool ownership/router/RMN wiring, LockBox
authorization, destination mint/burn roles, bilateral pool mappings, endpoint routes, DA/LoB roles, pause state and
cumulative source funding. All source vault balances were `1000000000000000000000` base units (1,000 TUSD);
all destination vault balances were zero.

| Stage | Ethereum successful receipts | Arbitrum successful receipts |
| --- | ---: | ---: |
| DeployChain | 14 | 13 |
| RegisterToken | 3 | 3 |
| ConfigureLane | 1 | 1 |
| ConfigureApplication | 1 | 1 |
| FundVaults | 9 | 0 |
| Total | 28 | 18 |

Each receipt has status `0x1`. The corresponding artifacts are retained under
`broadcast/<script>.s.sol/<chainId>/run-latest.json` (local, gitignored). Public transaction anchors:

- [Ethereum token creation](https://sepolia.etherscan.io/tx/0x4a44c3c159d907765b99618b48fbe8f30241ff3f706537d765dbed3d5fb108a6).
- [Arbitrum token creation](https://sepolia.arbiscan.io/tx/0x2bf425bd2371be672a54c4086e012dd7fcdce9194a08707994119f8bcd3db18b).
- [Ethereum pool lane configuration](https://sepolia.etherscan.io/tx/0xfde7154cb4e4431bcdb04ba199560ec6c8889fca1aa89daffc59039f50aa5733).
- [Arbitrum pool lane configuration](https://sepolia.arbiscan.io/tx/0x1b963bd2a65926a9bb7433518e835d1df33aa81c178b45dfc84e9fa66ede33ec).
- [Funding script's final transaction (allowance reset)](https://sepolia.etherscan.io/tx/0x4b57566be0277909bd4757203b12b99eec4683baba4b4c9288a601b349060b3b).

Summed `gasUsed × effectiveGasPrice` across successful receipts: `11527080023864` wei on Ethereum and
`216021674810570` wei on Arbitrum. The first failed source transaction is separate and also consumed gas.

Live lane inspection found source Router's active OnRamp at `0x8dcf17f298c881a547d91ca4aa3c2ad7568c6777`
(`OnRamp 2.0.0`). The destination Router permits `OffRamp 2.0.0` at `0xc93218eb7b778bc0c13e5296140c8e4fa1c440da`
alongside legacy OffRamps. Phase 6 must track execution through the lane handling its actual message.

## Readiness checks

- Ethereum Sepolia RPC: chain ID `11155111`, block `12143269` at the initial check.
- Arbitrum Sepolia RPC: chain ID `421614`, block `329596364` at the initial check.
- Chainlink's live API matched the configured Router, RMNProxy, TokenAdminRegistry and RegistryModule addresses on both chains.
- Build with `--deny warnings` and all 37 local Foundry tests passed.
- Deployment simulations also passed the on-chain registry/module version checks.

Public account balances at the initial check:

| Account | Ethereum Sepolia ETH | Arbitrum Sepolia ETH |
| --- | ---: | ---: |
| DA deployer (`0x65EbE364283DfF488051Ccb6E6ab4f31F550668C`) | 1.775464063308180821 | 0.167998975597940000 |
| LoB 1 admin | 0.1 | 0 |
| LoB 2 admin | 0.1 | 0 |
| LoB 3 admin | 0.1 | 0 |

LoB admins need source ETH for phase 6 transfers. They do not need destination ETH for normal CCIP execution.

## Completed simulations

Both runs used `DeployChain.s.sol` with `--sender DA_DEPLOYER`, without `--account` or `--broadcast`.
No durable deployment address records were written. Predicted addresses in dry-run artifacts are not confirmed deployments.

| Chain | Transactions simulated | Contracts created | Estimated gas | Estimated deployment cost |
| --- | ---: | ---: | ---: | ---: |
| Ethereum Sepolia | 14 | 7 | 13,702,822 | 0.00013702863108466 ETH |
| Arbitrum Sepolia | 13 | 6 | 13,027,600 | 0.0005220420002276 ETH |

Costs are estimates at the simulated block and cover the deployment script, not subsequent registration, lane wiring,
application wiring or vault funding. Explorer ABI lookups reported rate-limit warnings, which did not fail either simulation.

### First broadcast and gas-estimation recovery

The first source creation (`0xd7baa34061c0b682f4b17e33d4e2e2d45cb37eb3927f88ce97c541f005b17b12`, nonce 17)
was mined with receipt status 0 and consumed all 1,010,586 submitted gas. A subsequent RPC estimate for its creation
data returned 5,009,507 gas, substantially above the local Shanghai simulation. All seven predicted source contract
addresses were checked and had no code. No subsequent transaction from that deployment plan was submitted.

Because the failed creation consumed the deployer's nonce, the remaining old plan cannot be resumed with its old
addresses. Its candidate deployment record is archived as `deployments/failed-ethereum-sepolia-2026-11-15.json`, and
its Foundry broadcast artifacts are retained. The source plan is regenerated from the new nonce. Broadcasts now use
Foundry's `--skip-simulation` plus `--slow` to request RPC gas estimation before each send. This skips the second
simulation pass, not initial script execution; explicit local dry runs still precede broadcasts.

## Reproducing the workflow

Run from `da-ccip-demo` on a terminal with Foundry, Node and npm available:

```bash
VERIFY_CONTRACTS=1 bash script/deploy.sh all both --broadcast
```

Current signing reads `DA_DEPLOYER_PRIVATE_KEY` from local `.env`, verifies its derived address against
`DA_DEPLOYER` when configured, and deploys/configures both chains with `--slow`. It uses `--verify` for
new deployments when `VERIFY_CONTRACTS=1`, separately from final on-chain state verification.
Keystore names and passwords are no longer required. Keep `.env` untracked with mode 600.

The original Phase 5 deployment used a keystore and a temporary password file. That historical
signing method has since been replaced; existing deployed contracts and permissions are unchanged.

The ordered workflow deploys both chains, registers both tokens, wires both pool lanes, connects both application
endpoints, funds source vaults, and runs both state verifiers. Successful verification must establish that each source
vault has received its initial 1,000 TUSD funding and that every role, remote endpoint and pool mapping agrees with config.

If a step fails after some transactions have landed, preserve deployment JSON and Foundry broadcast artifacts. Inspect
receipts and use the matching raw script's `--resume` where appropriate; do not delete records or redeploy to work around
a partial broadcast. Explorer verification failure must be distinguished from deployment failure using receipts and code.

## Rechecking explorer source verification

All 13 contracts returned verified source code through Etherscan's V2 API. Queued jobs initially exceeded Foundry's
watch timeout, so source verification was checked separately from deployment receipts and state verification.
To check again after exporting the non-password `.env` configuration:

```bash
node script/verify-sources.mjs both
```

To submit missing source verification without signing or redeploying:

```bash
node script/verify-sources.mjs destination --submit
```

The tool requires successful creation receipts matching the current deployment records and constructor bytecode
matching local artifacts. It exits nonzero if a source query remains unverified; submission itself is not confirmation.

CCIP message delivery itself belongs to phase 6; this phase does not initiate a business cross-chain transfer.
