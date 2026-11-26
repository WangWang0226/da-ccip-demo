理解如下：建立一個可獨立成 repo 的 `da-ccip-demo`，使用自有 `Toronto USD (TUSD)`，從 Ethereum Sepolia 經 Chainlink CCIP 單向轉到 Arbitrum Sepolia，並保留三個 LoB 的共享 Sender/Receiver 與獨立 Vault 架構。最終會包含實際部署與前端展示，但分階段逐一完成、每階段先驗收再繼續。

## 整體架構

```text
Ethereum Sepolia
LoB Wallet 1 ─→ SharedCCIPSender ─→ LoB1 Source Vault ─┐
LoB Wallet 2 ─→ SharedCCIPSender ─→ LoB2 Source Vault ─┼→ CCIP Router
LoB Wallet 3 ─→ SharedCCIPSender ─→ LoB3 Source Vault ─┘
                          │
              TUSD Lock/Release Pool
                    + ERC20LockBox
                          │
                     Chainlink CCIP
                          │
                   Burn/Mint Pool
                          │
Arbitrum Sepolia          ▼
                  SharedCCIPReceiver
                    ├→ LoB1 Destination Vault
                    ├→ LoB2 Destination Vault
                    └→ LoB3 Destination Vault
```

核心設定：

- Token name：`Toronto USD`
- Symbol：`TUSD`
- Decimals：18
- Max supply：不限
- 初始測試供給：1,000,000 TUSD
- Source：Ethereum Sepolia
- Destination：Arbitrum Sepolia
- CCIP fee：原生 ETH
- `transactionId`：所有 LoB 全域唯一
- 簽署：本機 `.env` 的 `DA_DEPLOYER_PRIVATE_KEY` 與 `LOB1_PRIVATE_KEY`～`LOB3_PRIVATE_KEY`；不再使用 keystore
- RPC 變數：
  - `ETHEREUM_SEPOLIA_RPC_URL`
  - `ARBITRUM_SEPOLIA_RPC_URL`
- `da-ccip-demo` 不依賴父目錄檔案，可獨立搬成 git repo

## 分階段實作計畫

### 第一階段：建立獨立 Foundry 專案骨架

建立 `da-ccip-demo` 自己的：

- `foundry.toml`
- `package.json`
- dependencies/remappings
- `.gitignore`
- `.env.example`
- 基本目錄結構
- build、format、test 指令
- 獨立 README 骨架

驗收標準：從 `da-ccip-demo` 目錄單獨執行安裝與 `forge build` 成功，不依賴父專案相對路徑。

### 第二階段：TUSD 與 CCIP token pools

實作或移植所需的獨立 primitives：

- Ethereum Sepolia 的標準 TUSD
- Arbitrum Sepolia 的 burn/mint TUSD
- Ethereum Sepolia：
  - `ERC20LockBox`
  - `LockReleaseTokenPool`
- Arbitrum Sepolia：
  - `BurnMintTokenPool`
- Token admin 註冊
- Pool 設定與啟用
- 雙邊 lane configuration
- 所需 token role 授權

會沿用 `docs-cct-foundry` 已驗證的合約與 script 設計，但讓 demo 自己持有所需程式碼。

驗收標準：本地測試證明 TUSD 權限、lock/release 與 burn/mint 關係正確。

### 第三階段：Multi-LoB 應用合約

實作：

- `LoBVault.sol`
- `SharedCCIPSender.sol`
- `SharedCCIPReceiver.sol`

安全規則包括：

- 每個 LoB 有自己的 admin 與 source/destination vault。
- LoB wallet 只能動用自己 LoB 的 source vault。
- Sender 僅允許設定好的 destination chain、Receiver 和 token。
- Receiver 驗證 source selector、source Sender 與 token。
- `transactionId` 不得重複。
- LoB1 訊息只能進入 LoB1 destination vault。
- 支援 pause。
- 使用 `AccessControl`、`SafeERC20` 和 `Pausable`。
- CCIP 執行成功與銀行業務 reconciliation 狀態明確分開。

驗收標準：完成需求列出的十項 Foundry 測試，包括未授權、錯誤 token、重複 ID、餘額或 fee 不足等失敗情境。

### 第四階段：完整部署與設定 scripts

