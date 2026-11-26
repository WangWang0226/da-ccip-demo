# Multi-LoB Cross-Chain Token Settlement PoC

## Goal
Build a minimal Chainlink CCIP demo for a bank Digital Assets (DA) team serving three internal Lines of Business (LoBs). Each LoB transfers tokens from its source-chain vault to the matching destination-chain vault, using shared CCIP Sender and Receiver contracts.

## Networks
- Source: Ethereum Sepolia
- Destination: Arbitrum Sepolia
- Use official CCIP deployments and chain selectors from the current Chainlink CCIP testnet directory. Do not hardcode unverified addresses.

## Architecture

The DA team operates `SharedCCIPSender` / `SharedCCIPReceiver` (the shared BNS Sender/Receiver). Each chain has three LoB vaults. This implementation uses Toronto USD (`TUSD`, 18 decimals): Ethereum Sepolia holds the canonical token in an `ERC20LockBox`, while Arbitrum Sepolia mints its representation through a `BurnMintTokenPool`.

以下包含元件關係圖與三張 sequence diagrams，分別呈現啟用設定、來源鏈發送，以及 DON 驗證與目的鏈入帳。

CCIP 基礎設施依本專案 pinned contracts 的 **CCIP 2.0 參考架構**繪製；實際 lane 的 OnRamp／OffRamp 版本必須在部署時核對。Token pool 的版本不等於 lane 的版本。CCIP 2.0 的 DON 是預設 Committee Verifier，搭配 Aggregator、可選用的 Indexer 與 Executor；不要將此流程和舊版 Commit DON／Execute DON 的 Merkle-root commit 流程混用。

