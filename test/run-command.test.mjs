import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';

test('command output redacts key representations across chunks and preserves exit status', () => {
  const key = `0x${'abcdef12'.repeat(8)}`;
  const script = `const key = process.env.DA_DEPLOYER_PRIVATE_KEY;
    process.stdout.write(key.slice(0, 17));
    setImmediate(() => {
      console.log(key.slice(17));
      console.error(key.slice(2).toUpperCase(), BigInt(key).toString());
      process.exitCode = 7;
    });`;
  const result = spawnSync(process.execPath, [new URL('../script/run-command.mjs', import.meta.url).pathname, process.execPath, '-e', script], {
    encoding: 'utf8', env: { PATH: process.env.PATH, DA_DEPLOYER_PRIVATE_KEY: key },
  });
  assert.equal(result.status, 7);
  assert.equal(result.stdout.trim(), '[REDACTED]');
  assert.equal(result.stderr.trim(), '[REDACTED] [REDACTED]');
});
