import assert from 'node:assert/strict';
import { ethers } from 'ethers';
import { readFileSync, existsSync, mkdirSync, openSync, closeSync, writeFileSync, unlinkSync } from 'node:fs';
import { hostname } from 'node:os';
import { join } from 'node:path';
import { amountInUnits, newRun, validateResume, saveJournal, sameAddress, requireAddress,
  senderAbi, receiverAbi, tokenAbi, vaultAbi, offRampAbi, assertSignedTransaction,
  matchInitiated, assertSettlement, assertBalances } from './lib/e2e-core.mjs';
import { walletFor } from './lib/signers.mjs';

const env = process.env;
const options = { run: 'phase6', amount: '10', timeout: 3600, poll: 30, broadcast: false, watch: false, checkSigners: false };
for (let i = 2; i < process.argv.length; ++i) {
  const flag = process.argv[i];
  if (flag === '--broadcast') options.broadcast = true;
  else if (flag === '--watch') options.watch = true;
  else if (flag === '--check-signers') options.checkSigners = true;
  else if (['--run', '--amount', '--timeout', '--poll'].includes(flag)) {
    const key = flag.slice(2); const value = process.argv[++i];
    assert.ok(value, `Missing ${flag} value`);
    options[key] = ['timeout', 'poll'].includes(key) ? Number(value) : value;
  } else throw new Error('Use --run NAME --amount TUSD [--broadcast] [--watch] [--timeout SECONDS] [--poll SECONDS]');
}
assert.match(options.run, /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,79}$/, 'Invalid run name');
assert.ok(Number.isInteger(options.timeout) && options.timeout >= 0 && options.timeout <= 86400, 'Invalid timeout');
assert.ok(Number.isInteger(options.poll) && options.poll >= 5 && options.poll <= 60, 'Poll must be 5–60 seconds');
const amount = amountInUnits(options.amount);
const read = path => JSON.parse(readFileSync(path, 'utf8'));
const cfg = read('config/chains.json');
const source = read('deployments/ethereum-sepolia.json');
const destination = read('deployments/arbitrum-sepolia.json');
const sourceProvider = new ethers.providers.StaticJsonRpcProvider(env.ETHEREUM_SEPOLIA_RPC_URL, 11155111);
const destinationProvider = new ethers.providers.StaticJsonRpcProvider(env.ARBITRUM_SEPOLIA_RPC_URL, 421614);
const sender = new ethers.Contract(source.endpoint, senderAbi, sourceProvider);
const receiver = new ethers.Contract(destination.endpoint, receiverAbi, destinationProvider);
const sourceToken = new ethers.Contract(source.token, tokenAbi, sourceProvider);
const destToken = new ethers.Contract(destination.token, tokenAbi, destinationProvider);
const admins = [1, 2, 3].map(id => ethers.utils.getAddress(env[`LOB${id}_ADMIN`]));
const context = { sourceChainId: 11155111, destinationChainId: 421614, source, destination, admins };
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const runPath = `runs/${options.run}.json`;
let offRamp;
let run;
let lockPath;
const verifiedSigners = new Map();

function ensureSigner(id) {
  if (!verifiedSigners.has(id)) {
    const wallet = walletFor(`LOB${id}`, env);
    requireAddress(wallet.address, admins[id - 1], `LoB ${id} signer address mismatch`);
    verifiedSigners.set(id, wallet);
  }
  return verifiedSigners.get(id);
}

async function snapshot() {
  const sourceBlock = Number(await sourceProvider.send('eth_blockNumber', []));
  const destinationBlock = Number(await destinationProvider.send('eth_blockNumber', []));
  const s = { blockTag: sourceBlock }; const d = { blockTag: destinationBlock };
  return { sourceBlock, destinationBlock,
    source: await Promise.all([1, 2, 3].map(async id => (await sourceToken.balanceOf(source[`vault${id}`], s)).toString())),
    destination: await Promise.all([1, 2, 3].map(async id => (await destToken.balanceOf(destination[`vault${id}`], d)).toString())),
    lockBox: (await sourceToken.balanceOf(source.lockBox, s)).toString(),
    sourceSupply: (await sourceToken.totalSupply(s)).toString(), destinationSupply: (await destToken.totalSupply(d)).toString(),
    senderBalance: (await sourceToken.balanceOf(source.endpoint, s)).toString(),
    receiverBalance: (await destToken.balanceOf(destination.endpoint, d)).toString() };
}

