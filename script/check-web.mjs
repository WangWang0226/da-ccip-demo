import { chromium, expect } from '@playwright/test';
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

// Live UI validation only: the confirmation button is never clicked.
const root = fileURLToPath(new URL('../', import.meta.url));
const origin = process.env.DEMO_CHECK_ORIGIN || 'http://127.0.0.1:3000';
const accessToken = process.env.DEMO_ACCESS_TOKEN || readFileSync(`${root}/runs/demo-access-token`, 'utf8').trim();
let browser;
let stage = 'launch browser';
try {
  browser = await chromium.launch({ headless: true });
  const page = await browser.newPage({ viewport: { width: 1440, height: 1100 } });
  const errors = []; page.on('pageerror', error => errors.push(error.message));
  let transferPosts = 0;
  await page.route('**/api/transfers', async route => {
    if (route.request().method() === 'POST') { transferPosts++; return route.abort(); }
    return route.continue();
  });
  stage = 'open console';
  await page.goto(origin);
  await page.getByLabel('Demo access code').fill(accessToken);
  stage = 'login';
  await page.getByRole('button', { name: 'Open settlement console' }).click();
  await expect(page.getByRole('heading', { name: 'Settlement, in view.' })).toBeVisible({ timeout: 60_000 });
  const quotes = [];
  for (const id of [1, 2, 3]) {
    stage = `LoB ${id} quote`;
    await page.getByLabel('Operate as').selectOption(String(id));
    await page.getByLabel('Amount', { exact: true }).fill('1');
    const response = page.waitForResponse(r => r.url().endsWith('/api/quotes') && r.request().method() === 'POST', { timeout: 60_000 });
    await page.getByRole('button', { name: 'Review transfer' }).click();
    const result = await response;
    if (result.status() !== 200) throw new Error('Live quote rejected');
    const quote = await result.json();
    await expect(page.getByRole('dialog')).toBeVisible();
    quotes.push({ lobId: id, amount: quote.amount, feeEth: quote.feeEth, maxFeeEth: quote.maxFeeEth, maxGasEth: quote.maxGasEth, maxTotalEth: quote.maxTotalEth });
    if (id === 1) await page.screenshot({ path: `${root}/runs/live-ui-confirm.png`, fullPage: true });
    await page.getByRole('button', { name: 'Cancel', exact: true }).click();
  }
  stage = 'balance and layout checks';
  await page.getByRole('button', { name: 'Refresh balances' }).click();
  const balances = await page.evaluate(async () => (await fetch('/api/balances')).json());
  await page.screenshot({ path: `${root}/runs/live-ui.png`, fullPage: true });
  await page.setViewportSize({ width: 390, height: 844 });
  if (!await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)) throw new Error('Mobile overflow');
  await page.screenshot({ path: `${root}/runs/live-ui-mobile.png`, fullPage: true });
  if (transferPosts || errors.length) throw new Error('Unexpected submission or browser error');
  const proof = { checkedAt: new Date().toISOString(), mode: 'live-read-only', transfersSubmitted: transferPosts, balances, quotes };
  writeFileSync(`${root}/runs/phase7-readonly-validation.json`, JSON.stringify(proof, null, 2) + '\n', { mode: 0o600 });
  console.log(JSON.stringify(proof, null, 2));
} catch (error) {
  let message = String(error.message).split(accessToken).join('[REDACTED]');
  for (const [key, value] of Object.entries(process.env)) if (/PRIVATE|PASSWORD|API_KEY|RPC_URL|ACCESS_TOKEN/.test(key) && value) message = message.split(value).join('[REDACTED]');
  console.error(`Live browser validation failed at ${stage}: ${message.slice(0, 700)}. No transfers submitted.`); process.exitCode = 1;
} finally { await browser?.close(); }
