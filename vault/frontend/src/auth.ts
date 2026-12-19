import { parseChallenge, parseKeyEnvelope, type Challenge, type KeyEnvelope, type VaultKeys } from './vault-crypto';
export interface User { id: string; username: string; role: 'user'; createdAt: number }
export interface AuthSession {
  user: User | null;
  csrfToken: string | null;
  registrationMode: 'open' | 'email';
  email?: string | null;
  usageAdmin?: boolean;
  usageAnalytics?: boolean;
  encryption: { enabled: true; mode: 'end-to-end'; searchEnabled: false };
  sessionExpiresAt: number | null;
  keyEnvelope: KeyEnvelope | null;
}
export interface TokenInfo { scope?: string; id: string; name: string; createdAt: number; expiresAt: number }
export class AuthError extends Error {
  constructor(message: string, readonly status?: number) { super(message); this.name = 'AuthError'; }
}

let current: AuthSession | undefined;
let vault: VaultKeys | undefined;
let revision = 0;
let locked = true;
const listeners = new Set<() => void>();
export function setAuthSession(session?: AuthSession, keys?: VaultKeys) {
  if (keys && (!session?.user || session.keyEnvelope?.vaultId !== keys.vaultId)) throw new AuthError('The unlocked key does not belong to this vault.');
  revision++; current = session; vault = keys; locked = !session?.user || !keys;
}
export function getVaultKeys(): VaultKeys { if (locked || !vault) throw new AuthError('Unlock your vault to continue.', 401); return vault; }
function sessionHeaders(): Record<string, string> {
  if (!current?.user || !current.csrfToken) throw new AuthError('Sign in again to continue.', 401);
  return { 'X-CSRF-Token': current.csrfToken, 'X-SurStor-Account': current.user.id };
}
export function accountHeaders(): Record<string, string> {
  if (locked || !current?.user || !current.csrfToken) throw new AuthError('Sign in again to continue. Your draft has not been submitted.', 401);
  return sessionHeaders();
}
export function lockAuthSession() { revision++; locked = true; vault = undefined; for (const listener of listeners) listener(); }
export function onSessionExpired(listener: () => void) { listeners.add(listener); return () => { listeners.delete(listener); }; }

function session(value: unknown): AuthSession {
  if (!value || typeof value !== 'object') throw new AuthError('The account service returned an unexpected response.');
  const raw = value as AuthSession;
  if (!['open', 'email'].includes(raw.registrationMode) || (raw.email != null && typeof raw.email !== 'string') || raw.encryption?.mode !== 'end-to-end'
    || raw.encryption.enabled !== true || raw.encryption.searchEnabled !== false
    || (raw.user !== null && (!raw.user || typeof raw.user.id !== 'string' || typeof raw.user.username !== 'string'
      || raw.user.role !== 'user' || typeof raw.user.createdAt !== 'number' || typeof raw.csrfToken !== 'string' || !raw.csrfToken || typeof raw.sessionExpiresAt !== 'number' || !raw.keyEnvelope))) {
    throw new AuthError('The account service returned an unexpected response.');
  }
  if (raw.keyEnvelope !== null) parseKeyEnvelope(raw.keyEnvelope);
  return raw;
}

