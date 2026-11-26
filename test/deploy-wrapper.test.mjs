import { test } from 'node:test';
import assert from 'node:assert/strict';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';

const address = '0x1111111111111111111111111111111111111111';

// These fixtures replace every external executable; no network or transaction is used.
function run(args, extraEnv = {}) {
  const root = mkdtempSync(join(tmpdir(), 'local-deploy-wrapper-'));
  try {
    mkdirSync(join(root, 'script'));
    mkdirSync(join(root, 'bin'));
    copyFileSync(new URL('../script/deploy.sh', import.meta.url), join(root, 'script/deploy.sh'));
    writeFileSync(join(root, '.env'), [
      'ETHEREUM_SEPOLIA_RPC_URL=https://source.invalid',
      'ARBITRUM_SEPOLIA_RPC_URL=https://destination.invalid',
      'DA_DEPLOYER_PRIVATE_KEY=local-test-private-key', `DA_DEPLOYER=${address}`,
      'VERIFY_CONTRACTS=0', 'ETHERSCAN_API_KEY=local-test-key', '',
    ].join('\n'));
    writeFileSync(join(root, 'bin/cast'), '#!/bin/bash\nif [[ "$1" == chain-id ]]; then echo 11155111; else echo "${TEST_SIGNER}"; fi\n', { mode: 0o700 });
    writeFileSync(join(root, 'bin/node'), '#!/bin/bash\nif [[ "$1" == script/signer-address.mjs ]]; then\n if [[ "$TEST_SIGNER" != "$DA_DEPLOYER" ]]; then echo "signer differs" >&2; exit 1; fi\n echo "$TEST_SIGNER"\nelif [[ "$1" == script/run-command.mjs ]]; then\n shift\n exec "$@"\nfi\n', { mode: 0o700 });
    writeFileSync(join(root, 'bin/forge'), '#!/bin/bash\nprintf "%s\\n" "$@" > "$ARG_CAPTURE"\n', { mode: 0o700 });
    const capture = join(root, 'args');
    const result = spawnSync('/bin/bash', ['script/deploy.sh', ...args], {
      cwd: root, encoding: 'utf8',
      env: { PATH: `${join(root, 'bin')}:/usr/bin:/bin`, ARG_CAPTURE: capture, TEST_SIGNER: address, ...extraEnv },
    });
    return { ...result, args: existsSync(capture) ? readFileSync(capture, 'utf8').trim().split('\n') : [] };
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

test('dry-run sets sender without broadcasting or passing keys in arguments', () => {
  const result = run(['deploy', 'source']);
  assert.equal(result.status, 0, result.stderr);
  assert.ok(result.args.includes('--sender'));
  assert.ok(!result.args.includes('--account'));
  assert.ok(!result.args.includes('--broadcast'));
  assert.ok(!result.args.includes('--private-key'));
  assert.ok(!result.args.join(' ').includes('local-test-private-key'));
});

test('broadcast checks the signer and accepts an explicit explorer verification override', () => {
  const result = run(['deploy', 'source', '--broadcast'], { VERIFY_CONTRACTS: '1' });
  assert.equal(result.status, 0, result.stderr);
  for (const flag of ['--broadcast', '--slow', '--skip-simulation', '--verify']) assert.ok(result.args.includes(flag));
  assert.ok(!result.args.includes('--account'));
  assert.ok(!result.args.includes('--private-key'));
});

test('mismatched private-key address prevents any forge invocation', () => {
  const result = run(['deploy', 'source', '--broadcast'], { TEST_SIGNER: '0x2222222222222222222222222222222222222222' });
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /signer differs/);
  assert.deepEqual(result.args, []);
});

test('on-chain verification is read-only and registration does not trigger explorer verification', () => {
  const verify = run(['verify', 'source']);
  assert.equal(verify.status, 0, verify.stderr);
  assert.ok(!verify.args.includes('--account'));
  assert.ok(!verify.args.includes('--broadcast'));
  const register = run(['register', 'source', '--broadcast'], { VERIFY_CONTRACTS: '1' });
  assert.equal(register.status, 0, register.stderr);
  assert.ok(!register.args.includes('--verify'));
});
