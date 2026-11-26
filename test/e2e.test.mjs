import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, statSync, rmSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ethers } from 'ethers';
import { amountInUnits, newRun, validateResume, saveJournal, senderAbi, assertSignedTransaction,
  matchInitiated, assertSettlement, assertBalances } from '../script/lib/e2e-core.mjs';

const address = '0x1111111111111111111111111111111111111111';
const vault = '0x2222222222222222222222222222222222222222';
const amount = amountInUnits('10');
const bn = ethers.BigNumber.from;
const context = { sourceChainId: 11155111, source: { endpoint: address }, admins: [address, address, address] };

test('amount parsing rejects zero, exponent, negatives and precision loss', () => {
  assert.equal(amountInUnits('10'), '10000000000000000000');
  assert.equal(amountInUnits('0.000000000000000001'), '1');
  for (const invalid of ['0', '-1', '1e18', 'NaN', '0.0000000000000000001']) assert.throws(() => amountInUnits(invalid));
});

test('resume preserves business IDs and rejects changed amounts, context and duplicate IDs', () => {
  const run = newRun('local-test', amount, context, {});
  validateResume(run, 'local-test', amount, context);
  const ids = run.transfers.map(t => t.transactionId);
  validateResume(run, 'local-test', amount, context);
  assert.deepEqual(run.transfers.map(t => t.transactionId), ids);
  assert.throws(() => validateResume(run, 'local-test', '1', context));
  assert.throws(() => validateResume(run, 'local-test', amount, { ...context, sourceChainId: 1 }));
  run.transfers[1].transactionId = run.transfers[0].transactionId;
  assert.throws(() => validateResume(run, 'local-test', amount, context));
});

test('journal atomically saves a signed payload with owner-only permissions', () => {
  const directory = mkdtempSync(join(tmpdir(), 'local-e2e-journal-'));
  try {
    const path = join(directory, 'run.json');
    const run = newRun('local-test', amount, context, {});
    saveJournal(path, run);
    run.transfers[0].status = 'signed';
    saveJournal(path, run);
    assert.equal(JSON.parse(readFileSync(path)).transfers[0].status, 'signed');
    assert.equal(statSync(path).mode & 0o777, 0o600);
    assert.deepEqual(readdirSync(directory), ['run.json']);
  } finally { rmSync(directory, { recursive: true, force: true }); }
});

test('signed transaction is bound to signer, chain, nonce, calldata, value and gas', async () => {
  const wallet = ethers.Wallet.createRandom();
  const expected = { from: wallet.address, to: address, chainId: 11155111, nonce: 2,
    data: '0x1234', value: bn(1), gasLimit: bn(100000), gasPrice: bn(100) };
  const { from, ...tx } = expected;
  const raw = await wallet.signTransaction(tx);
  assert.equal(assertSignedTransaction(raw, expected), ethers.utils.keccak256(raw));
  for (const change of [{ from: address }, { chainId: 1 }, { nonce: 3 }, { data: '0xabcd' }, { value: 2 }, { gasLimit: 1 }, { gasPrice: 1 }]) {
    assert.throws(() => assertSignedTransaction(raw, { ...expected, ...change }));
  }
});

test('resume refuses a different signed business transfer or inconsistent hash', async () => {
  const wallet = ethers.Wallet.createRandom();
  const c = { ...context, admins: [wallet.address, address, address] };
  const run = newRun('local-test', amount, c, {});
  const t = run.transfers[0];
  const data = new ethers.utils.Interface(senderAbi).encodeFunctionData('sendToLoB', ['3478487238524512106', 1, amount, t.transactionId]);
  t.signedRawTransaction = await wallet.signTransaction({ to: address, chainId: 11155111, nonce: 0, data, value: 1, gasLimit: 100000, gasPrice: 100 });
  Object.assign(t, { sourceHash: ethers.utils.keccak256(t.signedRawTransaction), nonce: 0, value: '1', gasLimit: '100000', gasPrice: '100' });
  validateResume(run, 'local-test', amount, c);
  t.transactionId = ethers.utils.hexlify(ethers.utils.randomBytes(32));
  assert.throws(() => validateResume(run, 'local-test', amount, c), /calldata/);
  t.sourceHash = ethers.constants.HashZero;
  assert.throws(() => validateResume(run, 'local-test', amount, c), /hash/);
});

test('source proof requires the real sender event and a successful receipt', () => {
  const t = newRun('local-test', amount, context, {}).transfers[0];
  const abi = new ethers.utils.Interface(senderAbi);
  const messageId = ethers.utils.hexlify(ethers.utils.randomBytes(32));
  const event = abi.encodeEventLog(abi.getEvent('TransferInitiated'), [t.transactionId, 1, amount, messageId]);
  const receipt = { status: 1, logs: [{ address, ...event }] };
  assert.equal(matchInitiated(receipt, address, t, amount), messageId);
  assert.throws(() => matchInitiated({ ...receipt, status: 0 }, address, t, amount));
  assert.throws(() => matchInitiated(receipt, vault, t, amount));
});

test('settlement proof rejects wrong business ID, LoB, message, amount or vault', () => {
  const t = { lobId: 1, transactionId: ethers.constants.HashZero, messageId: '0x1234' };
  const event = { ...t, amount: bn(amount), destinationVault: vault };
  assertSettlement(event, t, amount, vault);
  for (const change of [{ transactionId: '0x55' }, { lobId: 2 }, { messageId: '0x56' }, { amount: bn(1) }, { destinationVault: address }]) {
    assert.throws(() => assertSettlement({ ...event, ...change }, t, amount, vault));
  }
});

test('balance proof checks six vaults, escrow, supply and endpoint leftovers', () => {
  const before = { source: ['100', '100', '100'], destination: ['0', '0', '0'], lockBox: '0', sourceSupply: '1000', destinationSupply: '0', senderBalance: '0', receiverBalance: '0' };
  const after = { ...before, source: ['90', '90', '90'], destination: ['10', '10', '10'], lockBox: '30', destinationSupply: '30' };
  assertBalances(before, after, '10');
  assert.throws(() => assertBalances(before, { ...after, destination: ['10', '20', '0'] }, '10'));
  assert.throws(() => assertBalances(before, { ...after, lockBox: '0' }, '10'));
  assert.throws(() => assertBalances(before, { ...after, sourceSupply: '1030' }, '10'));
  assert.throws(() => assertBalances(before, { ...after, receiverBalance: '1' }, '10'));
});
