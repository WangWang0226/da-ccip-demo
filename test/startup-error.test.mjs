import { test } from 'node:test';
import assert from 'node:assert/strict';
import { startupError } from '../server/startup-error.mjs';

test('startup identifies the failing stage and safe signing/configuration errors', () => {
  assert.match(startupError(new Error('LOB1_PRIVATE_KEY signer differs from LOB1_ADMIN'), 'LoB signing keys'), /LoB signing keys: LOB1_PRIVATE_KEY signer differs from LOB1_ADMIN/);
  assert.match(startupError(new Error('E2E runner or demo server is already active'), 'writer lock'), /writer lock: E2E runner or demo server is already active/);
});

test('provider bodies and unknown errors cannot disclose credentials', () => {
  for (const code of ['SERVER_ERROR', 'UNEXPECTED']) {
    const error = Object.assign(new Error('secret-key https://rpc.invalid/private-api-key'), { code });
    const output = startupError(error, 'RPC and on-chain preflight');
    assert.ok(!output.includes('secret-key')); assert.ok(!output.includes('private-api-key'));
    assert.match(output, /RPC and on-chain preflight/);
  }
});
