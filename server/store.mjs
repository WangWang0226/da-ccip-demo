import { mkdirSync, readdirSync, readFileSync, existsSync, openSync, closeSync, writeFileSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import { hostname } from 'node:os';
import { saveJournal } from '../script/lib/e2e-core.mjs';

export class TransferStore {
  constructor(directory) {
    this.directory = directory;
    mkdirSync(directory, { recursive: true, mode: 0o700 });
    this.records = new Map();
    for (const name of readdirSync(directory).filter(name => /^[a-f0-9-]{36}\.json$/.test(name))) {
      const record = JSON.parse(readFileSync(join(directory, name), 'utf8'));
      if (name !== `${record.id}.json` || ![1, 2, 3].includes(record.lobId)) throw new Error('Invalid transfer journal');
      this.records.set(record.id, record);
    }
  }
  save(record) {
    record.updatedAt = new Date().toISOString();
    saveJournal(join(this.directory, `${record.id}.json`), record);
    this.records.set(record.id, record);
    return record;
  }
  get(id) { return this.records.get(id); }
  list() { return [...this.records.values()].sort((a, b) => a.createdAt.localeCompare(b.createdAt)); }
}

export function acquireWriterLock(path) {
  if (existsSync(path)) {
    const owner = JSON.parse(readFileSync(path, 'utf8'));
    if (owner.host !== hostname()) throw new Error('Another host owns the demo writer lock');
    try { process.kill(owner.pid, 0); throw new Error('E2E runner or demo server is already active'); }
    catch (error) { if (error.code !== 'ESRCH') throw error; }
    unlinkSync(path);
  }
  const fd = openSync(path, 'wx', 0o600);
  writeFileSync(fd, JSON.stringify({ pid: process.pid, host: hostname() })); closeSync(fd);
  return () => {
    if (existsSync(path) && JSON.parse(readFileSync(path, 'utf8')).pid === process.pid) unlinkSync(path);
  };
}
