const $ = id => document.getElementById(id);
let session, config, balances, quote, pending, loading = false, polling = false, initializing = true;
let activitySignature = '';
try { pending = JSON.parse(localStorage.getItem('tusd.pending') || 'null'); } catch { pending = null; }
const short = value => `${value.slice(0, 8)}…${value.slice(-6)}`;
const number = value => {
  const [whole, decimal = ''] = String(value).split('.');
  return `${whole.replace(/\B(?=(\d{3})+(?!\d))/g, ',')}${decimal.replace(/0+$/, '') ? `.${decimal.replace(/0+$/, '')}` : ''}`;
};
const eth = value => `${number(value)} ETH`;
const selected = () => Number($('lob').value);
function error(target, message = '') { $(target).textContent = message; $(target).hidden = !message; }
function element(tag, text, className) { const e = document.createElement(tag); if (text !== undefined) e.textContent = text; if (className) e.className = className; return e; }
function link(text, href, className) {
  const a = element('a', text, className); a.href = href; a.target = '_blank'; a.rel = 'noopener noreferrer'; return a;
}
async function api(path, options = {}) {
  const controller = new AbortController(); const timeout = setTimeout(() => controller.abort(), 45_000);
  try {
    const headers = { ...options.headers };
    if (options.body) headers['Content-Type'] = 'application/json';
    if (options.method === 'POST' && session) headers['X-CSRF-Token'] = session.csrf;
    const response = await fetch(`/api/${path}`, { ...options, headers, credentials: 'same-origin', signal: controller.signal });
    const body = await response.json();
    if (!response.ok) {
      if (response.status === 401) showLogin();
      const failure = new Error(body.error || 'Request failed'); failure.status = response.status; throw failure;
    }
    return body;
  } catch (e) {
    if (e.name === 'AbortError') throw new Error('The request timed out. Recover the previous submission before creating another transfer.');
    throw e;
  } finally { clearTimeout(timeout); }
}
function savePending(value) {
  pending = value;
  if (value) localStorage.setItem('tusd.pending', JSON.stringify(value)); else localStorage.removeItem('tusd.pending');
  $('retry-request').hidden = !value;
  $('quote-button').disabled = !!value;
  $('lob').disabled = !!value; $('amount').disabled = !!value;
}
function showLogin() {
  session = null; $('console').hidden = true; $('logout').hidden = true; $('login-panel').hidden = false;
  if ($('confirm-dialog').open) $('confirm-dialog').close();
}
async function openConsole(value) {
  session = value; config = await api('config');
  $('lob').replaceChildren(...config.lobs.filter(l => session.allowedLoBs.includes(l.id)).map(l => {
    const option = element('option', `LoB ${l.id}`); option.value = l.id; return option;
  }));
  $('login-panel').hidden = true; $('console').hidden = false; $('logout').hidden = false;
  $('access-code').value = ''; activitySignature = ''; savePending(pending); updateSelection();
  await refresh();
  if (pending) await recover();
}
function renderBalances() {
  $('vault-rows').replaceChildren(...config.lobs.map(lob => {
    const b = balances?.lobs.find(b => b.id === lob.id);
    const row = element('div', undefined, `vault-row${lob.id === selected() ? ' selected' : ''}`); row.dataset.lob = lob.id;
    const title = element('div', undefined, 'vault-row-label'); title.append(element('span', `LoB ${lob.id}`, 'lob-square'), element('span', `Business vault ${lob.id}`));
    if (lob.id === selected()) title.append(element('span', 'Selected', 'selected-tag'));
    const values = element('div', undefined, 'vault-values');
    for (const side of ['source', 'destination']) {
      if (side === 'destination') values.append(element('span', undefined, 'flow-line'));
      const cell = element('div'); const amount = element('div', b ? number(b[side]) : '—', 'balance-number'); amount.dataset.balance = side;
      amount.append(element('span', 'TUSD', 'balance-unit')); cell.append(amount);
      const address = lob[`${side}Vault`];
      cell.append(link(short(address), `https://${side === 'source' ? 'sepolia.etherscan.io' : 'sepolia.arbiscan.io'}/address/${address}`, 'vault-address'));
      values.append(cell);
    }
    row.append(title, values); return row;
  }));
  const b = balances?.lobs.find(b => b.id === selected());
  $('available').textContent = b ? `Available: ${number(b.source)} TUSD · Wallet: ${Number(b.nativeEth).toFixed(5)} ETH · Limit: ${number(config.maxTUSD)} TUSD` : 'Loading source vault balance…';
}
function updateSelection() {
  quote = null;
  const lob = config?.lobs.find(l => l.id === selected());
  if (!lob) return;
  $('admin-address').textContent = `Admin ${short(lob.admin)}`;
  $('admin-address').href = `https://sepolia.etherscan.io/address/${lob.admin}`;
  $('admin-address').title = lob.admin;
  renderBalances();
}
const labels = { queued: 'Queued', signed: 'Signed', 'source-submitted': 'Source submitted', 'ccip-in-progress': 'CCIP in progress',
  'destination-executed': 'Destination executed', settled: 'Settlement completed', 'source-failed': 'Source failed',
  'execution-failed': 'Execution failed', 'needs-review': 'Review required', 'not-sent': 'Not sent' };
