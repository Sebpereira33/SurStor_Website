import type { StoreInput } from './types';

const encoder = new TextEncoder();
const decoder = new TextDecoder('utf-8', { fatal: true });
const ITERATIONS = 600_000;
const MAX_PLAINTEXT = 64 * 1024;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
type Bytes = Uint8Array<ArrayBuffer>;
export interface WrappedKey { iv: string; ciphertext: string }
export interface PasswordKdf { name: 'PBKDF2-SHA256'; iterations: 600000; salt: string }
export interface KeyEnvelope { version: 1; vaultId: string; kdf: PasswordKdf; password: WrappedKey; recovery: WrappedKey }
export interface Challenge { version: 1; vaultId: string; kdf: PasswordKdf }
export interface VaultKeys { vaultId: string; contentKey: CryptoKey; sessionKey: CryptoKey; uploadRoot: CryptoKey }
export interface EncryptedArtifact { format: 'surstor-e2e/1' | 'surstor-upload/1'; vaultId: string; recordId: string; sessionTag: string; iv: string; ciphertext: string }

function invalid(): never { throw new Error('Encrypted data could not be authenticated. It may be damaged or belong to another vault.'); }
function object(value: unknown): Record<string, unknown> { if (!value || typeof value !== 'object' || Array.isArray(value)) return invalid(); return value as Record<string, unknown>; }
function exact(value: Record<string, unknown>, keys: string[]) { if (Object.keys(value).some(key => !keys.includes(key)) || keys.some(key => !(key in value))) invalid(); }
function uuid(value: unknown): string { return typeof value === 'string' && UUID.test(value) ? value : invalid(); }
function encode(bytes: ArrayBuffer | Bytes): string {
  const view = bytes instanceof ArrayBuffer ? new Uint8Array(bytes) : bytes;
  let binary = ''; for (let offset = 0; offset < view.length; offset += 32_768) binary += String.fromCharCode(...view.subarray(offset, offset + 32_768));
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
function decode(value: unknown, length?: number): Bytes {
  if (typeof value !== 'string' || !/^[A-Za-z0-9_-]+$/.test(value) || value.length > 100_000) return invalid();
  let result: Bytes;
  try { result = Uint8Array.from(atob(value.replace(/-/g, '+').replace(/_/g, '/')), char => char.charCodeAt(0)); } catch { return invalid(); }
  if ((length !== undefined && result.length !== length) || encode(result) !== value) return invalid();
  return result;
}
function random(length: number): Bytes { return crypto.getRandomValues(new Uint8Array(length)); }
function parseKdf(value: unknown): PasswordKdf {
  const raw = object(value); exact(raw, ['name', 'iterations', 'salt']);
  if (raw.name !== 'PBKDF2-SHA256' || raw.iterations !== ITERATIONS) invalid();
  decode(raw.salt, 32); return raw as unknown as PasswordKdf;
}
export function parseChallenge(value: unknown): Challenge { const raw = object(value); exact(raw, ['version', 'vaultId', 'kdf']); if (raw.version !== 1) invalid(); uuid(raw.vaultId); parseKdf(raw.kdf); return raw as unknown as Challenge; }
export function parseKeyEnvelope(value: unknown): KeyEnvelope {
  const raw = object(value); exact(raw, ['version', 'vaultId', 'kdf', 'password', 'recovery']);
  if (raw.version !== 1) invalid(); uuid(raw.vaultId); parseKdf(raw.kdf);
  for (const name of ['password', 'recovery']) { const wrapped = object(raw[name]); exact(wrapped, ['iv', 'ciphertext']); decode(wrapped.iv, 12); decode(wrapped.ciphertext, 48); }
  return raw as unknown as KeyEnvelope;
}
async function hkdfKey(raw: Bytes, vaultId: string, label: string, algorithm: 'AES-GCM' | 'HMAC', usages: KeyUsage[]): Promise<CryptoKey> {
  const base = await crypto.subtle.importKey('raw', raw, 'HKDF', false, ['deriveKey']);
  return crypto.subtle.deriveKey({ name: 'HKDF', hash: 'SHA-256', salt: encoder.encode(vaultId), info: encoder.encode(label) }, base,
    algorithm === 'AES-GCM' ? { name: 'AES-GCM', length: 256 } : { name: 'HMAC', hash: 'SHA-256', length: 256 }, false, usages);
}
async function hkdfProof(raw: Bytes, vaultId: string, label: string): Promise<string> {
  const base = await crypto.subtle.importKey('raw', raw, 'HKDF', false, ['deriveBits']);
  return encode(await crypto.subtle.deriveBits({ name: 'HKDF', hash: 'SHA-256', salt: encoder.encode(vaultId), info: encoder.encode(label) }, base, 256));
}
async function vaultKeys(raw: Bytes, vaultId: string): Promise<VaultKeys> {
  const [contentKey, sessionKey, uploadRoot] = await Promise.all([
    hkdfKey(raw, vaultId, 'surstor/e2e/content/v1', 'AES-GCM', ['encrypt', 'decrypt']),
    hkdfKey(raw, vaultId, 'surstor/e2e/session/v1', 'HMAC', ['sign']),
    crypto.subtle.importKey('raw', raw, 'HKDF', false, ['deriveBits']),
  ]); return { vaultId, contentKey, sessionKey, uploadRoot };
}
function passwordLength(password: string) { if (password.length < 12 || password.length > 128) throw new Error('Use a password between 12 and 128 characters.'); }
export async function passwordCredentials(password: string, value: Challenge): Promise<{ authProof: string; wrappingKey: CryptoKey }> {
  const challenge = parseChallenge(value);
  const source = await crypto.subtle.importKey('raw', encoder.encode(password), 'PBKDF2', false, ['deriveBits']);
  const raw = new Uint8Array(await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt: decode(challenge.kdf.salt, 32), iterations: ITERATIONS }, source, 256));
  try {
    const [authProof, wrappingKey] = await Promise.all([hkdfProof(raw, challenge.vaultId, 'surstor/e2e/auth/v1'), hkdfKey(raw, challenge.vaultId, 'surstor/e2e/wrap/v1', 'AES-GCM', ['encrypt', 'decrypt'])]);
    return { authProof, wrappingKey };
  } finally { raw.fill(0); }
}
export async function recoveryCredentials(code: string, vaultId: string): Promise<{ recoveryAuthProof: string; wrappingKey: CryptoKey }> {
  uuid(vaultId); const raw = decode(code.trim(), 32);
  try { const [recoveryAuthProof, wrappingKey] = await Promise.all([hkdfProof(raw, vaultId, 'surstor/e2e/recovery-auth/v1'), hkdfKey(raw, vaultId, 'surstor/e2e/recovery-wrap/v1', 'AES-GCM', ['encrypt', 'decrypt'])]); return { recoveryAuthProof, wrappingKey }; }
  finally { raw.fill(0); }
}
async function wrap(raw: Bytes, key: CryptoKey, vaultId: string, purpose: 'password' | 'recovery'): Promise<WrappedKey> {
  const iv = random(12);
  return { iv: encode(iv), ciphertext: encode(await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: encoder.encode(`surstor/e2e/key/v1|${vaultId}|${purpose}`), tagLength: 128 }, key, raw)) };
}
async function unwrap(envelope: KeyEnvelope, key: CryptoKey, purpose: 'password' | 'recovery'): Promise<Bytes> {
  parseKeyEnvelope(envelope);
  try { const raw = new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: decode(envelope[purpose].iv, 12), additionalData: encoder.encode(`surstor/e2e/key/v1|${envelope.vaultId}|${purpose}`), tagLength: 128 }, key, decode(envelope[purpose].ciphertext, 48))); if (raw.length !== 32) invalid(); return raw; }
  catch { return invalid(); }
}
export async function unlockVault(envelope: KeyEnvelope, wrappingKey: CryptoKey): Promise<VaultKeys> { const raw = await unwrap(envelope, wrappingKey, 'password'); try { return await vaultKeys(raw, envelope.vaultId); } finally { raw.fill(0); } }
export async function prepareRegistration(password: string) {
  passwordLength(password); const vaultId = crypto.randomUUID(); const raw = random(32); const recoveryCode = encode(random(32));
  const kdf: PasswordKdf = { name: 'PBKDF2-SHA256', iterations: ITERATIONS, salt: encode(random(32)) };
  try {
    const [credentials, recovery] = await Promise.all([passwordCredentials(password, { version: 1, vaultId, kdf }), recoveryCredentials(recoveryCode, vaultId)]);
    const [passwordEnvelope, recoveryEnvelope, keys] = await Promise.all([wrap(raw, credentials.wrappingKey, vaultId, 'password'), wrap(raw, recovery.wrappingKey, vaultId, 'recovery'), vaultKeys(raw, vaultId)]);
    const keyEnvelope: KeyEnvelope = { version: 1, vaultId, kdf, password: passwordEnvelope, recovery: recoveryEnvelope };
    return { authProof: credentials.authProof, recoveryAuthProof: recovery.recoveryAuthProof, keyEnvelope, recoveryCode, keys };
  } finally { raw.fill(0); }
}
async function rewrapPassword(envelope: KeyEnvelope, raw: Bytes, newPassword: string) {
  passwordLength(newPassword); const kdf: PasswordKdf = { name: 'PBKDF2-SHA256', iterations: ITERATIONS, salt: encode(random(32)) };
  const credentials = await passwordCredentials(newPassword, { version: 1, vaultId: envelope.vaultId, kdf });
  const keyEnvelope: KeyEnvelope = { ...envelope, kdf, password: await wrap(raw, credentials.wrappingKey, envelope.vaultId, 'password') };
  return { authProof: credentials.authProof, keyEnvelope };
}
export async function preparePasswordChange(currentPassword: string, newPassword: string, envelope: KeyEnvelope) {
  const current = await passwordCredentials(currentPassword, { version: 1, vaultId: envelope.vaultId, kdf: envelope.kdf }); const raw = await unwrap(envelope, current.wrappingKey, 'password');
  try { return { currentAuthProof: current.authProof, ...await rewrapPassword(envelope, raw, newPassword) }; } finally { raw.fill(0); }
}
export async function prepareRecovery(newPassword: string, envelope: KeyEnvelope, wrappingKey: CryptoKey) {
  const raw = await unwrap(envelope, wrappingKey, 'recovery');
  try { return { ...await rewrapPassword(envelope, raw, newPassword), keys: await vaultKeys(raw, envelope.vaultId) }; } finally { raw.fill(0); }
}
export async function sessionTag(keys: VaultKeys, label: string): Promise<string> { return encode(await crypto.subtle.sign('HMAC', keys.sessionKey, encoder.encode(label))); }
function storeInput(value: unknown): StoreInput {
  const raw = object(value);
  if (Object.keys(raw).some(key => !['content', 'contentType', 'sessionId', 'agentId', 'modelVersion', 'usage'].includes(key)) || typeof raw.content !== 'string' || typeof raw.sessionId !== 'string' || !raw.sessionId) invalid();
  if (raw.contentType !== undefined && !['text', 'blob', 'tool-result', 'patch', 'model-output'].includes(String(raw.contentType))) invalid();
  if (raw.agentId !== undefined && typeof raw.agentId !== 'string' || raw.modelVersion !== undefined && typeof raw.modelVersion !== 'string') invalid();
  if (raw.usage !== undefined) for (const value of Object.values(object(raw.usage))) if (!((typeof value === 'number' && Number.isFinite(value) && value >= 0) || (typeof value === 'string' && /^\d+(?:\.\d+)?$/.test(value)))) invalid();
  return raw as unknown as StoreInput;
}
export function parseEncryptedArtifact(value: string): EncryptedArtifact {
  let raw: Record<string, unknown>; try { raw = object(JSON.parse(value)); } catch { return invalid(); }
  exact(raw, ['format', 'vaultId', 'recordId', 'sessionTag', 'iv', 'ciphertext']);
  if (raw.format !== 'surstor-e2e/1' && raw.format !== 'surstor-upload/1') invalid(); uuid(raw.vaultId); uuid(raw.recordId); decode(raw.sessionTag, 32); decode(raw.iv, 12);
  const bytes = decode(raw.ciphertext); if (bytes.length < 17 || bytes.length > MAX_PLAINTEXT + 16) invalid();
  return raw as unknown as EncryptedArtifact;
}
export async function encryptArtifact(keys: VaultKeys, value: StoreInput): Promise<EncryptedArtifact> {
  const input = storeInput(value); const plaintext = encoder.encode(JSON.stringify(input));
  if (plaintext.length > MAX_PLAINTEXT) throw new Error('This artifact is too large. Keep its content and metadata below 64 KiB.');
  const recordId = crypto.randomUUID(); const tag = await sessionTag(keys, input.sessionId!); const iv = random(12);
  try { return { format: 'surstor-e2e/1', vaultId: keys.vaultId, recordId, sessionTag: tag, iv: encode(iv), ciphertext: encode(await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: encoder.encode(`surstor/e2e/artifact/v1|${keys.vaultId}|${recordId}|${tag}`), tagLength: 128 }, keys.contentKey, plaintext)) }; }
  finally { plaintext.fill(0); }
}
// Derive a stable recipient lazily, so logins without agent uploads still work
// on platforms without X25519 support.
const recipients = new WeakMap<VaultKeys, Promise<{ privateKey: CryptoKey; publicKey: string }>>();
async function recipient(keys: VaultKeys) {
  const cached = recipients.get(keys);
  if (cached) return cached;
  const create = async () => {
    const seed = new Uint8Array(await crypto.subtle.deriveBits({ name: 'HKDF', hash: 'SHA-256',
      salt: encoder.encode(keys.vaultId), info: encoder.encode('surstor/agent/recipient/v1') }, keys.uploadRoot, 256));
    // RFC 8410 PKCS#8 prefix for the 32-byte X25519 private key.
    const der = new Uint8Array([48,46,2,1,0,48,5,6,3,43,101,110,4,34,4,32,...seed]);
    try {
      const key = await crypto.subtle.importKey('pkcs8', der, 'X25519', true, ['deriveBits']);
      const { x } = await crypto.subtle.exportKey('jwk', key);
      decode(x, 32);
      return { publicKey: x!, privateKey: await crypto.subtle.importKey('pkcs8', der, 'X25519', false, ['deriveBits']) };
    } finally { seed.fill(0); der.fill(0); }
  };
  const pending = create();
  recipients.set(keys, pending);
  return pending;
}
export async function uploadRecipient(keys: VaultKeys) {
  try { return (await recipient(keys)).publicKey; }
  catch { throw new Error('To use agent keys, open this dashboard in a browser with X25519 support.'); }
}
async function openUpload(keys: VaultKeys, envelope: EncryptedArtifact): Promise<StoreInput> {
  const bytes = decode(envelope.ciphertext);
  const peer = await crypto.subtle.importKey('raw', bytes.slice(0, 32), 'X25519', false, []);
  const secret = new Uint8Array(await crypto.subtle.deriveBits({ name: 'X25519', public: peer }, (await recipient(keys)).privateKey, 256));
  const aad = ['surstor-upload/1', keys.vaultId, envelope.recordId, envelope.sessionTag, encode(bytes.slice(0,32))].join('|');
  try {
    const key = await hkdfKey(secret, keys.vaultId, aad, 'AES-GCM', ['decrypt']);
    const plain = new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: decode(envelope.iv,12),
      additionalData: encoder.encode(aad) }, key, bytes.slice(32)));
    try {
      const event = object(JSON.parse(decoder.decode(plain)));
      return { content: JSON.stringify({ format: 'surstor-usage/1', event }), contentType: 'tool-result',
        sessionId: 'upload:' + envelope.sessionTag, agentId: 'encrypted-client' };
    } finally { plain.fill(0); }
  } finally { secret.fill(0); }
}
export async function decryptArtifact(keys: VaultKeys, value: EncryptedArtifact, outerSessionTag: string): Promise<StoreInput> {
  const envelope = parseEncryptedArtifact(JSON.stringify(value));
  if (envelope.vaultId !== keys.vaultId || envelope.sessionTag !== outerSessionTag) invalid();
  if (envelope.format === 'surstor-upload/1') return openUpload(keys, envelope);
  let plaintext: Bytes;
  try { plaintext = new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: decode(envelope.iv, 12), additionalData: encoder.encode(`surstor/e2e/artifact/v1|${keys.vaultId}|${envelope.recordId}|${envelope.sessionTag}`), tagLength: 128 }, keys.contentKey, decode(envelope.ciphertext))); } catch { return invalid(); }
  try { const input = storeInput(JSON.parse(decoder.decode(plaintext))); if (await sessionTag(keys, input.sessionId!) !== envelope.sessionTag) invalid(); return input; } catch { return invalid(); } finally { plaintext.fill(0); }
}
