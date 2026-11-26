import { spawn } from 'node:child_process';
import { StringDecoder } from 'node:string_decoder';

// Redact credentials even when a child splits diagnostic output across chunks.
const secrets = new Set();
for (const [name, value] of Object.entries(process.env)) {
  if (!value || !/PRIVATE_KEY|PASSWORD|API_KEY|RPC_URL/.test(name)) continue;
  secrets.add(value);
  if (/PRIVATE_KEY/.test(name) && /^(0x)?[a-fA-F0-9]{64}$/.test(value)) {
    const hex = value.replace(/^0x/, '');
    for (const form of [hex, hex.toLowerCase(), hex.toUpperCase()]) {
      secrets.add(form); secrets.add(`0x${form}`);
    }
    secrets.add(BigInt(`0x${hex}`).toString());
  }
}
const redact = text => [...secrets].sort((a, b) => b.length - a.length)
  .reduce((result, secret) => result.split(secret).join('[REDACTED]'), text);
const [command, ...args] = process.argv.slice(2);
const child = spawn(command, args, { stdio: ['inherit', 'pipe', 'pipe'] });
for (const [input, output] of [[child.stdout, process.stdout], [child.stderr, process.stderr]]) {
  const decoder = new StringDecoder('utf8');
  let pending = '';
  input.on('data', chunk => {
    pending += decoder.write(chunk);
    const end = pending.lastIndexOf('\n');
    if (end >= 0) { output.write(redact(pending.slice(0, end + 1))); pending = pending.slice(end + 1); }
  });
  input.on('end', () => output.write(redact(pending + decoder.end())));
}
child.on('error', () => { console.error('Unable to start command'); process.exitCode = 1; });
child.on('close', code => { process.exitCode = code ?? 1; });