function renderActivity(transfers) {
  const signature = JSON.stringify(transfers);
  if (signature === activitySignature) return;
  activitySignature = signature;
  $('activity-count').textContent = `${transfers.length} transfer${transfers.length === 1 ? '' : 's'}`;
  if (!transfers.length) { $('activity').replaceChildren(element('p', 'No transfers yet. Review a transfer to get started.', 'empty')); return; }
  $('activity').replaceChildren(...transfers.map(t => {
    const item = element('article', undefined, 'transfer-item'); item.dataset.transferId = t.id;
    const title = element('div', undefined, 'transfer-title'); const name = element('div');
    name.append(element('h3', `LoB ${t.lobId} · ${number(t.amount)} TUSD`));
    const time = element('time', new Date(t.createdAt).toLocaleString()); time.dateTime = t.createdAt; name.append(time);
    title.append(name, element('span', labels[t.status] || t.status, `status ${t.status === 'settled' ? 'success' : ['source-failed', 'execution-failed', 'needs-review', 'not-sent'].includes(t.status) ? 'failed' : ''}`));
    const steps = element('ol', undefined, 'steps');
    const progress = [!!t.sourceSubmittedAt || !!t.sourceBlock, !!t.messageId, t.ccipState === 2, t.status === 'settled'];
    ['Source submitted', 'CCIP in progress', 'Destination executed', 'Settlement completed'].forEach((text, index) => steps.append(element('li', text, progress[index] ? 'done' : '')));
    const links = element('div', undefined, 'transfer-links');
    for (const [key, label] of [['source', 'Source transaction'], ['ccip', 'CCIP message'], ['destination', 'Destination transaction']]) if (t.links[key]) links.append(link(label, t.links[key]));
    item.append(title, element('p', t.note, 'transfer-note'), steps, links, element('div', `Business ID ${t.transactionId}`, 'transfer-id')); return item;
  }));
}
async function refresh() {
  if (!session || polling) return;
  polling = true;
  try {
    const [balanceData, history] = await Promise.all([api('balances'), api('transfers')]);
    if (!session) return;
    balances = balanceData; renderBalances(); renderActivity(history.transfers);
    $('updated').textContent = `Updated ${new Date(balances.updatedAt).toLocaleTimeString()}`;
    error('global-error');
  } catch (e) { if (session) error('global-error', `${e.message} Last displayed balances may be stale.`); }
  finally { polling = false; }
}
async function recover() {
  if (!pending) return;
  $('retry-request').disabled = true;
  try {
    let transfer;
    try { transfer = await api(`transfers/${pending.requestId}`); }
    catch (e) {
      if (e.status !== 404) throw e;
      transfer = await api('transfers', { method: 'POST', body: JSON.stringify(pending) });
    }
    savePending(null); $('confirm-dialog').close(); error('transfer-error'); error('confirm-error'); await refresh();
    document.querySelector(`[data-transfer-id="${transfer.id}"]`)?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  } catch (e) {
    // A definite rejection with no persisted request permits a fresh quote. Ambiguous outcomes retain the same ID.
    if ([400, 404, 409].includes(e.status)) savePending(null);
    error('transfer-error', e.message); if ($('confirm-dialog').open) error('confirm-error', e.message);
  } finally { $('retry-request').disabled = false; }
}
$('login-form').addEventListener('submit', async e => {
  e.preventDefault(); if (initializing) return;
  const button = e.currentTarget.querySelector('button'); button.disabled = true; error('login-error');
  try { await openConsole(await api('login', { method: 'POST', body: JSON.stringify({ accessToken: $('access-code').value }) })); }
  catch (e) { error('login-error', e.message); } finally { button.disabled = false; }
});
$('logout').addEventListener('click', async () => {
  try { await api('logout', { method: 'POST' }); showLogin(); } catch (e) { error('global-error', e.message); }
});
$('lob').addEventListener('change', updateSelection);
$('amount').addEventListener('input', () => { quote = null; error('transfer-error'); });
$('refresh').addEventListener('click', refresh);
$('retry-request').addEventListener('click', recover);
$('transfer-form').addEventListener('submit', async e => {
  e.preventDefault(); if (loading || pending) return; loading = true; $('quote-button').disabled = true; error('transfer-error');
  const lobId = selected(); const amount = $('amount').value.trim();
  try {
    const value = await api('quotes', { method: 'POST', body: JSON.stringify({ lobId, amount }) });
    if (selected() !== lobId || $('amount').value.trim() !== amount) return;
    quote = value;
    $('confirm-summary').textContent = `Send ${number(quote.amount)} TUSD from LoB ${quote.lobId} to its destination vault.`;
    for (const [id, field] of [['quote-fee', 'feeEth'], ['quote-max-fee', 'maxFeeEth'], ['quote-gas', 'maxGasEth'], ['quote-total', 'maxTotalEth']]) $(id).textContent = eth(quote[field]);
    error('confirm-error'); $('confirm-dialog').showModal();
  } catch (e) { error('transfer-error', e.message); }
  finally { loading = false; $('quote-button').disabled = !!pending; }
});
$('cancel-confirm').addEventListener('click', () => { if (!pending) $('confirm-dialog').close(); });
$('confirm-dialog').addEventListener('cancel', e => { if (pending) e.preventDefault(); });
$('confirm-transfer').addEventListener('click', async () => {
  if (loading || !quote) return;
  if (!pending && Date.now() >= quote.expiresAt) { error('confirm-error', 'Quote expired. Cancel and request a new quote.'); return; }
  loading = true; $('confirm-transfer').disabled = true;
  if (!pending) savePending({ quoteId: quote.id, requestId: crypto.randomUUID() });
  try { await recover(); } finally { loading = false; $('confirm-transfer').disabled = false; }
});
setInterval(refresh, 10_000);
api('session').then(openConsole).catch(e => { showLogin(); if (e.status !== 401) error('login-error', e.message); })
  .finally(() => { initializing = false; $('login-form').querySelector('button').disabled = false; });
