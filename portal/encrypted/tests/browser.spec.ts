import { expect, test } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import { mkdir } from 'node:fs/promises';

test('real encrypted account imports, compares, verifies, locks and isolates usage', async ({ page, browser }) => {
  test.setTimeout(420000);
  await mkdir('/tmp/review', { recursive: true });
  const username = `test-${randomUUID().slice(0, 12)}@example.com`;
  const password = `synthetic-${randomUUID()}`;
  const wire: string[] = [];
  page.on('request', request => { if (request.url().endsWith('/vault/mcp') && request.postData()?.includes('surstor_store')) wire.push(request.postData()!); });
  await page.goto('/');
  await expect(page.getByRole('heading', { level: 1 })).toContainText('Your models.');
  await page.route('**/healthz', route => route.fulfill({ status: 503 }));
  await page.getByRole('link', { name: 'Sign in', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Try again' })).toBeVisible();
  await page.unroute('**/healthz');
  await page.getByRole('button', { name: 'Try again' }).click();
  await expect(page).toHaveURL(/\/vault\/$/);
  await page.goto('/');
  await page.getByRole('link', { name: 'Sign in', exact: true }).click();
  await expect(page).toHaveURL(/\/vault\/$/);
  await expect(page.getByLabel('Email or username', { exact: true })).toBeVisible();
  for (const route of ['dashboard-config', 'agent-session', 'events', 'check-connection']) {
    const retired = await page.request.post('/api/' + route);
    expect(retired.status()).toBe(410);
  }
  await page.getByRole('button', { name: 'Create account', exact: true }).click();
  await page.getByLabel('Email address', { exact: true }).fill(username);
  await page.getByLabel('New password', { exact: true }).fill(password);
  await page.getByLabel('Confirm password', { exact: true }).fill(password);
  await page.getByRole('button', { name: 'Continue', exact: true }).click();
  await page.getByRole('checkbox').check();
  await page.getByRole('button', { name: 'Create my account' }).click();
  await expect(page.getByRole('heading', { name: 'Your private usage starts here.' })).toBeVisible();
  const events = [
    { version: 1, event_id: randomUUID(), occurred_at: new Date().toISOString(), provider: 'anthropic', model: 'synthetic-model-a', integration: 'claude-code', usage_source: 'harness_event', usage_status: 'reported', input_tokens: 1200, output_tokens: 200, cache_read_tokens: 1000, cache_write_tokens: 100, cost: { amount: '0.123456', currency: 'USD', kind: 'provider_reported', pricing_version: null } },
    { version: 1, event_id: randomUUID(), occurred_at: new Date().toISOString(), provider: 'local', model: 'synthetic-model-b', integration: 'local-agent', usage_source: 'inference_server', usage_status: 'reported', input_tokens: 600, output_tokens: 100, cost: null },
  ];
  async function importEvents(batch = events) {
    await page.getByRole('navigation').getByRole('button', { name: 'Connect & import' }).click();
    const chooser = page.waitForEvent('filechooser');
    await page.locator('input[type=file]').click();
    await (await chooser).setFiles({ name: 'synthetic.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(batch)) });
    await page.getByRole('button', { name: `Encrypt and save ${batch.length} events` }).click();
  }
  await page.getByRole('navigation').getByRole('button', { name: 'Connect & import' }).click();
  await page.getByRole('button', { name: 'Generate API key' }).click();
  const key = page.getByLabel('Upload-only API key');
  await expect(key).toBeVisible();
  expect(await key.inputValue()).toMatch(/^ssm_[A-Za-z0-9_-]{43}[.][A-Za-z0-9_-]{43}$/);
  await expect(page.getByRole('button', {name:'Copy URL'})).toBeVisible();
  await expect(page.getByRole('button', {name:'Copy install'})).toHaveCount(0);
  const remote = await browser.newContext();
  const check = () => remote.request.post(new URL('/vault/api/usage-mcp', page.url()).href, {
    headers: { Authorization: 'Bearer ' + secret },
    data: { jsonrpc:'2.0', id:1, method:'tools/call', params:{ name:'surstor_check_connection', arguments:{} } },
  });
  const secret = await key.inputValue();
  expect((await check()).status()).toBe(200);
  await page.getByRole('button', { name: 'Done', exact: true }).click();
  await page.getByRole('button', { name: 'Revoke', exact: true }).click();
  await page.getByRole('button', { name: 'Confirm revoke' }).click();
  await expect(page.getByText('Active upload keys')).toHaveCount(0);
  expect((await check()).status()).toBe(401);
  await remote.close();
  await page.getByRole('button', { name: /Automatic/ }).click();
  await expect(page.getByRole('button', {name:'Copy install'})).toBeVisible();
  await page.getByRole('button', { name: 'Generate API key' }).click();
  await expect(key).toBeVisible();
  expect((await key.inputValue()).split('.').length).toBe(3);
  await page.getByRole('button', { name: 'Done', exact: true }).click();
  await expect(key).toHaveCount(0);
  await page.getByRole('button', { name: 'Revoke', exact: true }).click();
  await page.getByRole('button', { name: 'Confirm revoke' }).click();
  await expect(page.getByText('Active upload keys')).toHaveCount(0);
  await importEvents();
  await expect(page.getByRole('status').filter({ hasText: '2 events saved' })).toBeVisible();
  expect(wire).toHaveLength(2);
  expect(wire.join('')).not.toContain('synthetic-model');
  expect(wire.join('')).not.toContain('input_tokens');
  await expect(page.locator('.sr-summary')).toContainText('2,100');
  await expect(page.locator('.sr-summary')).toContainText('83.3%');
  await expect(page.locator('.sr-models tbody tr')).toHaveCount(2);
  await page.getByRole('combobox', { name: 'Period', exact: true }).selectOption('90');
  await expect(page.locator('.sr-bars button')).toHaveCount(90);
  await page.getByRole('combobox', { name: 'Model', exact: true }).selectOption({index:1});
  await expect(page.locator('.sr-models tbody tr')).toHaveCount(1);
  await page.getByRole('button', { name: 'Reset', exact: true }).click();
  await page.getByRole('button', { name: 'Price', exact: true }).click();
  await expect(page.getByText('0.123456 USD across 1 priced event')).toBeVisible();
  await page.getByRole('button', { name: 'View event' }).first().click();
  await expect(page.getByRole('heading', { name: 'Event details' })).toBeFocused();
  await page.getByRole('button', { name: 'Verify stored evidence' }).click();
  await expect(page.getByRole('status').filter({ hasText: 'Content authentication and stored evidence verified' })).toBeVisible();
  await page.screenshot({ path: '/tmp/review/desktop.png', fullPage: true });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.screenshot({ path: '/tmp/review/mobile.png', fullPage: true });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await expect(page.locator('.usage-table-wrap')).toBeVisible();
  expect(await page.locator('.usage-table-wrap').evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
  await page.getByRole('button', { name: 'Close', exact: true }).click();
  await expect(page.getByRole('button', { name: 'View event' }).first()).toBeFocused();
  await page.setViewportSize({ width: 1440, height: 1000 });
  await importEvents();
  await expect(page.getByRole('status').filter({ hasText: '0 events saved. 2 already stored events skipped.' })).toBeVisible();
  expect(wire).toHaveLength(2);
  await page.getByRole('button', { name: 'Lock', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Model usage' })).not.toBeVisible();
  await page.getByLabel('Password', { exact: true }).fill(password);
  await page.getByRole('button', { name: 'Unlock vault', exact: true }).click();
  await expect(page.getByText('2 / 2,000 stored records · pilot capacity')).toBeVisible();
  expect(await page.evaluate(() => JSON.stringify({ local: { ...localStorage }, session: { ...sessionStorage } }))).not.toContain('synthetic-model');
  await importEvents(Array.from({ length: 19 }, () => ({
    ...events[0], event_id: randomUUID(), model: 'm'.repeat(128), integration: 't'.repeat(128),
    input_tokens: 1000000000, output_tokens: 1000000000
  })));
  await expect(page.getByText('21 / 2,000 stored records · pilot capacity')).toBeVisible();
  await page.setViewportSize({ width: 320, height: 800 });
  await expect(page.getByRole('button', { name: 'View event' })).toHaveCount(20);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  expect(await page.locator('.usage-table-wrap').evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
  await page.getByRole('button', { name: 'View event' }).first().press('Enter');
  await expect(page.getByRole('heading', { name: 'Event details' })).toBeFocused();
  await page.getByRole('button', { name: 'Next', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Event details' })).toHaveCount(0);
  await page.getByRole('button', { name: 'Sign out', exact: true }).click();
  await expect(page.getByLabel('Email or username', { exact: true })).toBeVisible();
  // A different browser session must see a login, never the first user's statistics.
  const second = await browser.newContext(); const other = await second.newPage();
  await other.goto('http://127.0.0.1:18081/vault/');
  await expect(other.getByLabel('Email or username', { exact: true })).toBeVisible();
  await expect(other.getByText('synthetic-model-a')).toHaveCount(0);
  await second.close();
});
