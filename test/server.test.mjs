import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync, readFileSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'node:http';
import { TransferStore, acquireWriterLock } from '../server/store.mjs';
import { DemoService } from '../server/service.mjs';
import { createApp } from '../server/http.mjs';
import { TestNetwork } from './fixtures/network.mjs';

function fixture(t) {
  const directory = mkdtempSync(join(tmpdir(), 'local-tusd-web-test-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const network = new TestNetwork(); const store = new TransferStore(directory);
  return { directory, network, store, service: new DemoService({ network, store }), session: { id: 'local-test-session', lobs: [1, 2, 3] } };
}
async function submit(f, lobId = 1, amount = '10') {
  const quote = await f.service.quote(f.session, lobId, amount);
  const body = { quoteId: quote.id, requestId: randomUUID() };
  const record = f.service.submit(f.session, body);
  return { body, record };
}

test('duplicate requests and quote replays cannot create a second business transfer', async t => {
  const f = fixture(t); const { body, record } = await submit(f);
  for (let i = 0; i < 5; i++) assert.equal(f.service.submit(f.session, body).id, record.id);
  assert.throws(() => f.service.submit(f.session, { ...body, requestId: randomUUID() }), /already submitted/);
  assert.equal(f.store.list().length, 1);
  await f.service.tick(); await f.service.tick();
  assert.equal(f.network.signCount, 1); assert.equal(f.network.broadcastCount, 1);
});

test('durable payload survives a lost response and restart without a new signature or nonce', async t => {
  const f = fixture(t); const { body, record } = await submit(f);
  f.network.failAfterBroadcast = true;
  f.network.onBroadcast = raw => {
    const saved = JSON.parse(readFileSync(join(f.directory, `${record.id}.json`), 'utf8'));
    assert.equal(saved.signedRawTransaction, raw); assert.ok(saved.sourceHash);
    assert.equal(statSync(join(f.directory, `${record.id}.json`)).mode & 0o777, 0o600);
  };
  await f.service.tick();
  const recovered = new DemoService({ network: f.network, store: new TransferStore(f.directory) });
  assert.equal(recovered.submit(f.session, body).id, record.id);
  await recovered.tick();
  assert.equal(recovered.get(f.session, record.id).status, 'ccip-in-progress');
  assert.equal(f.network.signCount, 1); assert.equal(f.network.broadcastCount, 1);
  const publicData = JSON.stringify(recovered.list(f.session));
  assert.ok(!publicData.includes('signedRawTransaction')); assert.ok(!publicData.includes('secret-provider-body'));
  for (const wallet of f.network.wallets) assert.ok(!publicData.includes(wallet.privateKey));
});

test('same-LoB sources serialize while different LoBs progress independently', async t => {
  const f = fixture(t); f.network.autoMine = false;
  const a = await submit(f, 1); const b = await submit(f, 1); await submit(f, 2);
  await f.service.tick(); assert.equal(f.network.signCount, 2);
  await f.service.tick(); assert.equal(f.network.signCount, 2);
  assert.equal(f.store.get(b.record.id).status, 'queued');
  f.network.mine(f.store.get(a.record.id).sourceHash);
  await f.service.tick(); await f.service.tick();
  assert.equal(f.network.signCount, 3); assert.equal(f.store.get(b.record.id).nonce, 1);
});

test('expired approval, unauthorized LoB and changed fee budget cannot send', async t => {
  const f = fixture(t);
  await assert.rejects(f.service.quote({ ...f.session, lobs: [1] }, 2, '1'), /cannot operate/);
  await assert.rejects(f.service.quote(f.session, 1, '1e3'), /positive/);
  await assert.rejects(f.service.quote(f.session, 1, '101'), /limit/);
  const { record } = await submit(f); f.store.get(record.id).expiresAt = Date.now() - 1;
  await f.service.tick(); assert.equal(f.service.get(f.session, record.id).status, 'not-sent');
  assert.equal(f.network.signCount, 0);
  const next = await submit(f); f.store.get(next.record.id).feeBudget = '1';
  await f.service.tick(); assert.equal(f.service.get(f.session, next.record.id).status, 'not-sent');
  assert.equal(f.network.broadcastCount, 0);
});

test('settlement requires real matching event fields and CCIP success; failed message can later recover', async t => {
  const f = fixture(t); const { record } = await submit(f, 3, '1');
  await f.service.tick(); await f.service.tick();
  const saved = f.store.get(record.id);
  f.network.delivered.set(saved.messageId, 3); await f.service.tick();
  assert.equal(saved.status, 'execution-failed');
  f.network.deliver(saved.sourceHash); await f.service.tick();
  assert.equal(saved.status, 'settled'); assert.equal(saved.ccipState, 2);
  const balances = await f.network.balances();
  assert.deepEqual(balances.lobs.map(b => b.source), ['990.0', '990.0', '989.0']);
  assert.deepEqual(balances.lobs.map(b => b.destination), ['10.0', '10.0', '11.0']);
  const count = f.network.broadcastCount; await f.service.tick(); assert.equal(f.network.broadcastCount, count);
});

test('mismatched destination proof is never marked settled', async t => {
  const f = fixture(t); const { record } = await submit(f);
  await f.service.tick(); await f.service.tick();
  const saved = f.store.get(record.id); f.network.deliver(saved.sourceHash);
  const event = f.network.events.get(saved.transactionId);
  f.network.events.set(saved.transactionId, { ...event, args: { ...event.args, lobId: 2 } });
  await f.service.tick(); assert.equal(saved.status, 'needs-review');
});

test('tampered signed payload and consumed nonce require review without signing a replacement', async t => {
  const f = fixture(t); const { record } = await submit(f);
  f.network.onBroadcast = () => { throw new Error('Network unreachable'); };
  await f.service.tick();
  f.network.nonces[0] = 1;
  await f.service.tick();
  assert.equal(f.store.get(record.id).status, 'needs-review');
  assert.equal(f.network.signCount, 1); assert.equal(f.network.broadcastCount, 1);
  const next = await submit(f, 2);
  await f.service.tick();
  f.store.get(next.record.id).signedRawTransaction = '0xdead';
  await f.service.tick();
  assert.equal(f.store.get(next.record.id).status, 'needs-review');
  assert.equal(f.network.signCount, 2); assert.equal(f.network.broadcastCount, 2);
});

test('writer lock excludes another server or E2E runner until released', t => {
  const f = fixture(t); const path = join(f.directory, 'e2e.lock');
  const release = acquireWriterLock(path);
  assert.throws(() => acquireWriterLock(path), /already active/);
  release(); acquireWriterLock(path)();
});

test('HTTP authentication, CSRF, session scope, strict inputs and static allowlist protect signing', async t => {
  const f = fixture(t); const token = 'local-test-access-code-at-least-24-characters';
  const origin = 'http://127.0.0.1:4321';
  const server = createServer(createApp({ service: f.service, accessToken: token, origin, allowedLoBs: [1], publicDirectory: new URL('../web', import.meta.url).pathname }));
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => { server.close(resolve); server.closeAllConnections(); }));
  const base = `http://127.0.0.1:${server.address().port}`;
  const call = (path, body, headers = {}) => fetch(base + path, body === undefined ? { headers } : { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: origin, ...headers }, body: JSON.stringify(body) });
  assert.equal((await call('/api/balances')).status, 401);
  assert.equal((await call('/.env')).status, 404);
  assert.equal((await call('/api/login', { accessToken: token }, { Origin: 'https://attacker.invalid' })).status, 403);
  const login = await call('/api/login', { accessToken: token }); assert.equal(login.status, 200);
  assert.match(login.headers.get('set-cookie'), /HttpOnly; SameSite=Strict/);
  const cookie = login.headers.get('set-cookie').split(';')[0]; const { csrf } = await login.json();
  const headers = { Cookie: cookie, 'X-CSRF-Token': csrf };
  assert.equal((await call('/api/quotes', { lobId: 1, amount: '1' }, { Cookie: cookie })).status, 403);
  assert.equal((await call('/api/quotes', { lobId: 2, amount: '1' }, headers)).status, 403);
  const other = await submit(f, 2);
  assert.equal((await call(`/api/transfers/${other.record.id}`, undefined, headers)).status, 403);
  assert.equal((await call('/api/quotes', { lobId: 1, amount: '1', privateKey: 'untrusted' }, headers)).status, 400);
  const quoted = await call('/api/quotes', { lobId: 1, amount: '1' }, headers); assert.equal(quoted.status, 200);
  const quote = await quoted.json();
  const body = { quoteId: quote.id, requestId: randomUUID() };
  assert.equal((await call('/api/transfers', body, headers)).status, 202);
  assert.equal((await call('/api/transfers', body, headers)).status, 202);
  assert.equal(f.store.list().length, 2);
  const payload = await (await call('/api/transfers', undefined, headers)).text();
  for (const wallet of f.network.wallets) assert.ok(!payload.includes(wallet.privateKey));
  assert.ok(!payload.includes('signedRawTransaction'));
  const secondLogin = await call('/api/login', { accessToken: token });
  const secondCookie = secondLogin.headers.get('set-cookie').split(';')[0];
  const secondSession = await secondLogin.json();
  const privateQuote = await (await call('/api/quotes', { lobId: 1, amount: '1' }, headers)).json();
  assert.equal((await call('/api/transfers', { quoteId: privateQuote.id, requestId: randomUUID() }, { Cookie: secondCookie, 'X-CSRF-Token': secondSession.csrf })).status, 404);
  f.network.balances = async () => { throw new Error(`secret-rpc-body ${f.network.wallets[0].privateKey}`); };
  const failed = await call('/api/balances', undefined, headers);
  assert.equal(failed.status, 503); assert.ok(!(await failed.text()).includes('secret-rpc-body'));
  await call('/api/logout', {}, headers);
  assert.equal((await call('/api/balances', undefined, headers)).status, 401);
});
