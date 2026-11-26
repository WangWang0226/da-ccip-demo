import { createServer } from 'node:http';
import { parseEnv } from 'node:util';
import { readFileSync, existsSync, writeFileSync, chmodSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { ChainNetwork } from './chain.mjs';
import { TransferStore, acquireWriterLock } from './store.mjs';
import { DemoService } from './service.mjs';
import { createApp } from './http.mjs';
import { startupError } from './startup-error.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const allowed = /^(ETHEREUM_SEPOLIA_RPC_URL|ARBITRUM_SEPOLIA_RPC_URL|LOB[123]_(ADMIN|PRIVATE_KEY)|E2E_MAX_CCIP_FEE_ETH|DEMO_(HOST|PORT|PUBLIC_ORIGIN|ACCESS_TOKEN|ALLOWED_LOBS|MAX_TUSD))$/;
// Filter before parsing. No deployer key is installed in the backend configuration.
const local = existsSync(`${root}/.env`) ? parseEnv(readFileSync(`${root}/.env`, 'utf8').split(/\r?\n/)
  .filter(line => allowed.test(/^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=/.exec(line)?.[1] || '')).join('\n')) : {};
const env = Object.fromEntries(Object.entries({ ...local, ...Object.fromEntries(Object.entries(process.env).filter(([key]) => allowed.test(key))) }));
const overrides = Object.keys(local).filter(key => /RPC_URL|LOB[123]_(ADMIN|PRIVATE_KEY)/.test(key)
  && process.env[key] !== undefined && process.env[key] !== local[key]);
if (overrides.length) console.warn(`Shell environment overrides .env for: ${overrides.join(', ')}. Unset those variables if you intend to use the file.`);
for (const key of Object.keys(process.env)) if (/PRIVATE_KEY|PASSWORD/.test(key) && !/^LOB[123]_PRIVATE_KEY$/.test(key)) delete process.env[key];

let unlock;
let stage = 'web configuration';
try {
  const host = env.DEMO_HOST || '127.0.0.1'; const port = Number(env.DEMO_PORT || 3000);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Invalid port');
  const origin = env.DEMO_PUBLIC_ORIGIN || `http://${host}:${port}`;
  const publicUrl = new URL(origin);
  if (publicUrl.origin !== origin || publicUrl.username || publicUrl.password) throw new Error('Use a canonical public origin');
  if (publicUrl.protocol !== 'https:' && !(publicUrl.protocol === 'http:' && ['127.0.0.1', 'localhost'].includes(publicUrl.hostname))) throw new Error('Remote access requires HTTPS');
  if (!['127.0.0.1', 'localhost'].includes(host) && publicUrl.protocol !== 'https:') throw new Error('Remote access requires an HTTPS public origin');
  const lobs = (env.DEMO_ALLOWED_LOBS || '1,2,3').split(',').map(Number);
  if (!lobs.length || lobs.some(id => ![1, 2, 3].includes(id)) || new Set(lobs).size !== lobs.length) throw new Error('Invalid allowed LoBs');
  stage = 'transfer journal';
  const store = new TransferStore(`${root}/runs/web`);
  stage = 'writer lock';
  unlock = acquireWriterLock(`${root}/runs/e2e.lock`);
  stage = 'demo access code';
  const tokenPath = `${root}/runs/demo-access-token`;
  let accessToken = env.DEMO_ACCESS_TOKEN;
  if (!accessToken) {
    if (!existsSync(tokenPath)) writeFileSync(tokenPath, randomBytes(32).toString('hex'), { mode: 0o600, flag: 'wx' });
    chmodSync(tokenPath, 0o600); accessToken = readFileSync(tokenPath, 'utf8').trim();
  }
  stage = 'LoB signing keys';
  const network = new ChainNetwork(env, root);
  stage = 'RPC and on-chain preflight';
  console.log('Checking RPC networks, LoB signers, vaults and CCIP lane…');
  await network.preflight();
  stage = 'demo session and transfer limits';
  const service = new DemoService({ network, store, maxAmount: env.DEMO_MAX_TUSD || '100' });
  const server = createServer(createApp({ service, accessToken, origin, allowedLoBs: lobs, publicDirectory: `${root}/web` }));
  server.requestTimeout = 30_000; server.headersTimeout = 15_000;
  server.on('error', () => { console.error('Unable to listen on the configured demo address.'); unlock?.(); process.exitCode = 1; });
  server.listen(port, host, () => {
    service.start(); console.log(`Settlement console: ${origin}`);
    console.log(env.DEMO_ACCESS_TOKEN ? 'Access code: configured through DEMO_ACCESS_TOKEN.' : 'Access code file: da-ccip-demo/runs/demo-access-token (read locally; do not share in logs).');
  });
  let stopping = false;
  const stop = async () => {
    if (stopping) return; stopping = true;
    server.close(); await service.stop(); unlock?.();
  };
  process.on('SIGINT', stop); process.on('SIGTERM', stop);
} catch (error) {
  unlock?.(); console.error(startupError(error, stage)); process.exitCode = 1;
}
