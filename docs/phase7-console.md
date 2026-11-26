# Phase 7: browser settlement console

The console runs from this directory as one Node service. It serves a buildless browser UI and signs transfers
using the three LoB private keys from local `.env`. No wallet extension, keystore or signing password is needed.
The DA deployer key is excluded from backend configuration and is never instantiated as a signer.

## Start locally

Use Node.js 22+, with phase 5 deployments and phase 6 funding/configuration already available:

```bash
cd da-ccip-demo
npm ci
chmod 600 .env
npm start
```

Open **http://127.0.0.1:3000**. In another local terminal, read the access code:

```bash
cat runs/demo-access-token
```

Enter that code in the login form. It authorizes a demo session; it is separate from wallet signing.
The service creates this ignored, mode-600 file on first start and reuses it on later starts. Alternatively,
set `DEMO_ACCESS_TOKEN` to a value of at least 24 characters. Access codes and private keys are never printed by
the server. Sessions expire after eight hours and are invalidated by server restart.

Startup checks both RPC chain IDs, all three signer addresses, token/pool registry mappings, endpoint routes,
vault tokens/operators, pause states and the active CCIP 2.0 OnRamp/OffRamp lane. A mismatch prevents startup.

The browser shows six vault balances, each LoB's source ETH balance, the selected admin address and transfer
history. Choose a LoB, enter TUSD, and select **Review transfer**. The confirmation shows the destination,
CCIP estimate, CCIP fee budget, source gas budget and total ETH budget. **Confirm & send** is the action that
authorizes an actual testnet transaction. Balances and transfer results refresh every ten seconds.

The CCIP budget includes 20% above the current fee quote; unused fee is refunded by the Sender. Source gas
uses a 30% gas-limit margin and a 20% gas-price margin. The server checks these approved limits again before
signing. A price increase outside the budget requires a new quote. Tiny Sepolia gas fees retain their full
precision in the confirmation rather than displaying as zero.

## Configuration

The existing RPCs, `LOB1_ADMIN` through `LOB3_ADMIN`, `LOB1_PRIVATE_KEY` through `LOB3_PRIVATE_KEY`, and deployment
JSONs are reused. Environment variables override `.env` for the web service.

| Variable | Default | Purpose |
| --- | --- | --- |
| `DEMO_HOST` | `127.0.0.1` | Listen interface |
| `DEMO_PORT` | `3000` | Listen port |
| `DEMO_PUBLIC_ORIGIN` | Local HTTP origin | Exact browser origin used for request checks |
| `DEMO_ACCESS_TOKEN` | Generated local file | Demo login access code; at least 24 characters |
| `DEMO_ALLOWED_LOBS` | `1,2,3` | LoBs the authenticated demo session may operate |
| `DEMO_MAX_TUSD` | `100` | Maximum TUSD per transfer |
| `E2E_MAX_CCIP_FEE_ETH` | `0.01` | Maximum CCIP fee budget; gas is separate |

Configuration only accepts the demo's fixed networks, tokens and shared endpoints. The API does not accept
private keys, arbitrary RPCs, transaction destinations, methods or calldata from the browser.

## Company demo computer

Run the Node service on the machine that holds the keys and can reach the RPCs. The company computer needs
only a browser and access to the service's HTTPS address. Put an HTTPS reverse proxy in front of the Node service
and set the exact external origin, without a trailing slash:

```bash
DEMO_PUBLIC_ORIGIN=https://demo.example.com npm start
```

The default listener can stay on loopback when the reverse proxy runs on the same machine. If the proxy is on
another host, bind a reachable private interface, for example `DEMO_HOST=0.0.0.0`, and restrict access to that proxy.
The proxy forwards the original request path, cookies and Origin header to the Node service. Keep it at the
domain root; the UI uses `/api/`. Remote operation requires an HTTPS public origin, and session cookies then
use `Secure`. Opening an unprotected HTTP listener on a LAN is intentionally refused.

All requests that mutate state check the exact Origin. Authenticated writes also require a session CSRF token.
Sessions authorize the configured LoB set independently of the browser's LoB selection. The UI shows all six
balances, but operations and transfer history are limited to the session's permitted LoBs. Login and API request
rates are bounded. Static files use an explicit allowlist; `.env`, journals and source files are not served.