async function preflight() {
  assert.ok(env.ETHEREUM_SEPOLIA_RPC_URL && env.ARBITRUM_SEPOLIA_RPC_URL, 'Both RPC URLs are required');
  assert.equal(Number(await sourceProvider.send('eth_chainId', [])), 11155111, 'Wrong source RPC');
  assert.equal(Number(await destinationProvider.send('eth_chainId', [])), 421614, 'Wrong destination RPC');
  assert.equal(new Set(admins.map(a => a.toLowerCase())).size, 3, 'LoB admins must differ');
  requireAddress(await sender.token(), source.token, 'Source token mismatch');
  requireAddress(await receiver.token(), destination.token, 'Destination token mismatch');
  requireAddress(await sender.router(), cfg.ethereumSepolia.router, 'Source router mismatch');
  requireAddress(await receiver.getRouter(), cfg.arbitrumSepolia.router, 'Destination router mismatch');
  requireAddress(await sender.destinationReceiver(), destination.endpoint, 'Receiver route mismatch');
  requireAddress(await receiver.sourceSender(), source.endpoint, 'Sender route mismatch');
  assert.equal((await sender.destinationChainSelector()).toString(), cfg.arbitrumSepolia.chainSelector);
  assert.equal((await receiver.sourceChainSelector()).toString(), cfg.ethereumSepolia.chainSelector);
  assert.equal(await sender.paused(), false, 'Sender paused');
  assert.equal(await receiver.paused(), false, 'Receiver paused');
  assert.equal(await sourceToken.decimals(), 18); assert.equal(await destToken.decimals(), 18);
  for (const [deployment, config, provider] of [[source, cfg.ethereumSepolia, sourceProvider], [destination, cfg.arbitrumSepolia, destinationProvider]]) {
    const registry = new ethers.Contract(config.tokenAdminRegistry, ['function getPool(address) view returns(address)'], provider);
    requireAddress(await registry.getPool(deployment.token), deployment.tokenPool, 'Registry pool mismatch');
  }
  for (let id = 1; id <= 3; ++id) {
    requireAddress(await sender.lobAdmins(id), admins[id - 1], `LoB ${id} caller mismatch`);
    requireAddress(await sender.sourceVaults(id), source[`vault${id}`], `LoB ${id} source vault mismatch`);
    requireAddress(await receiver.destinationVaults(id), destination[`vault${id}`], `LoB ${id} destination vault mismatch`);
    for (const [deployment, provider, isSource] of [[source, sourceProvider, true], [destination, destinationProvider, false]]) {
      const vault = new ethers.Contract(deployment[`vault${id}`], vaultAbi, provider);
      assert.equal(Number(await vault.lobId()), id); assert.equal(await vault.isSource(), isSource);
      requireAddress(await vault.token(), deployment.token, 'Vault token mismatch');
      requireAddress(await vault.operator(), deployment.endpoint, 'Vault operator mismatch');
      assert.equal(await vault.paused(), false, `LoB ${id} vault paused`);
    }
  }
  const router = new ethers.Contract(cfg.ethereumSepolia.router, ['function getOnRamp(uint64) view returns(address)'], sourceProvider);
  const onRamp = await router.getOnRamp(cfg.arbitrumSepolia.chainSelector);
  const typeReader = new ethers.Contract(onRamp, ['function typeAndVersion() view returns(string)'], sourceProvider);
  assert.equal(await typeReader.typeAndVersion(), 'OnRamp 2.0.0', 'This runner requires a CCIP 2.0 lane');
  const destRouter = new ethers.Contract(cfg.arbitrumSepolia.router, ['function getOffRamps() view returns(tuple(uint64 sourceChainSelector,address offRamp)[])'], destinationProvider);
  const candidates = [];
  for (const item of await destRouter.getOffRamps()) {
    if (item.sourceChainSelector.toString() !== cfg.ethereumSepolia.chainSelector) continue;
    const candidate = new ethers.Contract(item.offRamp, offRampAbi, destinationProvider);
    if (await candidate.typeAndVersion() !== 'OffRamp 2.0.0') continue;
    const c = await candidate.getSourceChainConfig(cfg.ethereumSepolia.chainSelector);
    if (c.isEnabled && sameAddress(c.router, cfg.arbitrumSepolia.router) && c.onRamps.some(a => a.toLowerCase() === ethers.utils.defaultAbiCoder.encode(['address'], [onRamp]).toLowerCase())) candidates.push(candidate);
  }
  assert.equal(candidates.length, 1, 'Expected one enabled CCIP 2.0 OffRamp for the active OnRamp');
  offRamp = candidates[0];
  return { onRamp, offRamp: offRamp.address };
}