export function createAuthClient(base = '/vault/', fetchRequest: typeof fetch = (...args) => globalThis.fetch(...args)) {
  async function request<T>(path: string, method = 'GET', body?: unknown, authenticated = true, allowLocked = false): Promise<T> {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 30_000);
    const requestRevision = revision;
    try {
      const response = await fetchRequest(`${base}api/auth/${path}`, {
        method, credentials: 'same-origin', cache: 'no-store', redirect: 'error', signal: controller.signal,
        headers: { Accept: 'application/json', ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}), ...(authenticated ? allowLocked ? sessionHeaders() : accountHeaders() : {}) },
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      });
      if (!response.ok) {
        void response.body?.cancel().catch(() => undefined);
        if (authenticated && requestRevision === revision && (response.status === 401 || response.status === 409)) lockAuthSession();
        const message = response.status === 429 ? 'Too many attempts. Wait a little before trying again.'
          : path === 'email/request' && response.status === 422 ? 'Enter a valid email address.'
          : path === 'email/request' ? 'Could not send a code. Try again in a minute.'
          : path === 'email/verify' && response.status === 400 ? 'The code is incorrect or expired. Try again or request another code.'
          : path === 'email/verify' && response.status === 403 ? 'Check your current password and request another code.'
          : path === 'email/verify' && response.status === 422 ? 'This address cannot be linked. Try another address.'
          : path === 'register' && response.status === 410 ? 'Verification expired. Please start again.'
          : path === 'login' && response.status === 401 ? 'Check your email or username and password.'
          : authenticated && [401, 409].includes(response.status) ? 'Your session has ended. Sign in again to continue.'
          : response.status === 403 ? 'This request was not allowed. Check your details or sign in again.'
          : path === 'register' ? 'Registration was not completed. Try signing in if you already have an account, or contact support.'
          : path === 'recover' || path === 'recovery/envelope' ? 'Recovery was not completed. Check your email or username and recovery code.'
          : path === 'password' ? 'The password was not changed. Check your current password and try again.'
          : response.status >= 500 ? 'The account service is temporarily unavailable. Try again shortly.'
          : 'The request was not completed. Check your details and try again.';
        throw new AuthError(message, response.status);
      }
      return await response.json() as T;
    } catch (error) {
      if (error instanceof AuthError) throw error;
      throw new AuthError('The request could not be confirmed. Check your connection before trying again.');
    } finally { clearTimeout(timeout); }
  }
  return {
    adminAccounts: () => request<{ accounts: { id: string; username: string; createdAt: number }[]; writeWarning: boolean }>('admin/accounts', 'POST', {}),
    adminUsage: <T>(accountId: string) => request<{ rows: T[]; conflicts: number }>('admin/usage', 'POST', { accountId }),
    session: async () => session(await request('session', 'GET', undefined, false)),
    challenge: async (username: string): Promise<Challenge> => parseChallenge(await request('challenge', 'POST', { username }, false)),
    login: async (username: string, authProof: string) => session(await request('login', 'POST', { username, authProof }, false)),
    requestCode: (email: string, purpose: 'signup' | 'link') =>
      request<{ challenge: string }>('email/request', 'POST', { email, purpose }, purpose === 'link'),
    verifyCode: (email: string, challenge: string, code: string) =>
      request<{ emailTicket: string }>('email/verify', 'POST', { email, purpose: 'signup', challenge, code }, false),
    linkEmail: (email: string, challenge: string, code: string, currentAuthProof: string) =>
      request<{ email: string }>('email/verify', 'POST', { email, purpose: 'link', challenge, code, currentAuthProof }),
    register: async (username: string, credentials: { emailTicket?: string; authProof: string; recoveryAuthProof: string; keyEnvelope: KeyEnvelope }) => session(await request('register', 'POST', { username, ...credentials }, false)),
    recoveryEnvelope: async (username: string, recoveryAuthProof: string) => {
      const result = await request<{ keyEnvelope: unknown }>('recovery/envelope', 'POST', { username, recoveryAuthProof }, false);
      return parseKeyEnvelope(result.keyEnvelope);
    },
    recover: async (username: string, recoveryAuthProof: string, credentials: { authProof: string; keyEnvelope: KeyEnvelope }) => session(await request('recover', 'POST', { username, recoveryAuthProof, ...credentials }, false)),
    logout: () => request<{ ok: boolean }>('logout', 'POST', {}, true, true),
    changePassword: (credentials: { currentAuthProof: string; authProof: string; keyEnvelope: KeyEnvelope }) => request<{ ok: boolean }>('password', 'POST', credentials),
    tokens: () => request<{ tokens: TokenInfo[] }>('tokens'),
    createSimpleKey: (name: string, publicKey: string) => request<{ token: string; info: TokenInfo }>('simple-keys', 'POST', { name, publicKey }),
    createUploadKey: (name: string) => request<{ token: string; info: TokenInfo }>('upload-keys', 'POST', { name }),
    createToken: (name: string) => request<{ token: string; info: TokenInfo }>('tokens', 'POST', { name }),
    revokeToken: (id: string) => request<{ ok: boolean }>(`tokens/${encodeURIComponent(id)}`, 'DELETE', {}),
  };
}
export const auth = createAuthClient();
