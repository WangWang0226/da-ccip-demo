import { createServer } from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { TestNetwork } from './network.mjs';
import { TransferStore } from '../../server/store.mjs';
import { DemoService } from '../../server/service.mjs';
import { createApp } from '../../server/http.mjs';

// Isolated browser fixture: generated keys and simulated RPCs; no real broadcasts.
const directory = mkdtempSync(join(tmpdir(), 'local-tusd-browser-'));
const network = new TestNetwork(); network.autoDeliver = true;
const service = new DemoService({ network, store: new TransferStore(directory), pollMs: 100 });
const origin = 'http://127.0.0.1:4321';
const server = createServer(createApp({ service, origin, accessToken: 'browser-test-access-code-not-a-real-secret',
  publicDirectory: new URL('../../web', import.meta.url).pathname }));
server.listen(4321, '127.0.0.1', () => { service.start(); console.log(`Browser fixture: ${origin}`); });
async function stop() { server.close(); await service.stop(); rmSync(directory, { recursive: true, force: true }); }
process.on('SIGTERM', stop); process.on('SIGINT', stop);