async function send(transfer) {
  const id = transfer.lobId;
  if (transfer.sourceHash) {
    const receipt = await sourceProvider.getTransactionReceipt(transfer.sourceHash);
    if (receipt) return recordSource(transfer, receipt);
  }
  assert.ok(!await sender.usedTransactionIds(transfer.transactionId), 'Business ID already used but no matching source receipt; inspect journal');
  if (!transfer.signedRawTransaction) {
    ensureSigner(id);
    const quote = await sender.estimateFee(cfg.arbitrumSepolia.chainSelector, id, amount, transfer.transactionId);
    const value = quote.mul(120).add(99).div(100);
    assert.ok(value.lte(ethers.utils.parseEther(env.E2E_MAX_CCIP_FEE_ETH || '0.01')), 'CCIP fee exceeds configured cap');
    assert.ok((await sourceToken.balanceOf(source[`vault${id}`])).gte(amount), `LoB ${id} insufficient vault TUSD`);
    const nonce = await sourceProvider.getTransactionCount(admins[id - 1], 'pending');
    assert.equal(nonce, await sourceProvider.getTransactionCount(admins[id - 1], 'latest'), 'LoB wallet has another pending transaction');
    const data = sender.interface.encodeFunctionData('sendToLoB', [cfg.arbitrumSepolia.chainSelector, id, amount, transfer.transactionId]);
    const estimate = await sourceProvider.estimateGas({ from: admins[id - 1], to: source.endpoint, data, value });
    const gasLimit = estimate.mul(130).add(99).div(100);
    const gasPrice = (await sourceProvider.getGasPrice()).mul(120).add(99).div(100);
    assert.ok((await sourceProvider.getBalance(admins[id - 1])).gte(value.add(gasLimit.mul(gasPrice))), `LoB ${id} insufficient native ETH`);
    console.log(`LoB ${id}: quote ${ethers.utils.formatEther(quote)} ETH; RPC gas ${estimate.toString()}`);
    const raw = await ensureSigner(id).signTransaction({
      to: source.endpoint, chainId: 11155111, nonce, data, value, gasLimit, gasPrice, type: 0,
    });
    transfer.sourceHash = assertSignedTransaction(raw, { from: admins[id - 1], to: source.endpoint, chainId: 11155111, nonce, data, value, gasLimit, gasPrice });
    Object.assign(transfer, { signedRawTransaction: raw, nonce, quotedFee: quote.toString(), value: value.toString(), gasLimit: gasLimit.toString(), gasPrice: gasPrice.toString(), status: 'signed' });
    saveJournal(runPath, run);
  }
  const known = await sourceProvider.getTransaction(transfer.sourceHash);
  if (!known) {
    assert.ok(await sourceProvider.getTransactionCount(admins[id - 1], 'latest') <= transfer.nonce, 'Signed nonce consumed by another transaction; manual reconciliation required');
    try { await sourceProvider.sendTransaction(transfer.signedRawTransaction); }
    catch {
      assert.ok(await sourceProvider.getTransaction(transfer.sourceHash), 'Broadcast outcome unresolved; resume this run, do not create a new transfer');
    }
  }
  transfer.status = 'source-submitted'; saveJournal(runPath, run);
  console.log(`LoB ${id}: source transaction https://sepolia.etherscan.io/tx/${transfer.sourceHash}`);
  const receipt = await sourceProvider.waitForTransaction(transfer.sourceHash, 1, 180000);
  assert.ok(receipt, 'Source receipt pending; resume this run');
  return recordSource(transfer, receipt);
}

