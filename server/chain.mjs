import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { ethers } from 'ethers';
import { walletFor } from '../script/lib/signers.mjs';
import { senderAbi, receiverAbi, tokenAbi, vaultAbi, offRampAbi, sameAddress, requireAddress,
  assertSignedTransaction, matchInitiated, assertSettlement } from '../script/lib/e2e-core.mjs';
import { check, RequestError } from './errors.mjs';

const read = path => JSON.parse(readFileSync(path, 'utf8'));
const buffered = (value, percent) => value.mul(percent).add(99).div(100);
const eth = value => ethers.utils.formatEther(value);

export class ChainNetwork {
  constructor(env, root) {
    this.cfg = read(`${root}/config/chains.json`);
    this.s = read(`${root}/deployments/ethereum-sepolia.json`);
    this.d = read(`${root}/deployments/arbitrum-sepolia.json`);
    this.sp = new ethers.providers.StaticJsonRpcProvider({ url: env.ETHEREUM_SEPOLIA_RPC_URL, timeout: 20_000 }, 11155111);
    this.dp = new ethers.providers.StaticJsonRpcProvider({ url: env.ARBITRUM_SEPOLIA_RPC_URL, timeout: 20_000 }, 421614);
    this.sender = new ethers.Contract(this.s.endpoint, senderAbi, this.sp);
    this.receiver = new ethers.Contract(this.d.endpoint, receiverAbi, this.dp);
    this.st = new ethers.Contract(this.s.token, tokenAbi, this.sp);
    this.dt = new ethers.Contract(this.d.token, tokenAbi, this.dp);
    // Only LoB roles are instantiated; this service has no deployer signer.
    this.wallets = [1, 2, 3].map(id => walletFor(`LOB${id}`, env));
    this.admins = this.wallets.map(w => w.address);
    this.feeCap = ethers.utils.parseEther(env.E2E_MAX_CCIP_FEE_ETH || '0.01');
    this.balanceCache = null; this.balancePromise = null;
  }
  async preflight() {
    const [sId, dId, sDecimals, dDecimals] = await Promise.all([
      this.sp.send('eth_chainId', []), this.dp.send('eth_chainId', []), this.st.decimals(), this.dt.decimals(),
    ]);
    assert.equal(Number(sId), 11155111); assert.equal(Number(dId), 421614);
    assert.equal(sDecimals, 18); assert.equal(dDecimals, 18);
    assert.equal(new Set(this.admins.map(a => a.toLowerCase())).size, 3);
    await Promise.all([1, 2, 3].map(id => this.checkRoute(id)));
    await Promise.all([[this.s, this.cfg.ethereumSepolia, this.sp, true], [this.d, this.cfg.arbitrumSepolia, this.dp, false]].map(async ([deployment, cfg, provider, source]) => {
      const registry = new ethers.Contract(cfg.tokenAdminRegistry, ['function getPool(address) view returns(address)'], provider);
      requireAddress(await registry.getPool(deployment.token), deployment.tokenPool, 'Registry pool mismatch');
      await Promise.all([1, 2, 3].map(async id => {
        const vault = new ethers.Contract(deployment[`vault${id}`], vaultAbi, provider);
        const [token, lob, side, operator, paused] = await Promise.all([vault.token(), vault.lobId(), vault.isSource(), vault.operator(), vault.paused()]);
        requireAddress(token, deployment.token, 'Vault token mismatch');
        assert.equal(Number(lob), id); assert.equal(side, source);
        requireAddress(operator, deployment.endpoint, 'Vault operator mismatch'); assert.equal(paused, false);
      }));
    }));
    const router = new ethers.Contract(this.cfg.ethereumSepolia.router, ['function getOnRamp(uint64) view returns(address)'], this.sp);
    const onRamp = await router.getOnRamp(this.cfg.arbitrumSepolia.chainSelector);
    assert.equal(await new ethers.Contract(onRamp, ['function typeAndVersion() view returns(string)'], this.sp).typeAndVersion(), 'OnRamp 2.0.0');
    const destRouter = new ethers.Contract(this.cfg.arbitrumSepolia.router, ['function getOffRamps() view returns(tuple(uint64 sourceChainSelector,address offRamp)[])'], this.dp);
    const candidates = [];
    for (const item of await destRouter.getOffRamps()) {
      if (item.sourceChainSelector.toString() !== this.cfg.ethereumSepolia.chainSelector) continue;
      const candidate = new ethers.Contract(item.offRamp, offRampAbi, this.dp);
      if (await candidate.typeAndVersion() !== 'OffRamp 2.0.0') continue;
      const config = await candidate.getSourceChainConfig(this.cfg.ethereumSepolia.chainSelector);
      if (config.isEnabled && sameAddress(config.router, this.cfg.arbitrumSepolia.router)
        && config.onRamps.some(a => a.toLowerCase() === ethers.utils.defaultAbiCoder.encode(['address'], [onRamp]).toLowerCase())) candidates.push(candidate);
    }
    assert.equal(candidates.length, 1, 'Expected one active CCIP 2.0 lane');
    this.offRamp = candidates[0];
  }
  async checkRoute(id) {
    const [admin, vault, target, source, selector, sourceSelector, sToken, dToken, router, destRouter, paused, receiverPaused] = await Promise.all([
      this.sender.lobAdmins(id), this.sender.sourceVaults(id), this.sender.destinationReceiver(), this.receiver.sourceSender(),
      this.sender.destinationChainSelector(), this.receiver.sourceChainSelector(), this.sender.token(), this.receiver.token(),
      this.sender.router(), this.receiver.getRouter(), this.sender.paused(), this.receiver.paused(),
    ]);
    requireAddress(admin, this.admins[id - 1], 'LoB admin mismatch');
    requireAddress(vault, this.s[`vault${id}`], 'Source vault mismatch');
    requireAddress(target, this.d.endpoint, 'Destination route mismatch');
    requireAddress(source, this.s.endpoint, 'Source route mismatch');
    requireAddress(sToken, this.s.token, 'Source token mismatch'); requireAddress(dToken, this.d.token, 'Destination token mismatch');
    requireAddress(router, this.cfg.ethereumSepolia.router, 'Source router mismatch');
    requireAddress(destRouter, this.cfg.arbitrumSepolia.router, 'Destination router mismatch');
    assert.equal(selector.toString(), this.cfg.arbitrumSepolia.chainSelector);
    assert.equal(sourceSelector.toString(), this.cfg.ethereumSepolia.chainSelector);
    check(!paused && !receiverPaused, 409, 'A settlement endpoint is paused');
    const destVault = await this.receiver.destinationVaults(id);
    requireAddress(destVault, this.d[`vault${id}`], 'Destination vault mismatch');
    const [sourcePaused, destinationPaused] = await Promise.all([
      new ethers.Contract(vault, vaultAbi, this.sp).paused(), new ethers.Contract(destVault, vaultAbi, this.dp).paused(),
    ]);
    check(!sourcePaused, 409, 'This LoB source vault is paused');
    check(!destinationPaused, 409, 'This LoB destination vault is paused');
  }
  config() {
    return { token: 'TUSD', name: 'Toronto USD', source: { name: 'Ethereum Sepolia', chainId: 11155111, token: this.s.token, endpoint: this.s.endpoint },
      destination: { name: 'Arbitrum Sepolia', chainId: 421614, token: this.d.token, endpoint: this.d.endpoint },
      lobs: [1, 2, 3].map(id => ({ id, admin: this.admins[id - 1], sourceVault: this.s[`vault${id}`], destinationVault: this.d[`vault${id}`] })) };
  }
  async balances() {
    if (this.balanceCache && Date.now() - this.balanceCache.at < 5000) return this.balanceCache.data;
    if (this.balancePromise) return this.balancePromise;
    this.balancePromise = (async () => {
      const [sourceBlock, destinationBlock] = await Promise.all([this.sp.getBlockNumber(), this.dp.getBlockNumber()]);
      const lobs = await Promise.all([1, 2, 3].map(async id => {
        const [source, destination, native] = await Promise.all([
          this.st.balanceOf(this.s[`vault${id}`], { blockTag: sourceBlock }),
          this.dt.balanceOf(this.d[`vault${id}`], { blockTag: destinationBlock }),
          this.sp.getBalance(this.admins[id - 1], sourceBlock),
        ]);
        return { id, source: eth(source), destination: eth(destination), nativeEth: eth(native) };
      }));
      const data = { lobs, sourceBlock, destinationBlock, updatedAt: new Date().toISOString() };
      this.balanceCache = { at: Date.now(), data }; return data;
    })();
    try { return await this.balancePromise; } finally { this.balancePromise = null; }
  }
  data(record) {
    return this.sender.interface.encodeFunctionData('sendToLoB', [this.cfg.arbitrumSepolia.chainSelector, record.lobId, record.amountUnits, record.transactionId]);
  }
  async quote(lobId, amountUnits, transactionId) {
    await this.checkRoute(lobId);
    const [fee, balance, native, destinationStartBlock] = await Promise.all([
      this.sender.estimateFee(this.cfg.arbitrumSepolia.chainSelector, lobId, amountUnits, transactionId),
      this.st.balanceOf(this.s[`vault${lobId}`]), this.sp.getBalance(this.admins[lobId - 1]), this.dp.getBlockNumber(),
    ]);
    check(balance.gte(amountUnits), 409, 'This LoB source vault has insufficient TUSD');
    const feeBudget = buffered(fee, 120);
    check(feeBudget.lte(this.feeCap), 409, 'CCIP fee exceeds the configured cap');
    const data = this.data({ lobId, amountUnits, transactionId });
    const [estimate, price] = await Promise.all([
      this.sp.estimateGas({ from: this.admins[lobId - 1], to: this.s.endpoint, data, value: feeBudget }), this.sp.getGasPrice(),
    ]);
    const gasLimit = buffered(estimate, 130); const gasPrice = buffered(price, 120);
    const gas = gasLimit.mul(gasPrice); const total = feeBudget.add(gas);
    check(native.gte(total), 409, 'This LoB wallet needs more Ethereum Sepolia ETH for fee and gas');
    return { feeEth: eth(fee), maxFeeEth: eth(feeBudget), maxGasEth: eth(gas), maxTotalEth: eth(total),
      feeBudget: feeBudget.toString(), gasLimit: gasLimit.toString(), gasPrice: gasPrice.toString(),
      sourceBalance: eth(balance), destinationStartBlock };
  }
  async sign(record) {
    await this.checkRoute(record.lobId);
    const id = record.lobId; const data = this.data(record); const value = ethers.BigNumber.from(record.feeBudget);
    const [nonce, minedNonce, fee, price, balance, native, used] = await Promise.all([
      this.sp.getTransactionCount(this.admins[id - 1], 'pending'), this.sp.getTransactionCount(this.admins[id - 1], 'latest'),
      this.sender.estimateFee(this.cfg.arbitrumSepolia.chainSelector, id, record.amountUnits, record.transactionId),
      this.sp.getGasPrice(), this.st.balanceOf(this.s[`vault${id}`]), this.sp.getBalance(this.admins[id - 1]), this.sender.usedTransactionIds(record.transactionId),
    ]);
    check(nonce === minedNonce, 409, 'Not sent: this LoB wallet has another pending transaction.');
    check(!used, 409, 'Not sent: this business ID is already used.');
    check(fee.lte(value) && value.lte(this.feeCap), 409, 'Not sent: fee moved beyond the approved budget. Request a new quote.');
    check(price.lte(record.gasPrice), 409, 'Not sent: gas price moved beyond the approved budget. Request a new quote.');
    check(balance.gte(record.amountUnits), 409, 'Not sent: insufficient vault TUSD.');
    const gasLimit = ethers.BigNumber.from(record.gasLimit); const gasPrice = ethers.BigNumber.from(record.gasPrice);
    check(native.gte(value.add(gasLimit.mul(gasPrice))), 409, 'Not sent: insufficient wallet ETH.');
    const estimate = await this.sp.estimateGas({ from: this.admins[id - 1], to: this.s.endpoint, data, value });
    check(estimate.lte(gasLimit), 409, 'Not sent: gas usage exceeds the approved budget. Request a new quote.');
    check(record.expiresAt > Date.now(), 409, 'Not sent: approval expired; request a new quote.');
    const raw = await this.wallets[id - 1].signTransaction({ to: this.s.endpoint, chainId: 11155111, nonce, data, value, gasLimit, gasPrice, type: 0 });
    return { signedRawTransaction: raw, sourceHash: assertSignedTransaction(raw, { from: this.admins[id - 1], to: this.s.endpoint, chainId: 11155111, nonce, data, value, gasLimit, gasPrice }), nonce };
  }
  validateSigned(record) {
    try {
      const hash = assertSignedTransaction(record.signedRawTransaction, { from: this.admins[record.lobId - 1], to: this.s.endpoint,
        chainId: 11155111, nonce: record.nonce, data: this.data(record), value: record.feeBudget, gasLimit: record.gasLimit, gasPrice: record.gasPrice });
      assert.equal(hash, record.sourceHash);
    } catch { throw new RequestError(409, 'Saved transaction proof is inconsistent; operator review required.'); }
  }
  async source(record) {
    const receipt = await this.sp.getTransactionReceipt(record.sourceHash);
    if (receipt) {
      if (receipt.status !== 1) return { status: 'source-failed', sourceBlock: receipt.blockNumber, note: 'Source transaction reverted. This request will not be sent again.' };
      try {
        requireAddress(receipt.from, this.admins[record.lobId - 1], 'Wrong source signer');
        const messageId = matchInitiated(receipt, this.s.endpoint, record, record.amountUnits);
        this.balanceCache = null;
        return { messageId, sourceBlock: receipt.blockNumber, status: 'ccip-in-progress', note: 'Source confirmed. Waiting for source finality and CCIP delivery.' };
      } catch { throw new RequestError(409, 'Source receipt does not match this transfer; operator review required.'); }
    }
    if (!await this.sp.getTransaction(record.sourceHash)) {
      check(await this.sp.getTransactionCount(this.admins[record.lobId - 1], 'latest') <= record.nonce, 409, 'Signed nonce was consumed by another transaction; operator review required.');
      // RPC uncertainty always retries the identical durable payload.
      await this.sp.sendTransaction(record.signedRawTransaction);
    }
    return { status: 'source-submitted', sourceSubmittedAt: record.sourceSubmittedAt || new Date().toISOString(), note: 'Source transaction submitted; waiting for its receipt.' };
  }
  async settlement(record) {
    const ccipState = Number(await this.offRamp.getExecutionState(record.messageId));
    if (ccipState === 3) return { ccipState, status: 'execution-failed', note: 'CCIP execution failed. Fix the cause and retry this same message through CCIP; do not resend the business transfer.' };
    if (ccipState !== 2) return { ccipState, status: 'ccip-in-progress', note: 'Waiting for source finality and CCIP delivery.' };
    const [settled, processed] = await Promise.all([this.receiver.settledTransactionIds(record.transactionId), this.receiver.processedMessages(record.messageId)]);
    check(settled && processed, 409, 'CCIP executed but receiver settlement proof is missing; operator review required.');
    const latest = await this.dp.getBlockNumber();
    const filter = this.receiver.filters.SettlementCompleted(record.transactionId, record.lobId);
    let cursor = record.destinationScanFrom ?? record.destinationStartBlock;
    for (let count = 0; cursor <= latest && count < 10; count++) {
      const end = Math.min(cursor + 1999, latest);
      const events = await this.receiver.queryFilter(filter, cursor, end);
      if (events.length) {
        check(events.length === 1, 409, 'Ambiguous settlement proof; operator review required.');
        const event = events[0];
        try {
          assertSettlement(event.args, record, record.amountUnits, this.d[`vault${record.lobId}`]);
          const receipt = await this.dp.getTransactionReceipt(event.transactionHash);
          assert.equal(receipt.status, 1);
          const success = receipt.logs.filter(log => sameAddress(log.address, this.offRamp.address)).some(log => {
            try { const decoded = this.offRamp.interface.parseLog(log); return decoded.name === 'ExecutionStateChanged' && decoded.args.messageId === record.messageId
              && Number(decoded.args.state) === 2 && decoded.args.sourceChainSelector.toString() === this.cfg.ethereumSepolia.chainSelector; }
            catch { return false; }
          });
          assert.ok(success);
        } catch (error) {
          if (error.code === 'SERVER_ERROR' || error.code === 'TIMEOUT' || error.code === 'NETWORK_ERROR') throw error;
          throw new RequestError(409, 'Destination receipt does not match this transfer; operator review required.');
        }
        this.balanceCache = null;
        return { ccipState, status: 'settled', destinationHash: event.transactionHash, destinationBlock: event.blockNumber,
          note: 'CCIP SUCCESS and matching vault settlement verified on Arbitrum Sepolia.' };
      }
      cursor = end + 1;
    }
    return { ccipState, status: 'destination-executed', destinationScanFrom: cursor, note: 'CCIP executed. Verifying the destination settlement receipt.' };
  }
}
