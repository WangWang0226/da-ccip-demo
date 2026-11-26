import { ethers } from 'ethers';
import { fileURLToPath } from 'node:url';
import { ChainNetwork } from '../../server/chain.mjs';
import { senderAbi, receiverAbi, offRampAbi } from '../../script/lib/e2e-core.mjs';

const bn = ethers.BigNumber.from;
const units = ethers.utils.parseEther;
export class TestNetwork extends ChainNetwork {
  constructor() {
    const wallets = [1, 2, 3].map(() => ethers.Wallet.createRandom());
    const env = { ETHEREUM_SEPOLIA_RPC_URL: 'http://source.invalid', ARBITRUM_SEPOLIA_RPC_URL: 'http://destination.invalid' };
    wallets.forEach((w, i) => { env[`LOB${i + 1}_PRIVATE_KEY`] = w.privateKey; env[`LOB${i + 1}_ADMIN`] = w.address; });
    super(env, fileURLToPath(new URL('../../', import.meta.url)));
    this.sourceBalances = [units('990'), units('990'), units('990')];
    this.destinationBalances = [units('10'), units('10'), units('10')];
    this.nonces = [0, 0, 0]; this.known = new Map(); this.receipts = new Map(); this.events = new Map(); this.delivered = new Map();
    this.signCount = 0; this.broadcastCount = 0; this.autoMine = true; this.autoDeliver = false; this.failAfterBroadcast = false;
    const sourceInterface = new ethers.utils.Interface(senderAbi);
    this.sender = { interface: sourceInterface, estimateFee: async () => bn(1000), usedTransactionIds: async id => [...this.known.values()].some(t => t.businessId === id) };
    this.sp = {
      getTransactionCount: async (address, mode) => {
        const id = this.admins.findIndex(a => a.toLowerCase() === address.toLowerCase());
        return this.nonces[id] + (mode === 'pending' ? [...this.known.values()].filter(t => t.lobId === id + 1 && !this.receipts.has(t.hash)).length : 0);
      },
      getBalance: async () => units('1'), getBlockNumber: async () => 100,
      getGasPrice: async () => bn(100), estimateGas: async () => bn(200_000),
      getTransaction: async hash => this.known.get(hash) || null,
      getTransactionReceipt: async hash => this.receipts.get(hash) || null,
      sendTransaction: async raw => {
        const tx = ethers.utils.parseTransaction(raw); const args = sourceInterface.decodeFunctionData('sendToLoB', tx.data);
        const id = Number(args[1]); const businessId = args[3];
        this.broadcastCount++;
        this.onBroadcast?.(raw);
        const receipt = this.makeSourceReceipt(tx, args);
        this.known.set(tx.hash, { hash: tx.hash, lobId: id, businessId, receipt, args });
        if (this.autoMine) this.mine(tx.hash);
        if (this.failAfterBroadcast) { this.failAfterBroadcast = false; throw new Error('RPC lost its response: secret-provider-body'); }
        return { hash: tx.hash };
      },
    };
    this.st = { balanceOf: async address => this.sourceBalances[[1, 2, 3].findIndex(id => this.s[`vault${id}`] === address)] };
    this.dt = { balanceOf: async address => this.destinationBalances[[1, 2, 3].findIndex(id => this.d[`vault${id}`] === address)] };
    this.receiver = {
      interface: new ethers.utils.Interface(receiverAbi),
      settledTransactionIds: async id => this.events.has(id), processedMessages: async id => this.delivered.get(id) === 2,
      filters: { SettlementCompleted: id => id },
      queryFilter: async (id, from, to) => this.events.has(id) && from <= 201 && to >= 201 ? [this.events.get(id)] : [],
    };
    this.offRamp = { address: '0x1111111111111111111111111111111111111111', interface: new ethers.utils.Interface(offRampAbi),
      getExecutionState: async id => this.delivered.get(id) || 0 };
    this.dp = { getBlockNumber: async () => 201, getTransactionReceipt: async hash => this.receipts.get(hash) };
  }
  async checkRoute() {}
  async preflight() {}
  async sign(record) { this.signCount++; return super.sign(record); }
  makeSourceReceipt(tx, args) {
    const messageId = ethers.utils.keccak256(tx.hash);
    const event = this.sender.interface.encodeEventLog(this.sender.interface.getEvent('TransferInitiated'), [args[3], args[1], args[2], messageId]);
    return { status: 1, from: tx.from, blockNumber: 100, transactionHash: tx.hash, logs: [{ address: this.s.endpoint, ...event }] };
  }
  mine(hash) {
    const known = this.known.get(hash); if (this.receipts.has(hash)) return;
    this.receipts.set(hash, known.receipt); this.nonces[known.lobId - 1]++;
    this.sourceBalances[known.lobId - 1] = this.sourceBalances[known.lobId - 1].sub(known.args[2]);
    if (this.autoDeliver) this.deliver(hash);
  }
  deliver(hash) {
    const t = this.known.get(hash); const id = t.lobId; const messageId = ethers.utils.keccak256(hash);
    if (this.delivered.get(messageId) === 2) return;
    this.destinationBalances[id - 1] = this.destinationBalances[id - 1].add(t.args[2]);
    const destinationHash = ethers.utils.keccak256(messageId);
    const log = this.receiver.interface.encodeEventLog(this.receiver.interface.getEvent('SettlementCompleted'), [t.businessId, id, t.args[2], messageId, this.d[`vault${id}`]]);
    this.events.set(t.businessId, { args: this.receiver.interface.parseLog(log).args, transactionHash: destinationHash, blockNumber: 201 });
    const execution = this.offRamp.interface.encodeEventLog(this.offRamp.interface.getEvent('ExecutionStateChanged'), [this.cfg.ethereumSepolia.chainSelector, 1, messageId, 2, '0x']);
    this.receipts.set(destinationHash, { status: 1, logs: [{ address: this.offRamp.address, ...execution }] });
    this.delivered.set(messageId, 2);
  }
}