function recordSource(transfer, receipt) {
  const messageId = matchInitiated(receipt, source.endpoint, transfer, amount);
  requireAddress(receipt.from, admins[transfer.lobId - 1], 'Wrong source transaction signer');
  Object.assign(transfer, { messageId, sourceBlock: receipt.blockNumber, status: transfer.destinationHash ? 'settled' : 'ccip-in-progress' });
  saveJournal(runPath, run);
  console.log(`LoB ${transfer.lobId}: TransferInitiated ${messageId}\nhttps://ccip.chain.link/msg/${messageId}`);
}

async function findSettlement(transfer) {
  if (!transfer.messageId) return false;
  const state = Number(await offRamp.getExecutionState(transfer.messageId));
  transfer.ccipState = state;
  if (state === 3) {
    transfer.status = 'execution-failed'; saveJournal(runPath, run);
    throw new Error(`LoB ${transfer.lobId} CCIP execution failed; inspect the same message in CCIP Explorer and retry via CCIP after fixing its cause`);
  }
  if (state !== 2) return false;
  assert.equal(await receiver.settledTransactionIds(transfer.transactionId), true, 'CCIP executed but business ID not settled');
  assert.equal(await receiver.processedMessages(transfer.messageId), true, 'CCIP executed but receiver message not processed');
  const latest = await destinationProvider.getBlockNumber();
  const filter = receiver.filters.SettlementCompleted(transfer.transactionId, transfer.lobId);
  let events = [];
  // Public RPCs limit eth_getLogs ranges. Cursor advances only after a successful read.
  let cursor = transfer.destinationScanFrom ?? run.before.destinationBlock;
  for (; cursor <= latest; cursor += 2000) {
    events.push(...await receiver.queryFilter(filter, cursor, Math.min(cursor + 1999, latest)));
    if (events.length) break;
  }
  transfer.destinationScanFrom = Math.min(cursor, latest + 1);
  if (!events.length) return false;
  assert.equal(events.length, 1, 'Multiple settlement events for one business ID');
  const event = events[0];
  assertSettlement(event.args, transfer, amount, destination[`vault${transfer.lobId}`]);
  const receipt = await destinationProvider.getTransactionReceipt(event.transactionHash);
  assert.ok(receipt && receipt.status === 1, 'Destination receipt is not successful');
  const execution = receipt.logs.filter(log => sameAddress(log.address, offRamp.address)).flatMap(log => {
    try { const decoded = offRamp.interface.parseLog(log); return decoded.name === 'ExecutionStateChanged' ? [decoded.args] : []; }
    catch { return []; }
  });
  assert.ok(execution.some(e => e.messageId === transfer.messageId && Number(e.state) === 2 && e.sourceChainSelector.toString() === cfg.ethereumSepolia.chainSelector), 'Destination receipt lacks matching CCIP SUCCESS event');
  Object.assign(transfer, { destinationHash: event.transactionHash, destinationBlock: event.blockNumber, status: 'settled', settledAmount: event.args.amount.toString(), destinationVault: event.args.destinationVault });
  console.log(`LoB ${transfer.lobId}: SettlementCompleted; https://sepolia.arbiscan.io/tx/${event.transactionHash}`);
  saveJournal(runPath, run);
  return true;
}

function takeLock() {
  mkdirSync('runs', { recursive: true, mode: 0o700 });
  lockPath = 'runs/e2e.lock';
  if (existsSync(lockPath)) {
    const owner = read(lockPath);
    assert.equal(owner.host, hostname(), 'Run locked on another host');
    let alive = true;
    try { process.kill(owner.pid, 0); } catch (e) { if (e.code === 'ESRCH') alive = false; else throw e; }
    assert.equal(alive, false, 'This run is already active');
    unlinkSync(lockPath);
  }
  const fd = openSync(lockPath, 'wx', 0o600);
  writeFileSync(fd, JSON.stringify({ pid: process.pid, host: hostname() })); closeSync(fd);
}

