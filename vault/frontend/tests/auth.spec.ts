import { expect, test } from '@playwright/test';
import { accountHeaders, createAuthClient, getVaultKeys, lockAuthSession, onSessionExpired, setAuthSession, type AuthSession } from '../src/auth';
import { prepareRegistration } from '../src/vault-crypto';

test('OAuth consent stays account-bound and sends only the public recipient key on explicit approval', async () => {
  const prepared = await prepareRegistration('synthetic OAuth consent password');
  const session: AuthSession = { user: { id: crypto.randomUUID(), username: 'oauth-user', role: 'user', createdAt: Date.now() }, csrfToken: 'oauth-csrf', sessionExpiresAt: Date.now() + 86_400_000, registrationMode: 'open', encryption: { enabled: true, mode: 'end-to-end', searchEnabled: false }, keyEnvelope: prepared.keyEnvelope };
  const sent: { url: string; init: RequestInit }[] = [];
  const client = createAuthClient('/vault/', async (url, init) => {
    sent.push({ url: String(url), init: init! });
    return Response.json(String(url).endsWith('/request') ? { clientName: 'ChatGPT', clientId: 'test-client', scope: 'usage:write' } : { redirectUri: 'https://chatgpt.com/connector/oauth/test?code=synthetic' });
  });
  setAuthSession(session, prepared.keys);
  try {
    const id = 'oq_' + 'a'.repeat(43), recipient = 'b'.repeat(43);
    await client.oauthRequest(id);
    expect(sent).toHaveLength(1); // Describing permissions never approves or issues a credential.
    await client.oauthApprove(id, recipient);
    expect(JSON.parse(String(sent[1].init.body))).toEqual({ requestId: id, publicKey: recipient });
    await client.oauthDeny(id);
    expect(JSON.parse(String(sent[2].init.body))).toEqual({ requestId: id });
    for (const entry of sent) {
      const headers = new Headers(entry.init.headers);
      expect(headers.get('X-CSRF-Token')).toBe(session.csrfToken);
      expect(headers.get('X-SurStor-Account')).toBe(session.user!.id);
      expect(entry.init.credentials).toBe('same-origin');
      expect(entry.init.redirect).toBe('error');
      expect(String(entry.init.body)).not.toContain(prepared.authProof);
      expect(String(entry.init.body)).not.toContain(prepared.recoveryCode);
      expect(String(entry.init.body)).not.toContain('password');
    }
    lockAuthSession();
    await expect(client.oauthApprove(id, recipient)).rejects.toThrow('Sign in');
    expect(sent).toHaveLength(3);
  } finally { setAuthSession(); }
});

test('sends only derived proofs and wrapped keys, binds requests, and clears in-memory keys on expiry', async () => {
  const prepared = await prepareRegistration('a synthetic auth test password');
  const session: AuthSession = { user: { id: crypto.randomUUID(), username: 'test-account', role: 'user', createdAt: Date.now() }, csrfToken: 'synthetic-csrf', sessionExpiresAt: Date.now() + 86_400_000, registrationMode: 'open', encryption: { enabled: true, mode: 'end-to-end', searchEnabled: false }, keyEnvelope: prepared.keyEnvelope };
  const requests: { url: string; init: RequestInit }[] = [];
  let deny = false;
  const client = createAuthClient('/vault/', async (url, init) => {
    requests.push({ url: String(url), init: init! });
    if (deny) return new Response('private server details', { status: 409 });
    return Response.json(String(url).endsWith('/tokens') ? { tokens: [] } : session);
  });
  const result = await client.register('test-account', { authProof: prepared.authProof, recoveryAuthProof: prepared.recoveryAuthProof, keyEnvelope: prepared.keyEnvelope });
  expect(JSON.parse(String(requests[0].init.body))).toEqual({ username: 'test-account', authProof: prepared.authProof, recoveryAuthProof: prepared.recoveryAuthProof, keyEnvelope: prepared.keyEnvelope });
  expect(requests[0].init.body).not.toContain('a synthetic auth test password'); expect(requests[0].init.body).not.toContain(prepared.recoveryCode);
  setAuthSession(result, prepared.keys); expect(getVaultKeys()).toBe(prepared.keys);
  await client.tokens();
  const headers = new Headers(requests[1].init.headers);
  expect(headers.get('X-SurStor-Account')).toBe(session.user!.id); expect(headers.get('X-CSRF-Token')).toBe('synthetic-csrf');
  await client.revokeToken('synthetic-token-id');
  expect(requests[2].init.method).toBe('DELETE'); expect(requests[2].init.body).toBe('{}');
  expect(new Headers(requests[2].init.headers).get('Content-Type')).toBe('application/json');
  for (const request of requests) { expect(request.init.credentials).toBe('same-origin'); expect(request.init.cache).toBe('no-store'); expect(request.init.redirect).toBe('error'); }
  let expired = 0; const unsubscribe = onSessionExpired(() => { expired++; }); deny = true;
  await expect(client.tokens()).rejects.toThrow('session has ended');
  expect(expired).toBe(1); expect(() => getVaultKeys()).toThrow('Unlock'); expect(() => accountHeaders()).toThrow('Sign in');
  unsubscribe(); setAuthSession();
});

test('rejects sessions with downgraded encryption and never treats a cookie session as an unlocked vault', async () => {
  const prepared = await prepareRegistration('another synthetic test password');
  const session: AuthSession = { user: { id: crypto.randomUUID(), username: 'test-account', role: 'user', createdAt: Date.now() }, csrfToken: 'synthetic-csrf', sessionExpiresAt: Date.now() + 86_400_000, registrationMode: 'open', encryption: { enabled: true, mode: 'end-to-end', searchEnabled: false }, keyEnvelope: prepared.keyEnvelope };
  setAuthSession(session); expect(() => getVaultKeys()).toThrow();
  const client = createAuthClient('/vault/', async () => Response.json({ ...session, encryption: { enabled: true, mode: 'server-managed', searchEnabled: false } }));
  await expect(client.session()).rejects.toThrow('unexpected response');
  setAuthSession(session, prepared.keys); lockAuthSession(); expect(() => getVaultKeys()).toThrow(); setAuthSession();
});

test('logout can revoke in the background after local keys clear without locking a later sign-in', async () => {
  const prepared = await prepareRegistration('a synthetic logout test password');
  const session: AuthSession = { user: { id: crypto.randomUUID(), username: 'logout-account', role: 'user', createdAt: Date.now() }, csrfToken: 'old-csrf', sessionExpiresAt: Date.now() + 86_400_000, registrationMode: 'open', encryption: { enabled: true, mode: 'end-to-end', searchEnabled: false }, keyEnvelope: prepared.keyEnvelope };
  let finish!: (response: Response) => void; let sentHeaders: Headers | undefined;
  const client = createAuthClient('/vault/', async (_url, init) => { sentHeaders = new Headers(init?.headers); return new Promise<Response>(resolve => { finish = resolve; }); });
  setAuthSession(session, prepared.keys);
  const revocation = client.logout();
  setAuthSession(); expect(() => getVaultKeys()).toThrow();
  expect(sentHeaders?.get('X-CSRF-Token')).toBe('old-csrf');
  setAuthSession({ ...session, csrfToken: 'new-csrf' }, prepared.keys);
  finish(new Response(null, { status: 401 })); await expect(revocation).rejects.toThrow();
  expect(getVaultKeys()).toBe(prepared.keys); expect(accountHeaders()['X-CSRF-Token']).toBe('new-csrf');
  setAuthSession();
});
