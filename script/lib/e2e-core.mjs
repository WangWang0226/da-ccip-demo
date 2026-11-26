import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { openSync, closeSync, fsyncSync, writeFileSync, renameSync } from 'node:fs';
import { ethers } from 'ethers';

export const senderAbi = [
  'function token() view returns(address)', 'function router() view returns(address)',
  'function paused() view returns(bool)', 'function destinationChainSelector() view returns(uint64)',
  'function destinationReceiver() view returns(address)', 'function sourceVaults(uint8) view returns(address)',
  'function lobAdmins(uint8) view returns(address)', 'function usedTransactionIds(bytes32) view returns(bool)',
  'function messageIds(bytes32) view returns(bytes32)',
  'function estimateFee(uint64,uint8,uint256,bytes32) view returns(uint256)',
  'function sendToLoB(uint64,uint8,uint256,bytes32) payable returns(bytes32)',
  'event TransferInitiated(bytes32 indexed transactionId,uint8 indexed lobId,uint256 amount,bytes32 messageId)',
];
export const receiverAbi = [
  'function token() view returns(address)', 'function getRouter() view returns(address)',
  'function paused() view returns(bool)', 'function sourceChainSelector() view returns(uint64)',
  'function sourceSender() view returns(address)', 'function destinationVaults(uint8) view returns(address)',
  'function settledTransactionIds(bytes32) view returns(bool)', 'function processedMessages(bytes32) view returns(bool)',
  'event SettlementCompleted(bytes32 indexed transactionId,uint8 indexed lobId,uint256 amount,bytes32 messageId,address destinationVault)',
];
export const tokenAbi = ['function balanceOf(address) view returns(uint256)', 'function totalSupply() view returns(uint256)', 'function decimals() view returns(uint8)'];
export const vaultAbi = ['function token() view returns(address)', 'function lobId() view returns(uint8)', 'function isSource() view returns(bool)', 'function operator() view returns(address)', 'function paused() view returns(bool)'];
export const offRampAbi = [
  'function typeAndVersion() view returns(string)', 'function getExecutionState(bytes32) view returns(uint8)',
  'function getSourceChainConfig(uint64) view returns(tuple(address router,bool isEnabled,bytes[] onRamps,address[] defaultCCVs,address[] laneMandatedCCVs))',
  'event ExecutionStateChanged(uint64 indexed sourceChainSelector,uint64 indexed messageNumber,bytes32 indexed messageId,uint8 state,bytes returnData)',
];
export const sameAddress = (a, b) => a?.toLowerCase() === b?.toLowerCase();
export const requireAddress = (a, b, reason) => assert.ok(sameAddress(a, b), reason);

export function amountInUnits(value) {
  assert.match(value, /^(?:0|[1-9]\d*)(?:\.\d{1,18})?$/, 'Amount must be a positive decimal with at most 18 decimal places');
  const amount = ethers.utils.parseUnits(value, 18);
  assert.ok(amount.gt(0), 'Amount must be positive');
  return amount.toString();
}

export function newRun(runId, amount, context, before) {
  return { schema: 1, runId, amount, context, before, createdAt: new Date().toISOString(), status: 'prepared',
    transfers: [1, 2, 3].map(lobId => ({ lobId, transactionId: ethers.utils.hexlify(randomBytes(32)), status: 'prepared' })) };
}

export function validateResume(run, runId, amount, context, destinationSelector = '3478487238524512106') {
  assert.equal(run.schema, 1, 'Unsupported journal schema');
  assert.equal(run.runId, runId, 'Run ID differs');
  assert.equal(run.amount, amount, 'Amount differs from existing run');
  assert.deepEqual(run.context, context, 'Deployment or LoB addresses differ from existing run');
  assert.deepEqual(run.transfers.map(t => t.lobId), [1, 2, 3], 'Invalid LoB journal');
  assert.equal(new Set(run.transfers.map(t => t.transactionId)).size, 3, 'Duplicate business IDs in journal');
  for (const t of run.transfers) {
    assert.match(t.transactionId, /^0x[0-9a-f]{64}$/i);
    assert.notEqual(t.transactionId, ethers.constants.HashZero, 'Zero business ID');
    if (t.sourceHash) {
      assert.ok(t.signedRawTransaction, 'Source hash has no durable signed payload');
      assert.equal(ethers.utils.keccak256(t.signedRawTransaction), t.sourceHash, 'Signed payload hash differs');
      const signed = ethers.utils.parseTransaction(t.signedRawTransaction);
      const data = new ethers.utils.Interface(senderAbi).encodeFunctionData('sendToLoB', [destinationSelector, t.lobId, amount, t.transactionId]);
      assertSignedTransaction(t.signedRawTransaction, { from: context.admins[t.lobId - 1], to: context.source.endpoint,
        chainId: context.sourceChainId, nonce: t.nonce, data, value: t.value, gasLimit: t.gasLimit, gasPrice: t.gasPrice });
      assert.equal(signed.nonce, t.nonce);
    }
  }
}