async function main() {
  if (options.checkSigners) {
    assert.ok(!options.broadcast, '--check-signers cannot be combined with --broadcast');
    for (let id = 1; id <= 3; ++id) { ensureSigner(id); console.log(`LoB ${id} private-key signer verified: ${admins[id - 1]}`); }
    return;
  }
  takeLock();
  const lane = await preflight();
  if (existsSync(runPath)) {
    run = read(runPath); validateResume(run, options.run, amount, context, cfg.arbitrumSepolia.chainSelector);
    assert.deepEqual(run.lane, lane, 'CCIP lane changed; inspect the journal before resuming');
  } else {
    assert.ok(!options.watch, 'No existing run to watch');
    const before = await snapshot();
    assert.ok(before.source.every(balance => BigInt(balance) >= BigInt(amount)), 'Fund source vaults using FundVaults before running E2E');
    run = newRun(options.run, amount, context, before); run.lane = lane;
    saveJournal(runPath, run);
  }
  console.table([1, 2, 3].map(id => ({ LoB: id, sourceBefore: ethers.utils.formatEther(run.before.source[id - 1]), destinationBefore: ethers.utils.formatEther(run.before.destination[id - 1]) })));
  if (run.status === 'complete') {
    assertBalances(run.before, run.after, amount);
    console.log(`Already complete at ${run.completedAt}; archived balance verification passed. No transactions sent.`);
    return;
  }
  if (!options.broadcast && !options.watch) {
    for (const t of run.transfers) if (!t.sourceHash) {
      const fee = await sender.estimateFee(cfg.arbitrumSepolia.chainSelector, t.lobId, amount, t.transactionId);
      console.log(`LoB ${t.lobId} fee quote: ${ethers.utils.formatEther(fee)} ETH`);
    }
    console.log(`NOT SENT (prepared ${runPath}); use --broadcast to sign/send, or --watch for an existing submitted run`);
    return;
  }
  if (options.watch) assert.ok(run.transfers.some(t => t.sourceHash), 'No submitted transaction to watch; use --broadcast after configuring the LoB private keys');
  for (const t of run.transfers) if (t.sourceHash && !t.messageId) {
    const receipt = await sourceProvider.getTransactionReceipt(t.sourceHash);
    if (receipt) recordSource(t, receipt);
  }
  if (options.broadcast) {
    // Check all required wallets before the first irreversible send.
    for (const t of run.transfers) if (!t.signedRawTransaction && !t.sourceHash) ensureSigner(t.lobId);
    for (const t of run.transfers) await send(t);
  }
  const deadline = Date.now() + options.timeout * 1000;
  do {
    for (const t of run.transfers) if (!t.destinationHash) await findSettlement(t);
    saveJournal(runPath, run);
    if (run.transfers.every(t => t.status === 'settled')) {
      run.after = await snapshot(); assertBalances(run.before, run.after, amount);
      run.status = 'complete'; run.completedAt = new Date().toISOString(); saveJournal(runPath, run);
      console.table([1, 2, 3].map(id => ({ LoB: id, sourceBefore: ethers.utils.formatEther(run.before.source[id - 1]), sourceAfter: ethers.utils.formatEther(run.after.source[id - 1]), destinationBefore: ethers.utils.formatEther(run.before.destination[id - 1]), destinationAfter: ethers.utils.formatEther(run.after.destination[id - 1]) })));
      console.log(`VERIFIED: three CCIP SUCCESS receipts, matching SettlementCompleted events and exact escrow/supply/vault deltas. Journal: ${runPath}`);
      return;
    }
    console.log(`Pending: ${run.transfers.map(t => `LoB${t.lobId}=${t.status}/CCIP:${t.ccipState ?? 'unknown'}`).join(', ')}`);
    if (Date.now() >= deadline) break;
    await sleep(options.poll * 1000);
  } while (Date.now() <= deadline);
  run.status = 'pending'; saveJournal(runPath, run);
  console.log(`PENDING: timeout is not failure. Resume with --run ${options.run} --watch.`); process.exitCode = 2;
}

main().catch(error => {
  let message = String(error.reason || error.message || error.code);
  for (const [key, value] of Object.entries(env)) if (/PASSWORD|PRIVATE|API_KEY|RPC_URL/.test(key) && value) message = message.split(value).join('[REDACTED]');
  console.error(`E2E stopped: ${message}. Keep this journal; do not start a new run to retry an unresolved transfer.`);
  process.exitCode = 1;
}).finally(() => {
  if (lockPath && existsSync(lockPath)) {
    const owner = read(lockPath);
    if (owner.pid === process.pid) unlinkSync(lockPath);
  }
});
