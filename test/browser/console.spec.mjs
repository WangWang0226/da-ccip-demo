import { test, expect } from '@playwright/test';

test('a slow session check cannot overwrite a fresh login', async ({ page }) => {
  const errors = []; page.on('pageerror', error => errors.push(error.message));
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  await page.route('**/api/session', async route => { await gate; await route.continue(); });
  await page.goto('/');
  await page.getByLabel('Demo access code').fill('browser-test-access-code-not-a-real-secret');
  await expect(page.getByRole('button', { name: 'Open settlement console' })).toBeDisabled();
  release();
  await page.getByRole('button', { name: 'Open settlement console' }).click();
  await expect(page.getByRole('heading', { name: 'Settlement, in view.' })).toBeVisible();
  expect(errors).toEqual([]);
});

test('browser without a wallet settles each LoB and refreshes all six vault balances', async ({ page }) => {
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.goto('/');
  await expect(page.getByRole('heading', { name: /One token/ })).toBeVisible();
  await page.getByLabel('Demo access code').fill('browser-test-access-code-not-a-real-secret');
  await page.getByRole('button', { name: 'Open settlement console' }).click();
  await expect(page.getByRole('heading', { name: 'Settlement, in view.' })).toBeVisible();
  for (const id of [1, 2, 3]) {
    await page.getByLabel('Operate as').selectOption(String(id));
    await expect(page.locator(`.vault-row[data-lob="${id}"]`)).toHaveClass(/selected/);
    await page.getByLabel('Amount', { exact: true }).fill('1');
    await page.getByRole('button', { name: 'Review transfer' }).click();
    await expect(page.getByRole('dialog')).toContainText(`Send 1 TUSD from LoB ${id}`);
    await expect(page.locator('#quote-gas')).not.toHaveText('0.00000000 ETH');
    await page.getByRole('button', { name: 'Confirm & send' }).click();
    await expect(page.getByRole('dialog')).not.toBeVisible();
    await page.getByRole('button', { name: 'Refresh balances' }).click();
    await expect(async () => {
      await page.getByRole('button', { name: 'Refresh balances' }).click();
      await expect(page.locator('.transfer-item').filter({ hasText: `LoB ${id} · 1 TUSD` }).locator('.status')).toHaveText('Settlement completed');
    }).toPass({ timeout: 15_000 });
    await expect(page.locator(`.vault-row[data-lob="${id}"] [data-balance="source"]`)).toHaveText('989TUSD');
    await expect(page.locator(`.vault-row[data-lob="${id}"] [data-balance="destination"]`)).toHaveText('11TUSD');
    for (const other of [1, 2, 3].filter(other => other !== id)) {
      await expect(page.locator(`.vault-row[data-lob="${other}"] [data-balance="source"]`)).toHaveText(`${other < id ? 989 : 990}TUSD`);
      await expect(page.locator(`.vault-row[data-lob="${other}"] [data-balance="destination"]`)).toHaveText(`${other < id ? 11 : 10}TUSD`);
    }
  }
  await expect(page.getByRole('link', { name: 'Destination transaction' })).toHaveCount(3);
  await page.reload();
  await expect(page.locator('.transfer-item')).toHaveCount(3);
  await page.screenshot({ path: 'runs/browser-results/desktop.png', fullPage: true });
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(page.getByLabel('Operate as')).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await page.screenshot({ path: 'runs/browser-results/mobile.png', fullPage: true });
  await page.route('**/api/balances', async route => {
    const response = await route.fetch(); const data = await response.json();
    for (const lob of data.lobs) { lob.source = '989.123456789123456789'; lob.destination = '11.123456789123456789'; }
    await route.fulfill({ response, json: data });
  });
  await page.getByRole('button', { name: 'Refresh balances' }).click();
  await expect(page.locator('[data-balance="source"]').first()).toContainText('989.123456789123456789');
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await page.getByRole('button', { name: 'Sign out' }).click();
  await expect(page.getByLabel('Demo access code')).toBeVisible();
  expect(errors).toEqual([]);
});

test('unknown submission outcome recovers the same durable request after a reload', async ({ page }) => {
  await page.goto('/');
  await page.getByLabel('Demo access code').fill('browser-test-access-code-not-a-real-secret');
  await page.getByRole('button', { name: 'Open settlement console' }).click();
  await page.getByLabel('Amount', { exact: true }).fill('2');
  await page.getByRole('button', { name: 'Review transfer' }).click();
  let submittedId;
  let lostResponse;
  const responseLost = new Promise(resolve => { lostResponse = resolve; });
  await page.route('**/api/transfers', async route => {
    if (route.request().method() !== 'POST') return route.continue();
    submittedId = route.request().postDataJSON().requestId;
    await route.fetch();
    await route.abort('failed');
    lostResponse();
  });
  await page.getByRole('button', { name: 'Confirm & send' }).click();
  await responseLost;
  await expect(page.getByRole('button', { name: 'Recover previous submission' })).toBeVisible();
  await page.unroute('**/api/transfers');
  await page.reload();
  await expect(page.getByRole('button', { name: 'Recover previous submission' })).not.toBeVisible();
  await expect(page.locator(`[data-transfer-id="${submittedId}"]`)).toHaveCount(1);
  const matching = await page.evaluate(async id => (await (await fetch('/api/transfers')).json()).transfers.filter(t => t.id === id).length, submittedId);
  expect(matching).toBe(1);
});