提供可重複、分步執行的 scripts：

1. 部署兩條鏈的 TUSD。
2. 部署 LockBox 與兩側 pools。
3. 註冊 token admin。
4. 將 pools 設為 TokenAdminRegistry 中的 active pool。
5. 設定雙邊 CCIP lane。
6. 部署六個 Vault、Shared Sender 與 Shared Receiver。
7. 設定 LoB wallet、vault mappings 與可信任的遠端端點。
8. 鑄造並分配 TUSD 到三個 source vault。
9. 執行部署後驗證。
10. 將部署地址寫入 demo 自己的 deployment JSON。

scripts 會從 Chainlink chain configuration 或經確認的設定檔讀取 Router、RMN Proxy、TokenAdminRegistry、selectors 等資料，不在 Solidity 中散落未驗證地址。

驗收標準：所有 scripts 可先 dry-run，再從 `.env` 讀取 deployer 私鑰實際 broadcast，重跑時盡量保持 idempotent。

### 第五階段：實際測試網部署

已於 2026-11-15 完成實際部署、設定與鏈上驗收。兩條鏈的 13 個合約均完成 explorer 原始碼驗證，三個 source vault 各有 1,000 TUSD，三個 destination vault 各為 0。地址、交易紀錄與首次 gas 估算失敗的修復記錄見 [第五階段部署紀錄](docs/phase5-deployment.md)。

本階段使用的設定：

- Ethereum Sepolia RPC 的有效 Alchemy key
- `DA_DEPLOYER_PRIVATE_KEY` 與三個 `LOB*_PRIVATE_KEY`
- 私鑰推導地址與已設定管理地址一致
- 足夠的 Sepolia ETH 與 Arbitrum Sepolia ETH
- 如需合約驗證，再提供 Etherscan/Arbiscan API key

依部署順序逐步執行，每一步都讀回鏈上狀態確認，不把「broadcast 成功」當作最終部署確認。

驗收標準：三個 source vault 均有 TUSD，所有合約設定和角色經鏈上讀取驗證正確。

### 第六階段：端到端跨鏈腳本

已完成。2026-11-26 已使用各 LoB 的 `.env` 私鑰實際發送三筆各 10 TUSD 的 Ethereum Sepolia → Arbitrum Sepolia 轉帳；三筆 CCIP SUCCESS、目的鏈 `SettlementCompleted` 事件與餘額核對均通過。三個來源 vault 各由 1,000 降為 990 TUSD，目的 vault 各由 0 增為 10 TUSD；LockBox 與目的鏈 supply 均增加 30 TUSD，來源 supply 不變，Sender／Receiver 無 token 殘留。交易連結與驗證紀錄見 [E2E guide](docs/phase6-e2e.md) 及 [公開驗證資料](docs/phase6-validation.json)。

建立 E2E script，依次替三個 LoB：

- 產生 opaque `transactionId`
- 查詢 CCIP fee
- 發起跨鏈轉帳
- 印出 transaction hash、CCIP message ID 和事件
- 輪詢訊息狀態
- 確認 Arbitrum Sepolia `SettlementCompleted`
- 顯示轉帳前後六個 vault 的餘額

驗收標準：LoB1、LoB2、LoB3 各完成一次 Ethereum Sepolia → Arbitrum Sepolia 轉帳。

### 第七階段：簡單前端與後端代簽

前後端已實作。隔離的 Chromium 測試已完成三個 LoB 的轉帳、匹配 vault 餘額更新、手機版面與提交回應遺失後的恢復；真實測試鏈的啟動預檢、六個 vault 餘額與三個 LoB fee quote 均已驗證。本階段尚未透過新前端新增真實跨鏈轉帳，因此仍保留最後的 live browser 轉帳驗收。啟動及公司電腦 HTTPS 連線方式見 [第七階段操作文件](docs/phase7-console.md)。

公司 demo 電腦只需要瀏覽器，不安裝 MetaMask，也不透過 Connect Wallet 簽署。由可存取 RPC、持有三個 LoB 私鑰 的後端提供 API；前端可以從另一台電腦連線。維持六個 LoB Vault、Shared Sender/Receiver 與現有合約權限設計。

#### 前端操作