// A hash and the exact signed payload are durable before any RPC submission.
export function saveJournal(path, value) {
  const temporary = `${path}.${process.pid}.tmp`;
  const fd = openSync(temporary, 'wx', 0o600);
  try { writeFileSync(fd, `${JSON.stringify(value, null, 2)}\n`); fsyncSync(fd); }
  finally { closeSync(fd); }
  renameSync(temporary, path);
}

export function assertSignedTransaction(raw, expected) {
  const parsed = ethers.utils.parseTransaction(raw);
  requireAddress(parsed.from, expected.from, 'Signed transaction signer differs from LoB admin');
  requireAddress(parsed.to, expected.to, 'Signed destination differs');
  assert.equal(parsed.chainId, expected.chainId, 'Signed chain differs');
  assert.equal(parsed.nonce, expected.nonce, 'Signed nonce differs');
  assert.equal(parsed.data, expected.data, 'Signed calldata differs');
  assert.ok(parsed.value.eq(expected.value), 'Signed fee differs');
  assert.ok(parsed.gasLimit.eq(expected.gasLimit), 'Signed gas limit differs');
  assert.ok(parsed.gasPrice.eq(expected.gasPrice), 'Signed gas price differs');
  return parsed.hash;
}

export function matchInitiated(receipt, sender, transfer, amount) {
  assert.equal(receipt.status, 1, 'Source transaction reverted; do not silently send another business transfer');
  const abi = new ethers.utils.Interface(senderAbi);
  const logs = receipt.logs.filter(log => sameAddress(log.address, sender)).flatMap(log => {
    try { const parsed = abi.parseLog(log); return parsed.name === 'TransferInitiated' ? [parsed.args] : []; }
    catch { return []; }
  });
  const matches = logs.filter(e => e.transactionId === transfer.transactionId && Number(e.lobId) === transfer.lobId);
  assert.equal(matches.length, 1, 'Expected one matching TransferInitiated event');
  assert.ok(matches[0].amount.eq(amount), 'Source amount differs');
  return matches[0].messageId;
}

export function assertSettlement(event, transfer, amount, vault) {
  assert.equal(event.transactionId, transfer.transactionId, 'Settlement business ID differs');
  assert.equal(Number(event.lobId), transfer.lobId, 'Settlement LoB differs');
  assert.equal(event.messageId, transfer.messageId, 'Settlement CCIP message differs');
  assert.ok(event.amount.eq(amount), 'Settlement token amount differs');
  requireAddress(event.destinationVault, vault, 'Settlement vault differs');
}

export function assertBalances(before, after, amount) {
  const delta = BigInt(amount);
  for (let i = 0; i < 3; ++i) {
    assert.equal(BigInt(after.source[i]), BigInt(before.source[i]) - delta, `Source LoB ${i + 1} balance mismatch`);
    assert.equal(BigInt(after.destination[i]), BigInt(before.destination[i]) + delta, `Destination LoB ${i + 1} balance mismatch`);
  }
  assert.equal(BigInt(after.lockBox), BigInt(before.lockBox) + delta * 3n, 'Canonical escrow mismatch');
  assert.equal(after.sourceSupply, before.sourceSupply, 'Canonical supply changed');
  assert.equal(BigInt(after.destinationSupply), BigInt(before.destinationSupply) + delta * 3n, 'Representation supply mismatch');
  assert.equal(after.senderBalance, before.senderBalance, 'Sender retained tokens');
  assert.equal(after.receiverBalance, before.receiverBalance, 'Receiver retained tokens');
}