## Transactions and recovery

Each quote is bound to the authenticated session, LoB, amount, opaque business ID and approved ETH limits.
Quotes expire after three minutes. One quote can create only one business transfer. A browser-generated request
UUID is persisted before submitting and serves as the idempotency key. Repeating the same request returns the
same transfer; changing the quote for an existing request is rejected.

Accepted transfers are saved in mode-600 files under ignored `runs/web/`. The exact offline-signed payload,
nonce and transaction hash are saved atomically before broadcasting. Each LoB's source transactions are queued
until the earlier source receipt is confirmed; other LoBs can progress independently. The global writer lock
is shared with phase 6, so stop the server before running the phase 6 runner, including its watch mode.

After a browser timeout, **Recover previous submission** retrieves or repeats the same request. It never
generates another business ID. Reloading restores the pending request from local storage. Only request IDs
are stored there; access codes, session secrets and keys are not. After server restart, log in again; accepted
requests remain on disk and recover using the same signed payload. An unaccepted quote from an old session
requires a new quote. Keep `runs/` when moving or restarting the demo backend.

| State | Meaning |
| --- | --- |
| Queued / Signed | Accepted or durably signed; submission is not yet confirmed |
| Source submitted | RPC knows the source transaction; waiting for its receipt |
| CCIP in progress | Source receipt and authentic Sender event verified; waiting for finality/delivery |
| Destination executed | OffRamp reports success; destination event proof is being collected |
| Settlement completed | Matching Receiver event and successful OffRamp event verified in the destination receipt |
| Execution failed | Retry the same CCIP message after fixing its cause; monitoring continues for manual recovery |
| Source failed / Not sent | Reverted source or approval rejected before signing; no automatic replacement transfer |
| Review required | Conflicting nonce, inconsistent saved payload or mismatched proof; operator reconciliation needed |

RPC outages preserve the original transfer and retry observation/submission of its identical payload. A settled
record stops progressing and cannot be replayed by repeated clicks. Public responses use a field allowlist and
exclude signed payloads and keys. RPC bodies and credential-bearing errors are not returned to the browser.

The activity list contains transfers created by this web service. Phase 6's earlier CLI transfers remain in
the [phase 6 verification record](phase6-e2e.md#live-validation-record). Balances always come from current on-chain
reads, including those earlier transfers. Exact whole-system balance reconciliation remains the phase 6 runner's
check; concurrent web transfers are verified per business ID, message ID, amount, signer and destination vault.

## Verification

```bash
npm test
npx playwright install chromium  # once, if the browser is not already installed
npm run test:ui
```

Backend tests cover replay/idempotency, signed-payload persistence before broadcast, lost RPC responses and
restart recovery, per-LoB nonce queues, approval expiry, fee limits, unauthorized LoBs, conflicting nonces,
wrong destination proofs, failed-message recovery, writer locking, login, CSRF and API response redaction.
Browser tests exercise all three LoBs, matching-vault isolation, confirmation, settlement links, reload,
logout, mobile layout, a delayed session check during login and recovery after a submission response is lost. These tests use generated test keys
and simulated RPCs; they do not broadcast testnet transactions.

With the real service running, the following check logs in, reads actual balances and obtains real quotes
for each LoB. It blocks transfer POSTs and never clicks **Confirm & send**:

```bash
npm run check:web:live
```

For another origin, set `DEMO_CHECK_ORIGIN`; if using a configured login token, supply the same
`DEMO_ACCESS_TOKEN` to the check. Its public results and desktop/mobile screenshots are saved under `runs/`.

On 2026-11-26, the real UI check passed against the deployed testnets: each source vault held 990 TUSD,
each destination vault held 10 TUSD, and all three 1-TUSD quotes returned a CCIP fee of approximately
0.000331252 ETH. This phase's automated verification has not submitted additional live transfers through
the browser; the three real cross-chain deliveries were completed in phase 6. A live browser acceptance
run requires confirming a new transfer for each LoB and observing its final result.

The [public read-only validation record](phase7-validation.json) records the actual block numbers, balances
and quote budgets. Local verification passed 38 Solidity tests, 26 Node tests and three browser scenarios.
