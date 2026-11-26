import { randomUUID, randomBytes } from 'node:crypto';
import { amountInUnits } from '../script/lib/e2e-core.mjs';
import { check, RequestError } from './errors.mjs';

export const isId = value => typeof value === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(value);
const sourcePending = new Set(['queued', 'signed', 'source-submitted']);
const destinationPending = new Set(['ccip-in-progress', 'destination-executed', 'execution-failed']);

export function publicTransfer(record) {
  const fields = ['id', 'quoteId', 'lobId', 'amount', 'transactionId', 'status', 'note', 'createdAt', 'updatedAt',
    'sourceHash', 'sourceBlock', 'sourceSubmittedAt', 'messageId', 'destinationHash', 'destinationBlock', 'ccipState'];
  const result = Object.fromEntries(fields.filter(key => record[key] !== undefined).map(key => [key, record[key]]));
  result.links = {};
  if (record.sourceHash) result.links.source = `https://sepolia.etherscan.io/tx/${record.sourceHash}`;
  if (record.messageId) result.links.ccip = `https://ccip.chain.link/msg/${record.messageId}`;
  if (record.destinationHash) result.links.destination = `https://sepolia.arbiscan.io/tx/${record.destinationHash}`;
  return result;
}

export class DemoService {
  constructor({ network, store, maxAmount = '100', now = Date.now, pollMs = 10_000 }) {
    this.network = network; this.store = store; this.now = now; this.pollMs = pollMs;
    this.maxTUSD = maxAmount;
    this.maxAmount = BigInt(amountInUnits(maxAmount));
    this.quotes = new Map(); this.running = false; this.timer = null; this.stopped = true;
  }
  authorize(session, lobId) { check(session.lobs.includes(lobId), 403, 'This session cannot operate that LoB'); }
  list(session) { return this.store.list().filter(r => session.lobs.includes(r.lobId)).reverse().map(publicTransfer); }
  get(session, id) {
    const record = this.store.get(id); check(record, 404, 'Transfer not found');
    this.authorize(session, record.lobId); return publicTransfer(record);
  }
  async quote(session, lobId, amount) {
    check(Number.isInteger(lobId) && [1, 2, 3].includes(lobId), 400, 'Choose LoB 1, 2 or 3');
    this.authorize(session, lobId);
    let units;
    try { units = amountInUnits(amount); } catch { throw new RequestError(400, 'Enter a positive TUSD amount with at most 18 decimal places'); }
    check(BigInt(units) <= this.maxAmount, 400, `Amount exceeds the demo transfer limit (${this.maxTUSD} TUSD)`);
    for (const [id, quote] of this.quotes) if (quote.expiresAt <= this.now()) this.quotes.delete(id);
    check(this.quotes.size < 500, 429, 'Too many active quotes; try again shortly');
    const transactionId = `0x${randomBytes(32).toString('hex')}`;
    const pricing = await this.network.quote(lobId, units, transactionId);
    const quote = { ...pricing, id: randomUUID(), lobId, amount, amountUnits: units, transactionId,
      expiresAt: this.now() + 180_000, sessionId: session.id };
    this.quotes.set(quote.id, quote);
    const { sessionId, ...publicQuote } = quote;
    return publicQuote;
  }
  submit(session, { quoteId, requestId }) {
    check(isId(quoteId) && isId(requestId), 400, 'Valid quote and request IDs are required');
    const existing = this.store.get(requestId);
    if (existing) {
      this.authorize(session, existing.lobId);
      check(existing.quoteId === quoteId, 409, 'Request ID already belongs to a different quote');
      return publicTransfer(existing);
    }
    const quote = this.quotes.get(quoteId);
    check(quote && quote.sessionId === session.id, 404, 'Quote not found for this session; request a new quote');
    this.authorize(session, quote.lobId);
    check(quote.expiresAt > this.now(), 409, 'Quote expired; request a new quote');
    check(!this.store.list().some(r => r.quoteId === quoteId), 409, 'This quote was already submitted');
    check(this.store.list().filter(r => sourcePending.has(r.status)).length < 30, 429, 'Transfer queue is full');
    const { sessionId, id, ...approved } = quote;
    const record = this.store.save({ ...approved, id: requestId, quoteId, status: 'queued',
      createdAt: new Date(this.now()).toISOString(), note: 'Accepted; waiting for this LoB signer.' });
    if (!this.stopped) void this.tick();
    return publicTransfer(record);
  }
  start() {
    this.stopped = false;
    const poll = async () => {
      if (this.stopped) return;
      await this.tick();
      if (!this.stopped) this.timer = setTimeout(poll, this.pollMs);
    };
    void poll();
  }
  async stop() {
    this.stopped = true; clearTimeout(this.timer);
    while (this.running) await new Promise(resolve => setTimeout(resolve, 20));
  }
  async tick() {
    if (this.running) return;
    this.running = true;
    try {
      const records = this.store.list();
      const work = [1, 2, 3].map(id => records.find(r => r.lobId === id && sourcePending.has(r.status))).filter(Boolean);
      work.push(...records.filter(r => destinationPending.has(r.status)));
      await Promise.all(work.map(record => this.advance(record)));
    } finally { this.running = false; }
  }
  async advance(record) {
    try {
      if (sourcePending.has(record.status)) {
        if (!record.signedRawTransaction) {
          check(record.expiresAt > this.now(), 409, 'Not sent: approval expired while queued; request a new quote.');
          const signed = await this.network.sign(record);
          Object.assign(record, signed, { status: 'signed', note: 'Signed payload saved; checking submission.' });
          // Persistence precedes the first possible RPC submission.
          this.store.save(record);
        }
        this.network.validateSigned(record);
        const result = await this.network.source(record);
        Object.assign(record, result);
        this.store.save(record);
      } else {
        const result = await this.network.settlement(record);
        Object.assign(record, result); this.store.save(record);
      }
    } catch (error) {
      if (error instanceof RequestError) {
        record.status = record.signedRawTransaction ? 'needs-review' : 'not-sent';
        record.note = error.message;
      } else {
        record.note = record.signedRawTransaction
          ? 'RPC or proof unavailable; checking the same transaction again. Do not create a replacement transfer.'
          : 'RPC unavailable; retrying within the approval window.';
      }
      this.store.save(record);
    }
  }
}
