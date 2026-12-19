import { mkdir, writeFile, readFile } from 'node:fs/promises';
import { expect, test, type Page } from '@playwright/test';

test.beforeEach(async ({ context }) => {
  await context.route('**/*', async route => {
    const url = new URL(route.request().url());
    if (['http:', 'https:'].includes(url.protocol) && !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)) return route.abort('blockedbyclient');
    return route.continue();
  });
});

async function register(page: Page, username: string, password: string) {
  await page.getByRole('button', { name: 'Create account', exact: true }).click();
  await page.getByLabel('Username', { exact: true }).fill(username);
  await page.getByLabel('New password', { exact: true }).fill(password);
  await page.getByLabel('Confirm password', { exact: true }).fill(password);
  await page.getByRole('button', { name: 'Prepare my vault', exact: true }).click();
  const recoveryCode = await page.getByTestId('recovery-code').textContent();
  expect(recoveryCode).toMatch(/^[A-Za-z0-9_-]{43}$/);
  await expect(page.getByRole('button', { name: 'Create my account', exact: true })).toBeDisabled();
  await page.getByRole('checkbox', { name: /I saved my recovery code/ }).check();
  await page.getByRole('button', { name: 'Create my account', exact: true }).click();
  await expect(page.getByText('Connected', { exact: true })).toBeVisible({ timeout: 90_000 });
  return recoveryCode!;
}
async function unlock(page: Page, username: string, password: string) {
  const name = page.getByLabel('Email or username', { exact: true });
  if (await name.getAttribute('readonly') === null) await name.fill(username);
  await page.getByLabel('Password', { exact: true }).fill(password);
  await page.getByRole('button', { name: 'Unlock vault', exact: true }).click();
  await expect(page.getByText('Connected', { exact: true })).toBeVisible({ timeout: 90_000 });
}
async function signOut(page: Page) {
  await page.getByRole('button', { name: 'Account', exact: true }).click();
  await page.getByRole('button', { name: 'Sign out', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Unlock vault', exact: true })).toBeVisible();
}
async function save(page: Page, session: string, content: string) {
  await page.getByRole('button', { name: 'New artifact', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Save an artifact' });
  await dialog.getByLabel('Content', { exact: true }).fill(content);
  await dialog.getByLabel('Session', { exact: true }).fill(session);
  await dialog.getByLabel('Agent (optional)', { exact: true }).fill('private-client-agent');
  await dialog.getByRole('button', { name: 'Save artifact', exact: true }).click();
  await expect(dialog).not.toBeVisible({ timeout: 90_000 });
  await expect(page.getByTestId('artifact-content')).toHaveText(content);
}

test('user-held encryption survives unlock, password change and recovery without sending plaintext', async ({ page, browser }, testInfo) => {
  test.setTimeout(420_000);
  const username = `vault-e2e-${Date.now().toString(36)}`;
  const password = 'initial synthetic browser passphrase';
  const newPassword = 'changed synthetic browser passphrase';
  const recoveredPassword = 'recovered synthetic browser passphrase';
  const session = `Private browser session ${Date.now()}`;
  const first = 'Private cucumber launch plan\nThe confidential review is on October 22.\n<script>window.__vaultScriptRan=true</script>';
  const second = 'Private cucumber launch plan revised\nThe confidential review is on October 25.';
  const bodies: string[] = [];
  page.on('request', request => { if (request.method() !== 'GET') bodies.push(request.postData() || ''); });
  await page.goto('./');
  await expect(page.getByRole('heading', { name: 'Your work. Your keys.' })).toBeVisible();
  await page.setViewportSize({ width: 390, height: 844 });
  await page.screenshot({ path: testInfo.outputPath('vault-login-mobile.png'), fullPage: true });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true);
  await page.setViewportSize({ width: 1440, height: 1000 });
  const recoveryCode = await register(page, username, password);
  await save(page, session, first);
  const firstRow = page.getByTestId('artifact-row').filter({ hasText: 'Private cucumber launch plan' });
  await expect(firstRow).toHaveCount(1);
  const firstId = await firstRow.getAttribute('data-artifact-id');
  expect(firstId).toBeTruthy();
  await save(page, session, second);
  const revisedRow = page.getByTestId('artifact-row').filter({ hasText: 'Private cucumber launch plan revised' });
  await expect(revisedRow).toHaveCount(1);
  const secondId = await revisedRow.getAttribute('data-artifact-id');
  expect(secondId).toBeTruthy();
  await page.getByRole('button', { name: 'Verify integrity', exact: true }).click();
  await expect(page.getByText('Client content authentication', { exact: true })).toBeVisible();
  await expect(page.getByText('Integrity verified', { exact: true })).toBeVisible();
  await page.getByRole('checkbox', { name: `Compare artifact ${firstId}`, exact: true }).check();
  await page.getByRole('checkbox', { name: `Compare artifact ${secondId}`, exact: true }).check();
  await page.getByRole('button', { name: 'Compare selected', exact: true }).click();
  await expect(page.getByTestId('artifact-diff')).toContainText('October 22');
  await expect(page.getByTestId('artifact-diff')).toContainText('October 25');
  await page.keyboard.press('Escape');
  await page.getByRole('searchbox', { name: 'Search artifacts', exact: true }).fill('cucumber');
  const callsBeforeSearch = bodies.length;
  await page.getByRole('button', { name: 'Search', exact: true }).click();
  await expect(page.getByTestId('artifact-row')).toHaveCount(2);
  expect(bodies.slice(callsBeforeSearch).some(body => body.includes('cucumber'))).toBe(false);
  await page.getByRole('button', { name: `View artifact ${firstId}`, exact: true }).click();
  const downloadPending = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Export encrypted session', exact: true }).click();
  const download = await downloadPending; const text = await readFile((await download.path())!, 'utf8');
  expect(text).toContain('surstor-e2e/1'); expect(text).not.toContain(first); expect(text).not.toContain(session);
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.screenshot({ path: testInfo.outputPath('vault-workspace-desktop.png'), fullPage: true });
  expect(await page.evaluate(() => Reflect.get(window, '__vaultScriptRan'))).toBeUndefined();
  expect(await page.evaluate(() => Object.keys(localStorage))).toEqual([]);
  expect(await page.evaluate(() => Object.keys(sessionStorage))).toEqual([]);

  await page.reload();
  await expect(page.getByRole('heading', { name: 'Unlock your vault.' })).toBeVisible();
  await expect(page.getByTestId('artifact-content')).toHaveCount(0);
  await unlock(page, username, password);
  await page.getByRole('button', { name: `View artifact ${firstId}`, exact: true }).click();
  await expect(page.getByTestId('artifact-content')).toHaveText(first);

  // Simulate an expired session before dispatch; a draft must remain private and recoverable.
  let expireNextStore = true;
  await page.route('**/vault/mcp', async route => {
    const body = route.request().postDataJSON() as { method?: string; params?: { name?: string } };
    if (expireNextStore && body?.params?.name === 'surstor_store') { expireNextStore = false; return route.fulfill({ status: 409, contentType: 'application/json', body: '{"error":{"code":"SESSION_CHANGED","message":"Session changed"}}' }); }
    return route.fallback();
  });
  await page.getByRole('button', { name: 'New artifact', exact: true }).click();
  const draft = page.getByRole('dialog', { name: 'Save an artifact' });
  await draft.getByLabel('Content', { exact: true }).fill('Unsaved private draft survives unlock');
  await draft.getByLabel('Session', { exact: true }).fill(session);
  await draft.getByRole('button', { name: 'Save artifact', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Unlock your vault.' })).toBeVisible();
  await expect(draft).not.toBeVisible();
  await unlock(page, username, password);
  await expect(draft.getByLabel('Content', { exact: true })).toHaveValue('Unsaved private draft survives unlock');
  await draft.getByRole('button', { name: 'Cancel', exact: true }).click();

  await page.getByRole('button', { name: 'Account', exact: true }).click();
  const keyBackupPending = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Download encrypted key backup', exact: true }).click();
  const keyBackup = await keyBackupPending;
  const keyBackupText = await readFile((await keyBackup.path())!, 'utf8');
  const keyBackupJson = JSON.parse(keyBackupText) as Record<string, unknown>;
  expect(Object.keys(keyBackupJson).sort()).toEqual(['format', 'keyEnvelope', 'username']);
  expect(keyBackupJson.format).toBe('surstor-vault-key-backup/1');
  expect(keyBackupText).not.toContain(password); expect(keyBackupText).not.toContain(recoveryCode);
  expect(keyBackupText).not.toContain('authProof'); expect(keyBackupText).not.toContain('contentKey');
  await page.getByRole('tab', { name: 'API access', exact: true }).click();
  await page.getByLabel('Token name', { exact: true }).fill('Browser temporary client');
  await page.getByRole('button', { name: 'Create token', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Revoke token Browser temporary client', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Revoke token Browser temporary client', exact: true }).click();
  await expect(page.getByText('Token revoked.', { exact: true })).toBeVisible();
  await page.getByLabel('Token name', { exact: true }).fill('Revoked by password change');
  await page.getByRole('button', { name: 'Create token', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Revoke token Revoked by password change', exact: true })).toBeVisible();
  await page.getByRole('tab', { name: 'Security', exact: true }).click();
  await page.getByLabel('Current password', { exact: true }).fill(password);
  await page.getByLabel('New password', { exact: true }).fill(newPassword);
  await page.getByLabel('Confirm new password', { exact: true }).fill(newPassword);
  await page.getByRole('button', { name: 'Change password', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Unlock vault', exact: true })).toBeVisible();
  await unlock(page, username, newPassword);
  await page.getByRole('button', { name: 'Account', exact: true }).click();
  await page.getByRole('tab', { name: 'API access', exact: true }).click();
  await expect(page.getByText('No API tokens yet.', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Done', exact: true }).click();
  await page.getByRole('button', { name: `View artifact ${firstId}`, exact: true }).click();
  await expect(page.getByTestId('artifact-content')).toHaveText(first);
  await signOut(page);
  await page.getByRole('button', { name: 'Recover with a code', exact: true }).click();
  await page.getByLabel('Email or username', { exact: true }).fill(username);
  await page.getByLabel('Recovery code', { exact: true }).fill(recoveryCode);
  await page.getByLabel('New password', { exact: true }).fill(recoveredPassword);
  await page.getByLabel('Confirm password', { exact: true }).fill(recoveredPassword);
  await page.getByRole('button', { name: 'Recover vault', exact: true }).click();
  await expect(page.getByText(/Vault recovered\. Sign in/)).toBeVisible();
  await unlock(page, username, recoveredPassword);
  await page.getByRole('button', { name: `View artifact ${firstId}`, exact: true }).click();
  await expect(page.getByTestId('artifact-content')).toHaveText(first);

  const secondContext = await browser.newContext({ baseURL: testInfo.project.use.baseURL });
  const otherPage = await secondContext.newPage(); await otherPage.goto('./');
  const otherUsername = `${username}-b`;
  await register(otherPage, otherUsername, 'second account synthetic password');
  await expect(otherPage.getByTestId('artifact-row')).toHaveCount(0);
  await expect(otherPage.getByText(session, { exact: true })).toHaveCount(0);
  await save(otherPage, 'Another private session', 'Second user private material');
  await page.getByRole('button', { name: 'Refresh library', exact: true }).click();
  await expect(page.getByTestId('artifact-row')).toHaveCount(2);
  await expect(page.getByText('Second user private material', { exact: true })).toHaveCount(0);
  await secondContext.close();
  for (const forbidden of [password, newPassword, recoveredPassword, recoveryCode, first, second, session, 'private-client-agent', 'Private cucumber launch plan', 'The confidential review is on October', 'Unsaved private draft survives unlock']) {
    expect(bodies.some(body => body.includes(forbidden)), `No readable private value is sent to the server`).toBe(false);
  }
  await mkdir('.cache', { recursive: true, mode: 0o700 });
  await writeFile('.cache/vault-browser-state.json', JSON.stringify({ username, password: recoveredPassword, recoveryCode, session, firstId, secondId, first, second }), { mode: 0o600 });
  // Offline logout must immediately discard this tab's key and readable records.
  await page.route('**/vault/api/auth/logout', route => route.abort('failed'));
  await signOut(page);
  await expect(page.getByTestId('artifact-content')).toHaveCount(0);
  await expect(page.getByText(/The server session could not be ended/)).toBeVisible();
});
