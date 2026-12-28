import { expect, test } from '@playwright/test';
import { createHash, randomBytes, randomUUID } from 'node:crypto';

// Only the isolated Docker harness enables this synthetic, pre-registered client.
test('OAuth discovery, explicit consent, token exchange through nginx and revocation', async ({ page, browser }) => {
  test.setTimeout(180000);
  const origin = 'http://127.0.0.1:18081';
  const redirect = 'https://chatgpt.com/connector/oauth/surstor-test';
  const resource = origin + '/vault/api/usage-mcp';
  const clientId = 'surstor-chatgpt-test';
  const secret = 'synthetic-only-oauth-secret-00000000000000';
  const verifier = randomBytes(32).toString('base64url');
  const challenge = createHash('sha256').update(verifier).digest('base64url');
  const params = new URLSearchParams({ response_type: 'code', client_id: clientId, redirect_uri: redirect,
    scope: 'usage:write', resource, state: 'synthetic-state', code_challenge: challenge, code_challenge_method: 'S256',
    ui_locales: 'en-US' });
  const authorize = origin + '/vault/oauth/authorize?' + params;
  await page.route(redirect + '**', route => route.fulfill({ contentType: 'text/html', body: '<p>Synthetic OAuth callback</p>' }));
  const remote = await browser.newContext();
  try {
    const discovery = await remote.request.get(origin + '/.well-known/oauth-authorization-server');
    expect(discovery.status()).toBe(200);
    const issuer = await discovery.json();
    expect(issuer.token_endpoint_auth_methods_supported).toEqual(['client_secret_basic']);
    expect(issuer.grant_types_supported).toEqual(['authorization_code', 'refresh_token']);
    expect(issuer.revocation_endpoint).toBe(origin + '/vault/oauth/revoke');
    const metadata = await remote.request.get(origin + '/.well-known/oauth-protected-resource/vault/api/usage-mcp');
    expect((await metadata.json()).resource).toBe(resource);
    const denied = await remote.request.post(resource, { data: { jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} } });
    expect(denied.status()).toBe(401);
    expect(denied.headers()['www-authenticate']).toContain('oauth-protected-resource');
    await page.goto(authorize);
    await page.getByRole('button', { name: 'Create account', exact: true }).click();
    const username = `oauth-${randomUUID().slice(0, 12)}@example.com`;
    const password = `synthetic-${randomUUID()}`;
    await page.getByLabel('Email address', { exact: true }).fill(username);
    await page.getByLabel('New password', { exact: true }).fill(password);
    await page.getByLabel('Confirm password', { exact: true }).fill(password);
    await page.getByRole('button', { name: 'Continue', exact: true }).click();
    await page.getByRole('checkbox').check();
    await page.getByRole('button', { name: 'Create my account' }).click();
    await expect(page.getByRole('heading', { name: 'Connect ChatGPT to SurStor' })).toBeVisible();
    await expect(page.getByText(username, { exact: true })).toBeVisible();
    await page.getByRole('button', { name: 'Cancel', exact: true }).click();
    await expect(page).toHaveURL(/error=access_denied/);
    expect(new URL(page.url()).searchParams.get('state')).toBe('synthetic-state');

    await page.goto(authorize);
    await page.getByLabel('Password', { exact: true }).fill(password);
    await page.getByRole('button', { name: 'Unlock vault', exact: true }).click();
    await expect(page.getByRole('button', { name: 'Allow usage reporting' })).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await page.getByRole('button', { name: 'Allow usage reporting' }).click();
    await expect(page).toHaveURL(/code=oc_/);
    const callback = new URL(page.url());
    expect(callback.searchParams.get('iss')).toBe(origin);
    expect(callback.searchParams.get('state')).toBe('synthetic-state');
    const tokenArgs = { headers: { Authorization: 'Basic ' + Buffer.from(clientId + ':' + secret).toString('base64') },
      form: { grant_type: 'authorization_code', code: callback.searchParams.get('code')!, redirect_uri: redirect,
        code_verifier: verifier, resource } };
    const exchanged = await remote.request.post(origin + '/vault/oauth/token', tokenArgs);
    expect(exchanged.status()).toBe(200);
    expect(exchanged.headers()['cache-control']).toContain('no-store');
    let credential = await exchanged.json();
    expect(credential.scope).toBe('usage:write');
    expect(credential.expires_in).toBeGreaterThan(0); expect(credential.expires_in).toBeLessThanOrEqual(900);
    expect((await remote.request.post(origin + '/vault/oauth/token', tokenArgs)).status()).toBe(400);
    const call = (name: string) => remote.request.post(resource, { headers: { Authorization: 'Bearer ' + credential.access_token },
      data: { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name, arguments: {} } } });
    const check = await call('surstor_check_connection');
    expect(check.status()).toBe(200); expect((await check.json()).result.isError).toBe(false);
    expect((await call('surstor_list')).status()).toBe(403);
    const oldAccess = credential.access_token;
    const renew = await remote.request.post(origin + '/vault/oauth/token', { headers: tokenArgs.headers,
      form: { grant_type: 'refresh_token', refresh_token: credential.refresh_token, resource } });
    expect(renew.status()).toBe(200);
    const replacement = await renew.json();
    expect(replacement.refresh_token).not.toBe(credential.refresh_token);
    expect(replacement.access_token).not.toBe(oldAccess);
    credential = replacement;
    expect((await call('surstor_check_connection')).status()).toBe(200);
    expect((await remote.request.post(resource, { headers: { Authorization: 'Bearer ' + oldAccess },
      data: { jsonrpc: '2.0', id: 3, method: 'tools/list', params: {} } })).status()).toBe(401);
    await page.goto(origin + '/vault/');
    await page.getByLabel('Password', { exact: true }).fill(password);
    await page.getByRole('button', { name: 'Unlock vault', exact: true }).click();
    await page.getByRole('navigation').getByRole('button', { name: 'Connect & import' }).click();
    await page.locator('.agent-row').filter({ hasText: 'ChatGPT OAuth' }).getByRole('button', { name: 'Revoke', exact: true }).click();
    await page.getByRole('button', { name: 'Confirm revoke', exact: true }).click();
    expect((await call('surstor_check_connection')).status()).toBe(401);
    expect((await remote.request.post(origin + '/vault/oauth/token', { headers: tokenArgs.headers,
      form: { grant_type: 'refresh_token', refresh_token: credential.refresh_token, resource } })).status()).toBe(400);
    // The proxy must retain Basic authentication for revocation as well as token exchange.
    expect((await remote.request.post(origin + '/vault/oauth/revoke', { headers: tokenArgs.headers,
      form: { token: credential.refresh_token } })).status()).toBe(200);

    // Reconnecting requires fresh consent and must leave the previous grant revoked.
    const revoked = credential;
    const nextVerifier = randomBytes(32).toString('base64url');
    const nextState = randomUUID();
    params.set('state', nextState);
    params.set('code_challenge', createHash('sha256').update(nextVerifier).digest('base64url'));
    await page.goto(origin + '/vault/oauth/authorize?' + params);
    await page.getByLabel('Password', { exact: true }).fill(password);
    await page.getByRole('button', { name: 'Unlock vault', exact: true }).click();
    await expect(page.getByText(username, { exact: true })).toBeVisible();
    await page.getByRole('button', { name: 'Allow usage reporting' }).click();
    await expect(page).toHaveURL(/code=oc_/);
    const nextCallback = new URL(page.url());
    expect(nextCallback.searchParams.get('state')).toBe(nextState);
    const reconnect = await remote.request.post(origin + '/vault/oauth/token', {
      headers: tokenArgs.headers, form: { ...tokenArgs.form,
        code: nextCallback.searchParams.get('code')!, code_verifier: nextVerifier }
    });
    expect(reconnect.status()).toBe(200);
    credential = await reconnect.json();
    expect((await remote.request.post(origin + '/vault/oauth/token', { headers: tokenArgs.headers,
      form: { grant_type: 'refresh_token', refresh_token: revoked.refresh_token, resource } })).status()).toBe(400);
    expect((await call('surstor_check_connection')).status()).toBe(200);
    expect((await remote.request.post(origin + '/vault/oauth/revoke', { headers: tokenArgs.headers,
      form: { token: credential.refresh_token } })).status()).toBe(200);
    expect((await call('surstor_check_connection')).status()).toBe(401);
  } finally { await remote.close(); }
});
