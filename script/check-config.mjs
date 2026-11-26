import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

const API = 'https://api.ccip.chain.link/v2';
const fields = {
  router: 'router', rmnProxy: 'rmn', tokenAdminRegistry: 'tokenAdminRegistry',
  registryModuleOwnerCustom: 'registryModule',
};

export function checkChain(local, body) {
  assert.equal(String(body.chain.chainId), String(local.chainId), 'API chain ID differs');
  assert.equal(body.chain.environment, 'testnet', 'expected testnet');
  for (const [key, apiKey] of Object.entries(fields)) {
    const active = (body.chainConfig[apiKey] ?? []).filter(entry => entry.isActive === true);
    assert.equal(active.length, 1, `expected one active ${apiKey}; inspect the API before deployment`);
    assert.match(active[0].address, /^0x[0-9a-fA-F]{40}$/, `invalid ${apiKey} address`);
    assert.equal(local[key].toLowerCase(), active[0].address.toLowerCase(), `${key} differs from official API`);
  }
}

export async function main() {
  const config = JSON.parse(await readFile(new URL('../config/chains.json', import.meta.url), 'utf8'));
  for (const [name, local] of Object.entries(config)) {
    assert.equal(typeof local.chainSelector, 'string', 'selectors must be strings to preserve uint64 precision');
    const response = await fetch(`${API}/chains/${local.chainSelector}`, { signal: AbortSignal.timeout(30_000) });
    assert.ok(response.ok, `CCIP API returned HTTP ${response.status} for ${name}`);
    checkChain(local, await response.json());
    console.log(`Verified official CCIP config: ${name} (${local.chainSelector})`);
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main().catch(error => { console.error(error.message); process.exitCode = 1; });
}