- 在已授權的 demo session 中選擇 LoB 1/2/3，顯示對應的 `LOB1_ADMIN` / `LOB2_ADMIN` / `LOB3_ADMIN` 公開地址。
- 輸入 TUSD 數量，取得後端估算的 CCIP fee 與該 LoB 的 source vault 餘額。
- 確認 LoB、數量、目的鏈與 fee 後提交轉帳，由後端使用選定 LoB 的 admin 帳戶簽署。
- 顯示 source transaction hash、CCIP message ID、目的鏈交易與 explorer 連結。
- 分別呈現 Source submitted、CCIP in progress、Destination executed，以及 Settlement completed / execution failed；另保留銀行 reconciliation 狀態的責任邊界。
- 同時顯示三個 LoB 在兩條鏈上的 vault 餘額，定期更新並在成功入帳後刷新。

LoB 下拉選單是 demo 身份切換，不是使用者擁有該私鑰的證明。後端本身是三個 LoB 的受信任操作代理；它必須檢查 demo session 是否有權使用選定 LoB，不能將單純的 `lobId` 視為授權。Demo 可允許同一個受控 session 切換三個 LoB。

#### 後端簽署與金鑰管理

- 後端從本機 `.env` 載入 `LOB1_PRIVATE_KEY` / `LOB2_PRIVATE_KEY` / `LOB3_PRIVATE_KEY`，不需 keystore 或解鎖密碼。`.env` 不提交 git，檔案權限設為 600。
- 啟動時核對每個 signer 地址與對應 `LOB*_ADMIN` 及鏈上 Sender 的授權地址一致；簽署在後端程序記憶體內完成。
- 私鑰不經前端傳入或回傳，不進入瀏覽器 bundle、API response、命令列參數或 logs。
- 業務轉帳只使用選定 LoB 的 signer；後端業務 API 不載入 DA deployer 的管理簽署權限。
- 三個 LoB signer 都需要 Ethereum Sepolia ETH，以支付 source transaction gas 與 CCIP fee；token 仍從各自的 source vault 扣款。

#### API 與交易處理

- 提供 balances、fee quote、建立轉帳、查詢轉帳狀態的 API。後端固定允許的 source/destination、TUSD、Sender/Receiver 地址與呼叫方法，不接受瀏覽器提供任意 signer、RPC、calldata 或 shell command。
- 寫入 API 檢查 demo session 的 LoB 權限、數量、餘額及 fee 上限，限制請求速率；若使用 cookie session，加入 CSRF 防護。跨電腦連線使用 HTTPS 與受控存取，不公開無驗證的代簽入口。
- 後端產生全域唯一且不含 PII 的 `transactionId`，保存 LoB、數量、source tx hash、message ID 與目的鏈結果。
- 每個 signer 的 nonce 排程與送出流程序列化；重複點擊、HTTP timeout 或程序重啟後，依持久化的請求 ID／業務 ID 與鏈上紀錄接續查詢，不自動發起另一筆業務轉帳。
- 追蹤來源 receipt、CCIP 執行狀態與目的鏈 `SettlementCompleted`，辨識暫停、執行失敗與重試。目的鏈失敗時沿用原 message 的 CCIP 重試流程，不以新交易取代。

驗收標準：公司電腦無錢包擴充套件，仍能從受控頁面切換三個 LoB，各完成一次轉帳；鏈上 source transaction sender 必須等於對應 `LOB*_ADMIN`，且只有匹配的兩個 vault 餘額改變。未授權 session、重複提交與跨 LoB 越權請求遭拒；前端及日誌不含金鑰或密碼。

## 建議的逐步順序

目前階段 1–6 已完成；階段 7 已完成實作與本地／真實鏈唯讀驗證，待最後的真實前端轉帳驗收。操作方式與驗證範圍以 [README.md](README.md) 為準。

階段 3 包含三個 LoB 的權限隔離、共享 Sender/Receiver、全域 business ID、防重播、pause，以及目的端失敗回滾後的重試測試。
階段 4 包含兩鏈部署、註冊、lane wiring、應用路由、初始注資、官方 config 比對與唯讀鏈上驗證。
本地測試使用 mock Router；第五階段完成公開測試鏈部署與設定，第六階段已完成三個 LoB 的真實 CCIP delivery 與餘額驗證。
