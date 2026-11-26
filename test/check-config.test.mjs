import { test } from 'node:test';
import assert from 'node:assert/strict';
import { checkChain } from '../script/check-config.mjs';

const address = '0x1111111111111111111111111111111111111111';
const local = { chainId: 11155111, router: address, rmnProxy: address, tokenAdminRegistry: address, registryModuleOwnerCustom: address };
const body = () => ({ chain: { chainId: '11155111', environment: 'testnet' }, chainConfig: Object.fromEntries(
  ['router', 'rmn', 'tokenAdminRegistry', 'registryModule'].map(key => [key, [{ address, isActive: true }]])
) });

test('accepts an exact active testnet configuration', () => checkChain(local, body()));
test('rejects address drift, missing active entries, ambiguous entries and wrong chain', () => {
  const drift = body(); drift.chainConfig.router[0].address = '0x2222222222222222222222222222222222222222';
  assert.throws(() => checkChain(local, drift), /differs/);
  const inactive = body(); inactive.chainConfig.rmn[0].isActive = false;
  assert.throws(() => checkChain(local, inactive), /one active/);
  const ambiguous = body(); ambiguous.chainConfig.router.push({ address, isActive: true });
  assert.throws(() => checkChain(local, ambiguous), /one active/);
  const wrong = body(); wrong.chain.chainId = '421614';
  assert.throws(() => checkChain(local, wrong), /chain ID/);
});
