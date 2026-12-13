import { expect, test } from '@playwright/test';
import { decryptArtifact, encryptArtifact, parseChallenge, parseEncryptedArtifact, passwordCredentials, preparePasswordChange, prepareRecovery, prepareRegistration, recoveryCredentials, sessionTag, unlockVault } from '../src/vault-crypto';

const password = 'a unique synthetic passphrase';
const input = { content: 'Private launch note: cucumber-bluebird', sessionId: 'Confidential product plan', contentType: 'text' as const, agentId: 'private-assistant', modelVersion: 'private-model', usage: { input: 120, output: '41' } };

test('encrypts content and metadata with nonextractable browser keys and randomized authenticated records', async () => {
  const prepared = await prepareRegistration(password);
  const first = await encryptArtifact(prepared.keys, input);
  const second = await encryptArtifact(prepared.keys, input);
  expect(first.iv).not.toBe(second.iv); expect(first.recordId).not.toBe(second.recordId); expect(first.ciphertext).not.toBe(second.ciphertext);
  expect(first.sessionTag).toBe(second.sessionTag);
  for (const secret of [input.content, input.sessionId, input.agentId, input.modelVersion, password, prepared.recoveryCode]) expect(JSON.stringify(first)).not.toContain(secret);
  expect(prepared.keys.contentKey.extractable).toBe(false); expect(prepared.keys.sessionKey.extractable).toBe(false);
  await expect(crypto.subtle.exportKey('raw', prepared.keys.contentKey)).rejects.toThrow();
  const credentials = await passwordCredentials(password, { version: 1, vaultId: prepared.keyEnvelope.vaultId, kdf: prepared.keyEnvelope.kdf });
  expect(credentials.authProof).toBe(prepared.authProof);
  const unlocked = await unlockVault(prepared.keyEnvelope, credentials.wrappingKey);
  await expect(decryptArtifact(unlocked, first, first.sessionTag)).resolves.toEqual(input);
});

test('password changes and recovery rewrap the same vault without changing its content keys', async () => {
  const prepared = await prepareRegistration(password);
  const encrypted = await encryptArtifact(prepared.keys, input);
  const nextPassword = 'a different synthetic passphrase';
  const changed = await preparePasswordChange(password, nextPassword, prepared.keyEnvelope);
  expect(changed.currentAuthProof).toBe(prepared.authProof); expect(changed.authProof).not.toBe(prepared.authProof);
  expect(changed.keyEnvelope.kdf.salt).not.toBe(prepared.keyEnvelope.kdf.salt);
  expect(changed.keyEnvelope.recovery).toEqual(prepared.keyEnvelope.recovery);
  const next = await passwordCredentials(nextPassword, { version: 1, vaultId: changed.keyEnvelope.vaultId, kdf: changed.keyEnvelope.kdf });
  const unlocked = await unlockVault(changed.keyEnvelope, next.wrappingKey);
  await expect(decryptArtifact(unlocked, encrypted, encrypted.sessionTag)).resolves.toEqual(input);
  const wrong = await passwordCredentials(password, { version: 1, vaultId: changed.keyEnvelope.vaultId, kdf: changed.keyEnvelope.kdf });
  await expect(unlockVault(changed.keyEnvelope, wrong.wrappingKey)).rejects.toThrow('could not be authenticated');
  const recovery = await recoveryCredentials(prepared.recoveryCode, prepared.keyEnvelope.vaultId);
  expect(recovery.recoveryAuthProof).toBe(prepared.recoveryAuthProof);
  expect(recovery.recoveryAuthProof).not.toBe(prepared.authProof);
  const recovered = await prepareRecovery('the recovered synthetic password', changed.keyEnvelope, recovery.wrappingKey);
  expect(recovered.keyEnvelope.recovery).toEqual(prepared.keyEnvelope.recovery);
  await expect(decryptArtifact(recovered.keys, encrypted, encrypted.sessionTag)).resolves.toEqual(input);
});

test('rejects another vault, wrong session binding, tampered ciphertext and record identities', async () => {
  const prepared = await prepareRegistration(password); const other = await prepareRegistration('another account passphrase');
  const encrypted = await encryptArtifact(prepared.keys, input);
  await expect(decryptArtifact(other.keys, encrypted, encrypted.sessionTag)).rejects.toThrow();
  await expect(decryptArtifact(prepared.keys, encrypted, await sessionTag(prepared.keys, 'Wrong session'))).rejects.toThrow();
  await expect(decryptArtifact(prepared.keys, { ...encrypted, recordId: crypto.randomUUID() }, encrypted.sessionTag)).rejects.toThrow();
  await expect(decryptArtifact(prepared.keys, { ...encrypted, ciphertext: `${encrypted.ciphertext[0] === 'A' ? 'B' : 'A'}${encrypted.ciphertext.slice(1)}` }, encrypted.sessionTag)).rejects.toThrow();
  expect(() => parseEncryptedArtifact(JSON.stringify({ ...encrypted, iv: `${encrypted.iv}=` }))).toThrow();
  expect(() => parseEncryptedArtifact(JSON.stringify({ ...encrypted, format: 'plaintext' }))).toThrow();
  expect(() => parseEncryptedArtifact(JSON.stringify({ ...encrypted, injected: 'unexpected' }))).toThrow();
});

test('enforces the fixed KDF policy and UTF-8 payload limit before encryption', async () => {
  const prepared = await prepareRegistration(password);
  expect(() => parseChallenge({ version: 1, vaultId: prepared.keys.vaultId, kdf: { ...prepared.keyEnvelope.kdf, iterations: 1 } })).toThrow();
  await expect(encryptArtifact(prepared.keys, { ...input, content: '𐍈'.repeat(17_000) })).rejects.toThrow('64 KiB');
  await expect(prepareRegistration('short')).rejects.toThrow('12 and 128');
  await expect(recoveryCredentials('invalid recovery code', prepared.keys.vaultId)).rejects.toThrow();
});