參考：[CCIP architecture](https://docs.chain.link/ccip/concepts/architecture/offchain/overview)、[message lifecycle](https://docs.chain.link/ccip/concepts/message-lifecycle)、[manual execution](https://docs.chain.link/ccip/concepts/manual-execution)。

### 元件關係與呼叫 flowchart

實線代表呼叫或回傳；虛線代表鏈下觀察、證明傳遞或狀態說明。圖中的 token 移動由 ERC20 合約更新餘額，並非鏈間直接搬移同一份 token。三個 source vault 與三個 destination vault 都是獨立合約；一次轉帳只使用相同 LoB ID 的兩個 vault。

```mermaid
flowchart TB
    subgraph SOURCE["Ethereum Sepolia — Source chain"]
        direction LR
        A["LoB 1 / 2 / 3 Admin"]
        S["SharedCCIPSender"]
        SV1["LoB 1 Source Vault"]
        SV2["LoB 2 Source Vault"]
        SV3["LoB 3 Source Vault"]
        ST["SourceTUSD / BaseERC20"]
        SR["CCIP Router"]
        W["Wrapped Native Token"]
        ON["OnRamp"]
        FQ["FeeQuoter"]
        SCV["CCV Resolver / Outbound Verifier"]
        EC["Executor Contract"]
        STR["TokenAdminRegistry"]
        SP["LockReleaseTokenPool"]
        BOX["ERC20LockBox"]
        SRMN["RMNProxy"]

        A -->|"1. estimateFee / sendToLoB + ETH"| S
        S -->|"2. releaseToSender — 僅匹配的 LoB"| SV1
        S -->|"2. releaseToSender — 僅匹配的 LoB"| SV2
        S -->|"2. releaseToSender — 僅匹配的 LoB"| SV3
        SV1 -->|"transfer: Vault → Sender"| ST
        SV2 -->|"transfer: Vault → Sender"| ST
        SV3 -->|"transfer: Vault → Sender"| ST
        S -->|"3. approve Router"| ST
        S -->|"4. getFee / ccipSend"| SR
        SR -->|"getFee / getPoolBySourceToken / forwardFromRouter"| ON
        ON -->|"getFee / resolveLegacyArgs"| FQ
        ON -->|"getFee / forwardToVerifier"| SCV
        ON -->|"getFee"| EC
        ON -->|"getPool"| STR
        STR -->|"回傳 local pool 地址"| ON
        SR -->|"deposit ETH / transfer fee to OnRamp"| W
        SR -->|"transferFrom: Sender → Pool"| ST
        SR -->|"isCursed"| SRMN
        ON -->|"5. lockOrBurn / getFee"| SP
        SP -->|"isCursed"| SRMN
        SP -->|"getOnRamp — 驗證 caller"| SR
        SP -->|"6. deposit"| BOX
        BOX -->|"transferFrom: Pool → LockBox"| ST
        S -.->|"TransferInitiated / messageId"| SENT["Source 已發送；尚未完成目的端入帳"]
    end

    subgraph OFFCHAIN["CCIP offchain infrastructure"]
        direction LR
        DON["Chainlink DON / Committee Verifier Nodes"]
        AGG["Attestation Aggregator"]
        IDX["CCIP Indexer — optional"]
        EXEC["Executor Service"]
        DON -->|"7. 等待 finality、獨立驗證與簽章"| AGG
        AGG -->|"quorum attestations"| IDX
        IDX -->|"message + proofs"| EXEC
        AGG -.->|"亦可直接取得 proofs"| EXEC
    end

    ON -.->|"CCIPMessageSent 與來源交易"| DON

    subgraph DESTINATION["Arbitrum Sepolia — Destination chain"]
        direction LR
        OFF["OffRamp"]
        RES["CCV Resolver"]
        DCV["CommitteeVerifier Contract"]
        DTR["TokenAdminRegistry"]
        DP["BurnMintTokenPool"]
        DRMN["RMNProxy"]
        DR["CCIP Router"]
        DT["DestinationTUSD / CrossChainToken"]
        R["SharedCCIPReceiver / CCIPReceiver"]
        DV1["LoB 1 Destination Vault"]
        DV2["LoB 2 Destination Vault"]
        DV3["LoB 3 Destination Vault"]

        OFF -->|"8. resolve inbound implementation"| RES
        OFF -->|"9. verifyMessage — 驗證 DON proof"| DCV
        RES -->|"回傳 verifier implementation"| OFF
        OFF -->|"getPool"| DTR
        DTR -->|"回傳 local pool 地址"| OFF
        OFF -->|"10. releaseOrMint"| DP
        DP -->|"isCursed"| DRMN
        DP -->|"isOffRamp — 驗證 caller"| DR
        DP -->|"11. mint: Receiver +amount"| DT
        OFF -->|"12. routeMessage"| DR
        DR -->|"13. ccipReceive"| R
        R -->|"驗證 source selector / sender / token / replay"| R
        R -->|"14. approve matching vault"| DT
        R -->|"15. creditSettlement — LoB 1"| DV1
        R -->|"15. creditSettlement — LoB 2"| DV2
        R -->|"15. creditSettlement — LoB 3"| DV3
        DV1 -->|"transferFrom: Receiver → Vault 1"| DT
        DV2 -->|"transferFrom: Receiver → Vault 2"| DT
        DV3 -->|"transferFrom: Receiver → Vault 3"| DT
        R -.->|"SettlementCompleted"| OK["Matching LoB vault 入帳完成"]
        OFF -.->|"ExecutionStateChanged"| STATUS["CCIP execution SUCCESS / FAILURE"]
    end

    EXEC -->|"execute: encodedMessage + attestations"| OFF
    STATUS -.->|"若 FAILURE：修復後重試相同 message"| RETRY["Manual Executor / 操作人員"]
    RETRY -->|"execute — 相同驗證與入帳路徑"| OFF

    classDef app fill:#eee7ff,stroke:#7351a6,color:#24163a
    classDef ccip fill:#e6f0ff,stroke:#376baa,color:#152b48
    classDef offchain fill:#e5f5eb,stroke:#39855b,color:#153c25
    classDef token fill:#fff4d6,stroke:#ac8429,color:#48340e
    class S,R,SV1,SV2,SV3,DV1,DV2,DV3 app
    class SR,ON,FQ,SCV,EC,STR,SP,BOX,SRMN,OFF,RES,DCV,DTR,DP,DRMN,DR ccip
    class DON,AGG,IDX,EXEC offchain
    class ST,DT,W token
```

此圖呈現主要元件與呼叫關係，不表示所有箭頭同時執行。以下 sequence diagrams 補上時間順序、回傳、授權與交易回滾邊界；各元件內部的所有讀取與輔助呼叫並未逐一展開。

### Sequence 1 — 部署、授權、註冊與注資

```mermaid
sequenceDiagram
    actor DA as DA Deployer / Local Env Signer
    participant ST as SourceTUSD
    participant BOX as Source ERC20LockBox
    participant SP as Source LockReleaseTokenPool
    participant DT as DestinationTUSD
    participant DP as Destination BurnMintTokenPool
    participant MOD as RegistryModuleOwnerCustom — 每鏈各一個
    participant TAR as TokenAdminRegistry — 每鏈各一個
    participant S as SharedCCIPSender
    participant R as SharedCCIPReceiver
    participant SV as Source LoBVault 1 / 2 / 3
    participant DV as Destination LoBVault 1 / 2 / 3

    DA->>ST: deploy SourceTUSD
    ST-->>DA: pre-mint 1,000,000 TUSD
    DA->>BOX: deploy ERC20LockBox(sourceToken)
    DA->>SP: deploy(token, Router, RMNProxy, LockBox)
    DA->>BOX: applyAuthorizedCallerUpdates — 授權 Source Pool
    DA->>DT: deploy DestinationTUSD — 初始供給 0
    DA->>DP: deploy(token, Router, RMNProxy)
    DA->>DT: grantMintAndBurnRoles(destinationPool)

    loop 每條鏈各自完成 token 註冊
        DA->>MOD: registerAdminViaGetCCIPAdmin(localToken)
        alt Ethereum Sepolia
            MOD->>ST: getCCIPAdmin()
            ST-->>MOD: DA deployer address
        else Arbitrum Sepolia
            MOD->>DT: getCCIPAdmin()
            DT-->>MOD: DA deployer address
        end
        MOD->>TAR: proposeAdministrator(localToken, DA)
        DA->>TAR: acceptAdminRole(localToken)
        DA->>TAR: setPool(localToken, localPool)
    end

    DA->>SP: applyChainUpdates — remote selector, token, pool
    DA->>DP: applyChainUpdates — remote selector, token, pool
    DA->>S: deploy SharedCCIPSender
    DA->>R: deploy SharedCCIPReceiver
    DA->>SV: deploy 三個 source vault
    DA->>DV: deploy 三個 destination vault
    DA->>SV: setOperator(Sender)
    DA->>DV: setOperator(Receiver)
    DA->>S: configureLoB(i, sourceVault, LoBAdmin)
    DA->>R: configureLoB(i, destinationVault)
    DA->>S: setDestinationReceiver(Receiver)
    DA->>R: setSourceSender(Sender)

    loop 初始注資三個 source vault
        DA->>ST: approve(sourceVault, amount)
        DA->>SV: fund(amount)
        SV->>ST: transferFrom(DA, sourceVault, amount)
        SV-->>SV: totalFunded += amount / emit Funded
        DA->>ST: approve(sourceVault, 0)
    end
```

部署是分鏈、分步執行；上圖是依賴關係的一種有效順序，不是單一跨鏈原子交易。實際腳本會先在兩條鏈分別部署基礎設施、endpoint 與 vault，再執行註冊和雙邊 wiring。Registry 註冊只建立 local token → local pool 的關係；remote token／pool 的可信任關係由各 pool 的 `applyChainUpdates()` 設定。

### Sequence 2 — Source 發送與鎖定

以下以 LoB `i` 發送 `100 TUSD` 為例；其他 LoB vault 的餘額不變。

```mermaid
sequenceDiagram
    actor A as LoB i Admin
    participant S as SharedCCIPSender
    participant V as Source LoBVault i
    participant T as SourceTUSD
    participant RT as Source CCIP Router
    participant W as Wrapped Native Token
    participant ON as Source OnRamp
    participant FQ as FeeQuoter
    participant CV as CCV Resolver / Outbound Verifier
    participant EX as Executor Contract
    participant TAR as Source TokenAdminRegistry
    participant P as LockReleaseTokenPool
    participant RMN as RMNProxy
    participant BOX as ERC20LockBox

    A->>S: estimateFee(selector, i, amount, transactionId)
    S->>RT: getFee(selector, message)
    RT->>ON: getFee(selector, message)
    ON->>FQ: 取得價格與執行成本
    ON->>CV: getFee — 驗證費用
    ON->>P: getFee — pool 費用
    ON->>EX: getFee — 執行費用
    ON-->>RT: fee
    RT-->>S: fee
    S-->>A: 預估 ETH fee

    A->>S: sendToLoB(...) + ETH
    Note over S: 驗證 caller、LoB、route、amount、pause<br/>transactionId 非零且全域未使用
    S->>RT: getFee — 重新估價
    RT->>ON: getFee
    ON-->>RT: fee
    RT-->>S: fee
    Note over S: 確認 ETH 足夠，標記 transactionId

    S->>V: releaseToSender(100 TUSD)
    Note over V: 驗證 operator、source mode、pause
    V->>T: transfer(Sender, 100 TUSD)
    Note over T: Vault -100；Sender +100
    S->>T: approve(Router, 100 TUSD)
    S->>RT: ccipSend(message) + ETH fee
    RT->>RMN: isCursed — 檢查目的鏈
    RT->>ON: getFee — 再次核對費用
    ON-->>RT: fee
    RT->>W: deposit — 包裝 ETH
    RT->>W: transfer(OnRamp, wrapped fee)
    RT->>ON: getPoolBySourceToken(selector, TUSD)
    ON->>TAR: getPool(sourceTUSD)
    TAR-->>ON: Source Pool address
    ON-->>RT: Source Pool address
    RT->>T: transferFrom(Sender, SourcePool, 100 TUSD)
    Note over T: Sender -100；Source Pool +100

    RT->>ON: forwardFromRouter(..., originalSender=SharedSender)
    Note over ON: 驗證 message、解析 extraArgs<br/>決定 verifier、executor、finality
    ON->>P: lockOrBurn(...)
    P->>RMN: isCursed(remoteSelector)
    P->>RT: getOnRamp(selector) — 驗證 caller
    Note over P: 驗證 token、lane、rate limit
    P->>BOX: deposit(TUSD, selector, 100 TUSD)
    BOX->>T: transferFrom(SourcePool, LockBox, 100 TUSD)
    Note over T: Pool -100；LockBox +100<br/>Source 總供給不變

    ON->>CV: resolve outbound verifier / forwardToVerifier
    ON-->>ON: emit CCIPMessageSent
    ON-->>RT: messageId
    RT-->>S: messageId
    S->>T: approve(Router, 0)
    opt ETH 多付
        S-->>A: 退還 fee 差額
    end
    S-->>S: emit TransferInitiated(transactionId, i, amount, messageId)
    S-->>A: messageId
```

來源交易成功後，TUSD 已鎖在 Ethereum LockBox，但目的鏈尚未入帳。ETH 退款若失敗，整筆來源交易回滾；成功發送後的目的鏈失敗則不會自動退還 source token。

### Sequence 3 — DON 驗證、Destination 入帳與失敗重試

DON 是鏈下網路；`CommitteeVerifier` 是目的鏈上驗證 DON 證明的合約。Executor 負責提交目的鏈交易，仍必須通過 OffRamp 的驗證。

```mermaid
sequenceDiagram
    participant ON as Ethereum OnRamp
    participant DON as Chainlink DON / Committee Verifier Nodes
    participant AGG as Attestation Aggregator
    participant IDX as CCIP Indexer — optional
    participant EXEC as Chainlink Executor Service
    participant OFF as Arbitrum OffRamp
    participant RES as CCV Resolver
    participant CV as CommitteeVerifier Contract
    participant TAR as Destination TokenAdminRegistry
    participant P as BurnMintTokenPool
    participant RMN as RMNProxy
    participant RT as Destination CCIP Router
    participant T as DestinationTUSD
    participant R as SharedCCIPReceiver
    participant V as Destination LoBVault i
    actor OP as 操作人員 / Manual Executor

    ON-->>DON: 觀察 CCIPMessageSent 與來源交易
    Note over DON: 等待要求的 source finality<br/>節點獨立驗證並簽章
    DON-->>AGG: 個別簽章
    AGG->>AGG: 組合 quorum attestation
    AGG-->>IDX: message 與驗證證明
    EXEC->>IDX: 取得 message 與 attestations
    IDX-->>EXEC: encodedMessage + verifierResults
    Note over AGG,EXEC: Executor 也可直接從 verifier 服務取得證明

    EXEC->>OFF: execute(encodedMessage, ccvs, verifierResults, gasOverride)
    Note over OFF: 驗證來源 OnRamp、message ID 與執行狀態<br/>依 lane、receiver、pool 重新決定 CCV 要求
    OFF->>RES: resolve inbound verifier implementation
    RES-->>OFF: CommitteeVerifier address
    OFF->>CV: verifyMessage(message, attestation)
    Note over CV: 檢查 committee 簽章、quorum<br/>版本、finality 與 curse 等要求
    CV-->>OFF: 驗證通過

    rect rgb(235, 245, 255)
        Note over OFF,V: 目的鏈 mint 與 callback 是同一次原子執行
        OFF->>TAR: getPool(destinationTUSD)
        TAR-->>OFF: Destination Pool address
        OFF->>P: releaseOrMint(receiver=SharedReceiver, amount=100)
        P->>RMN: isCursed(sourceSelector)
        P->>RT: isOffRamp(sourceSelector, caller)
        Note over P: 驗證 source pool、token、lane<br/>decimals 與 rate limit
        P->>T: mint(SharedReceiver, 100 TUSD)
        Note over T: Receiver +100；Destination 總供給 +100

        OFF->>RT: routeMessage(message, gasLimit, SharedReceiver)
        RT->>R: ccipReceive(Any2EVMMessage)
        R->>R: CCIPReceiver 驗證 caller 是 Router
        R->>R: _ccipReceive(message)
        Note over R: 驗證 source selector、SharedSender、token、LoB<br/>檢查 pause、messageId、transactionId<br/>標記本次 message 與 business ID
        R->>T: approve(destinationVault i, 100 TUSD)
        R->>V: creditSettlement(100 TUSD)
        Note over V: 驗證 operator、destination mode、pause
        V->>T: transferFrom(Receiver, Vault i, 100 TUSD)
        Note over T: Receiver -100；Vault i +100
        V-->>V: emit SettlementCredited
        R->>T: approve(destinationVault i, 0)
        R-->>R: emit SettlementCompleted(transactionId, i, amount, messageId, vault)
    end

    alt mint 與 callback 全部成功
        OFF-->>OFF: 記錄 SUCCESS / emit ExecutionStateChanged
    else token、pool、Receiver 或 Vault 呼叫失敗
        Note over OFF,V: 本次目的鏈 mint、轉帳、replay markers<br/>與入帳事件全部回滾
        OFF-->>OFF: 記錄 FAILURE / emit ExecutionStateChanged
        Note over ON,OFF: Source 交易仍已成立<br/>100 TUSD 繼續鎖在 Ethereum LockBox
        OP->>OP: 檢查錯誤、解除 pause 或修復條件
        OP->>OFF: 符合重試條件後 execute 同一 message 與有效證明
        Note over OFF,V: 重新走驗證、mint 與 callback 路徑<br/>只有 gas 問題才提高 callback gas
    end
```

`SUCCESS` 的 message 不可重播；目的鏈執行失敗不代表可以直接發送一筆相同業務的新跨鏈交易。先檢查 [CCIP Explorer](https://ccip.chain.link) 的錯誤，修復後重試原 message。Callback 的成功入帳事件與 CCIP execution status 都需要追蹤，銀行 reconciliation 狀態則由鏈外系統處理。

### 100 TUSD 成功轉帳後的餘額變化

假設沒有額外 token pool 費用；ETH CCIP fee 另計。

| 位置 | 變化 |
| --- | ---: |
| Ethereum — LoB i Source Vault | −100 TUSD |
| Ethereum — Shared Sender / LockRelease Pool | 最終淨變化 0 |
| Ethereum — ERC20LockBox | +100 TUSD |
| Ethereum — TUSD total supply | 不變 |
| Arbitrum — Shared Receiver | 最終淨變化 0 |
| Arbitrum — LoB i Destination Vault | +100 TUSD |
| Arbitrum — TUSD total supply | +100 TUSD |
| 其餘 LoB 的 Source / Destination Vault | 不變 |

## Contracts

### `LoBVault.sol`
- Holds the supported ERC20 token for one LoB.
- On source chain, allows only the authorized Sender to initiate token transfers from that vault (use a tightly scoped vault function rather than assuming ERC20 allowances).
- On destination chain, receives tokens from the shared Receiver.
- Has an admin role for initial funding and configuration.

### `SharedCCIPSender.sol`
- `sendToLoB(uint64 destinationChainSelector, uint8 lobId, uint256 amount, bytes32 transactionId)`.
- Map `lobId -> sourceVault` and `lobId -> authorized callers` (or roles).
- Validate authorized caller, supported LoB, destination chain, amount, and unique transaction ID.
- Move tokens from the authorized LoB vault, approve the CCIP Router for the transfer, and call `ccipSend` with token amount and ABI-encoded `(lobId, transactionId)`.
- Set the destination receiver to the shared Receiver contract, not a vault.
- Support fee payment using a documented CCIP-supported fee token or native gas token; implement fee estimation and explicit funding/fee handling.
- Emit `TransferInitiated(transactionId, lobId, amount, messageId)`.

### `SharedCCIPReceiver.sol`
- Extend Chainlink's `CCIPReceiver` and implement `_ccipReceive`.
- Validate source chain selector, source Sender contract, and expected token address.
- Decode `(lobId, transactionId)` and route the received tokens to `destinationVaults[lobId]`.
- Reject unknown LoBs, duplicate transaction IDs, and invalid source metadata.
- Emit `SettlementCompleted(transactionId, lobId, amount, messageId, destinationVault)` after successful transfer.
- Use admin-controlled vault mappings and a pause mechanism for application-level operations. Document how a failed CCIP execution is retried and the implications of pausing the callback.

## Security and invariants
- LoB1 cannot initiate transfers using LoB2 or LoB3 vault balances.
- A message for LoB1 can only settle into the configured destination LoB1 vault.
- Authenticate the CCIP source chain and sender; do not trust `lobId` alone.
- Only allow the configured token and authorized route.
- Protect against replay and duplicate business transaction IDs.
- Never put customer PII on-chain; `transactionId` should be opaque.
- Use OpenZeppelin `AccessControl`, `SafeERC20`, and `Pausable` as appropriate.
- Distinguish CCIP delivery/execution status from bank settlement and reconciliation status.

## Test scenarios
1. LoB1 -> LoB1 succeeds.
2. LoB2 -> LoB2 succeeds.
3. LoB3 -> LoB3 succeeds.
4. LoB1 caller tries to transfer from LoB2 vault: revert.
5. Unknown LoB ID: reject.
6. Unauthorized source Sender or wrong source chain: reject.
7. Duplicate `transactionId`: reject.
8. Wrong token: reject.
9. Insufficient vault balance or CCIP fee: revert cleanly.
10. Destination vault transfer failure: inspect CCIP failed execution and retry behavior.

## Implementation deliverables
- Solidity contracts and Foundry tests.
- Deployment/configuration scripts for Ethereum Sepolia and Arbitrum Sepolia.
- `.env.example` with RPC URLs, empty deployer/LoB private-key placeholders and admin addresses. Actual keys live only in the ignored local `.env`; no keystore or password is required. Resolve official addresses/selectors from chain config and deployed token/pool/endpoint/vault addresses from deployment JSON.
- End-to-end script that funds three source vaults, triggers three transfers, and prints CCIP message IDs and relevant events.
- README with setup, deployment order, execution commands, test results, and links to the CCIP Explorer.

## Scope notes
- This is an application-level multi-LoB routing PoC, not a production banking settlement system.
- Do not deploy or run Chainlink oracle nodes; use existing CCIP testnet infrastructure.
- Verify that the chosen token supports CCIP transfers on the Ethereum Sepolia -> Arbitrum Sepolia lane before implementing.
- Prefer simple, auditable contracts and a working end-to-end demo over unnecessary abstractions.
