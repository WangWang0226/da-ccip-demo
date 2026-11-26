import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { spawn } from 'node:child_process';

const target = process.argv[2] ?? 'both';
assert.ok(['source', 'destination', 'both'].includes(target), 'Use source, destination or both');
const submit = process.argv.includes('--submit');
const apiKey = process.env.ETHERSCAN_API_KEY;
assert.ok(apiKey, 'Set ETHERSCAN_API_KEY');
const env = { ...process.env };
for (const key of Object.keys(env)) if (/PRIVATE_KEY|PASSWORD/.test(key)) delete env[key];
const redact = value => Object.entries(process.env).filter(([key]) => /PRIVATE_KEY|PASSWORD|API_KEY/.test(key)).map(([, value]) => value).filter(Boolean)
  .reduce((text, secret) => text.split(secret).join('[REDACTED]'), value);

async function verified(chain, address) {
  const url = new URL('https://api.etherscan.io/v2/api');
  url.search = new URLSearchParams({ chainid: String(chain), module: 'contract', action: 'getsourcecode', address, apikey: apiKey });
  let body;
  try {
    const response = await fetch(url, { signal: AbortSignal.timeout(30_000) });
    if (!response.ok) throw new Error();
    body = await response.json();
  } catch { throw new Error('Explorer request failed (credentials redacted)'); }
  assert.equal(body.status, '1', 'Explorer API did not return a successful source query');
  return Boolean(body.result[0]?.SourceCode);
}

async function submitSource(args) {
  return await new Promise((resolve, reject) => {
    const child = spawn('forge', ['verify-contract', ...args], { env, stdio: ['ignore', 'pipe', 'pipe'] });
    // Responses contain public constructor arguments and verification job IDs only; redact API credentials defensively.
    for (const stream of [child.stdout, child.stderr]) {
      let pending = '';
      stream.setEncoding('utf8');
      stream.on('data', data => {
        pending += data;
        const end = pending.lastIndexOf('\n');
        if (end >= 0) { process.stdout.write(redact(pending.slice(0, end + 1))); pending = pending.slice(end + 1); }
      });
      stream.on('end', () => process.stdout.write(redact(pending)));
    }
    child.on('error', () => reject(new Error('Unable to start source verifier')));
    child.on('close', code => code === 0 ? resolve() : reject(new Error('Source verification submission failed')));
  });
}

async function main() {
  let pending = 0;
  for (const [side, chain, network] of [['source', 11155111, 'ethereum-sepolia'], ['destination', 421614, 'arbitrum-sepolia']]) {
    if (target !== 'both' && target !== side) continue;
    const deployment = JSON.parse(await readFile(`deployments/${network}.json`, 'utf8'));
    const broadcast = JSON.parse(await readFile(`broadcast/DeployChain.s.sol/${chain}/run-latest.json`, 'utf8'));
    const receipts = new Map(broadcast.receipts.map(receipt => [receipt.transactionHash, receipt]));
    const wanted = new Set(['token', 'lockBox', 'tokenPool', 'endpoint', 'vault1', 'vault2', 'vault3']
      .map(key => deployment[key]?.toLowerCase()).filter(address => address && !/^0x0+$/.test(address)));
    const creations = broadcast.transactions.filter(tx => tx.transactionType === 'CREATE' && wanted.has(tx.contractAddress.toLowerCase()));
    assert.equal(creations.length, wanted.size, 'Deployment creation evidence is incomplete; inspect broadcast artifacts');
    for (const tx of creations) {
      assert.equal(receipts.get(tx.hash)?.status, '0x1', 'Creation receipt is not successful');
      if (await verified(chain, tx.contractAddress)) {
        console.log(`${side} ${tx.contractName} ${tx.contractAddress}: VERIFIED`);
      } else if (submit) {
        const artifact = JSON.parse(await readFile(`out/${tx.contractName}.sol/${tx.contractName}.json`, 'utf8'));
        const metadata = typeof artifact.metadata === 'string' ? JSON.parse(artifact.metadata) : artifact.metadata;
        const [source, contract] = Object.entries(metadata.settings.compilationTarget)[0];
        const creation = artifact.bytecode.object.replace(/^0x/, '');
        const input = (tx.transaction.input ?? tx.transaction.data).replace(/^0x/, '');
        assert.ok(input.startsWith(creation), 'Creation bytecode differs from local artifact');
        await submitSource([tx.contractAddress, `${source}:${contract}`, '--chain', String(chain),
          '--constructor-args', `0x${input.slice(creation.length)}`, '--compiler-version', metadata.compiler.version,
          '--num-of-optimizations', String(metadata.settings.optimizer.runs)]);
        console.log(`${side} ${tx.contractName}: submitted; run again without --submit to check the final result`);
        pending++;
      } else {
        console.log(`${side} ${tx.contractName} ${tx.contractAddress}: NOT YET VERIFIED`);
        pending++;
      }
      await new Promise(resolve => setTimeout(resolve, 500));
    }
  }
  if (pending && !submit) process.exitCode = 2;
}

main().catch(error => { console.error(redact(error.message)); process.exitCode = 1; });
