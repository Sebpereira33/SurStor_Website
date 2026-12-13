import { expect, test } from '@playwright/test';
import { createSurStorApi } from '../src/api';
import { createEncryptedApi, localDiff } from '../src/encrypted-api';
import { prepareRegistration, type VaultKeys } from '../src/vault-crypto';
import type { StoreInput } from '../src/types';

type Stored = { id: string; content: string; contentType: string; sessionId: string; agentId: string; timestamp: number };
type Rpc = { id?: number; method: string; params?: { name?: string; arguments?: Record<string, unknown> } };
const names = ['list', 'retrieve', 'sessions', 'store', 'verify', 'export'].map(name => `surstor_${name}`);

function harness(keys: VaultKeys) {
  const calls: Rpc[] = [];
  const records: Stored[] = [];
  let currentKeys: VaultKeys | undefined = keys;
  let held: Promise<void> | undefined;
  let wrongId = false;
  let savedExport: unknown;
  const fetch: typeof globalThis.fetch = async (_input, init) => {
    const call: Rpc = JSON.parse(String(init?.body)); calls.push(call);
    const reply = (result: unknown) => Response.json({ jsonrpc: '2.0', id: call.id, result });
    const tool = (value: unknown) => reply({ structuredContent: value });
    if (call.method === 'initialize') return reply({ protocolVersion: '2025-06-18' });
    if (call.method === 'notifications/initialized') return new Response(null, { status: 202 });
    if (call.method === 'tools/list') return reply({ tools: names.map(name => ({ name })) });
    const args = call.params?.arguments ?? {};
    const matching = records.filter(record => !args.sessionId || record.sessionId === args.sessionId);
    if (call.params?.name === 'surstor_store') {
      const id = (records.length + 1).toString(16).padStart(64, '0');
      records.push({ ...args, id, timestamp: 1_800_000_000_000 + records.length } as Stored);
      return tool({ id, shortId: `ss_${id.slice(0, 12)}`, cell1Id: 'c'.repeat(64) });
    }
    if (call.params?.name === 'surstor_list') {
      const offset = Number(args.offset ?? 0); const limit = Number(args.limit ?? 20);
      return tool({ items: matching.slice(offset, offset + limit).map(record => ({ ...record, shortId: `ss_${record.id.slice(0, 12)}`, costUsd: '987.00' })), total: matching.length, offset, limit });
    }
    if (call.params?.name === 'surstor_retrieve') {
      if (held) await held;
      const record = records.find(record => record.id === args.id)!;
      return tool({ content: record.content, metadata: { cell2Id: wrongId ? 'f'.repeat(64) : record.id, cell1Id: 'c'.repeat(64), sessionId: record.sessionId, agentId: 'encrypted-client', timestamp: record.timestamp, costUsd: '987.00', modelVersion: 'untrusted-server-label' } });
    }
    if (call.params?.name === 'surstor_sessions') {
      const tags = [...new Set(records.map(record => record.sessionId))];
      return tool({ items: tags.map(sessionId => {
        const rows = records.filter(record => record.sessionId === sessionId);
        return { sessionId, head: rows.at(-1)!.id, count: rows.length, artifactCount: rows.length, totalCostUsd: '987.00', unpricedCount: 0, created: rows[0].timestamp, updated: rows.at(-1)!.timestamp };
      }) });
    }
    if (call.params?.name === 'surstor_verify') return tool({ valid: true, checks: { branchRef: true, chain: true, schedule: true, signature: true } });
    if (call.params?.name === 'surstor_export') {
      savedExport = { format: 'surstor-export/1', sessionId: args.sessionId, exportedAt: 1_800_000_000_000,
        session: { 'session-id': args.sessionId }, schedules: {}, artifacts: matching.map(record => ({
          cell1: { content: record.content, 'content-type': 'text' },
          cell2: { 'session-id': record.sessionId, signature: 'original-signed-ciphertext-evidence', 'branch-ref': record.id },
        })) };
      return tool(savedExport);
    }
    throw new Error('Forbidden or unexpected wire operation');
  };
  const transport = createSurStorApi({ fetch, endpoint: '/vault/mcp', encryptedTransport: true });
  const api = createEncryptedApi(transport, () => { if (!currentKeys) throw new Error('locked'); return currentKeys; });
  return { api, records, calls, get savedExport() { return savedExport; },
    lock() { currentKeys = undefined; api.reset(); },
    switchKeys(keys: VaultKeys) { currentKeys = keys; api.reset(); },
    holdRetrieve(promise: Promise<void>) { held = promise; },
    wrongId() { wrongId = true; },
  };
}

test('whole-input encryption round-trips metadata with exactly six permitted tools and no plaintext wire fields', async () => {
  const { keys } = await prepareRegistration('a synthetic test password');
  const app = harness(keys);
  const input: StoreInput = { content: 'Confidential artifact marker 72bf', sessionId: 'Private label 1e3a', contentType: 'model-output', agentId: 'Private agent 466a', modelVersion: 'Private model 970b', usage: { input: 1200, output: 49, 'token-hours': '0.006' } };
  await app.api.connect();
  const saved = await app.api.store(input);
  const record = await app.api.retrieve(saved.id);
  expect(record.content).toBe(input.content);
  expect(record.metadata).toMatchObject({ sessionId: input.sessionId, agentId: input.agentId, modelVersion: input.modelVersion, tokenCount: input.usage });
  expect(record.metadata.costUsd).toBeUndefined();
  expect(record.encryption?.authenticated).toBe(true);
  const listed = await app.api.list({ sessionId: input.sessionId });
  expect(listed.items[0]).toMatchObject({ sessionId: input.sessionId, agentId: input.agentId });
  expect(listed.items[0].costUsd).toBeUndefined();
  const args = app.calls.find(call => call.params?.name === 'surstor_store')!.params!.arguments!;
  expect(Object.keys(args).sort()).toEqual(['agentId', 'content', 'contentType', 'sessionId']);
  expect(args.agentId).toBe('encrypted-client');
  expect(args.contentType).toBe('text');
  expect(args.sessionId).toMatch(/^[A-Za-z0-9_-]{43}$/);
  const wire = JSON.stringify(app.calls);
  for (const marker of [input.content, input.sessionId!, input.agentId!, input.modelVersion!]) expect(wire).not.toContain(marker);
  expect(JSON.parse(String(args.content)).sessionTag).toBe(args.sessionId);
});

test('session labels, search and comparison are computed locally and never sent as plaintext', async () => {
  const { keys } = await prepareRegistration('a synthetic test password');
  const app = harness(keys);
  const first = await app.api.store({ content: 'Shared heading\nThe secret launch is Monday.', sessionId: 'Private project', agentId: 'Private researcher' });
  const second = await app.api.store({ content: 'Shared heading\nThe secret launch is Friday.', sessionId: 'Private project', agentId: 'Private researcher' });
  await app.api.store({ content: 'Bread and salt', sessionId: 'Private cooking' });
  expect((await app.api.sessions()).map(session => session.sessionId)).toEqual(['Private project', 'Private cooking']);
  const hits = await app.api.search('secret launch', 'Private project');
  expect(hits.map(hit => hit.id)).toEqual([second.id, first.id]);
  expect(hits[0].snippet).toContain('Friday');
  const diff = await app.api.diff(first.id, second.id);
  expect(diff.diff).toContain(' Shared heading');
  expect(diff.diff).toContain('-The secret launch is Monday.');
  expect(diff.diff).toContain('+The secret launch is Friday.');
  expect(app.calls.some(call => ['surstor_search', 'surstor_diff'].includes(call.params?.name ?? ''))).toBe(false);
  expect(JSON.stringify(app.calls)).not.toMatch(/Private project|Private cooking|secret launch|Private researcher/);
});

test('tampered ciphertext, foreign vaults, outer session substitution and plaintext responses fail closed', async () => {
  const { keys } = await prepareRegistration('a synthetic test password');
  const other = await prepareRegistration('another synthetic password');
  for (const mutation of ['plaintext', 'ciphertext', 'record', 'session', 'vault', 'id'] as const) {
    const app = harness(keys);
    const saved = await app.api.store({ content: 'Never show an unauthenticated replacement', sessionId: 'Private record' });
    const envelope = JSON.parse(app.records[0].content);
    if (mutation === 'plaintext') app.records[0].content = 'An attacker supplied a plaintext fallback';
    if (mutation === 'ciphertext') { envelope.ciphertext = (envelope.ciphertext[0] === 'A' ? 'B' : 'A') + envelope.ciphertext.slice(1); app.records[0].content = JSON.stringify(envelope); }
    if (mutation === 'record') { envelope.recordId = crypto.randomUUID(); app.records[0].content = JSON.stringify(envelope); }
    if (mutation === 'session') app.records[0].sessionId = 'A'.repeat(43);
    if (mutation === 'vault') app.switchKeys(other.keys);
    if (mutation === 'id') app.wrongId();
    await expect(app.api.retrieve(saved.id)).rejects.toThrow(/could not be authenticated/);
    await expect(app.api.list()).rejects.toThrow(/could not be authenticated/);
  }
});

test('locking discards delayed responses and prevents cache or write reuse after an account switch', async () => {
  const { keys } = await prepareRegistration('a synthetic test password');
  const app = harness(keys);
  const saved = await app.api.store({ content: 'Private delayed response', sessionId: 'Private session' });
  let release!: () => void;
  app.holdRetrieve(new Promise<void>(resolve => { release = resolve; }));
  const pending = app.api.retrieve(saved.id);
  await expect.poll(() => app.calls.filter(call => call.params?.name === 'surstor_retrieve').length).toBe(1);
  app.lock(); release();
  await expect(pending).rejects.toThrow(/changed|locked/);
  const count = app.calls.length;
  await expect(app.api.store({ content: 'Must never leave the locked browser' })).rejects.toThrow(/locked/);
  await expect(app.api.list()).rejects.toThrow(/locked/);
  expect(app.calls).toHaveLength(count);
});

test('verification refreshes ciphertext and export retains the exact original encrypted evidence', async () => {
  const { keys } = await prepareRegistration('a synthetic test password');
  const app = harness(keys);
  const input = { content: 'An encrypted exported artifact', sessionId: 'Secret export label' };
  const saved = await app.api.store(input);
  await app.api.retrieve(saved.id);
  const verification = await app.api.verify(saved.id);
  expect(verification.valid).toBe(true);
  expect(verification.checks.clientContent).toBe(true);
  expect(app.calls.filter(call => call.params?.name === 'surstor_retrieve')).toHaveLength(2);
  const bundle = await app.api.exportSession(input.sessionId);
  expect(bundle).toEqual(app.savedExport);
  expect(JSON.stringify(bundle)).not.toContain(input.content);
  expect(JSON.stringify(bundle)).not.toContain(input.sessionId);
  app.records[0].content = 'not encrypted';
  await expect(app.api.verify(saved.id)).rejects.toThrow(/could not be authenticated/);
  await expect(app.api.exportSession(input.sessionId)).rejects.toThrow(/could not be authenticated/);
});

test('oversized input fails before networking and local diff bounds worst-case line counts', async () => {
  const { keys } = await prepareRegistration('a synthetic test password');
  const app = harness(keys);
  await expect(app.api.store({ content: '🗝'.repeat(32_768), sessionId: 'Private' })).rejects.toThrow(/64 KiB/);
  expect(app.calls).toHaveLength(0);
  expect(localDiff('same', 'same').diff).toBe('');
  const manyLines = localDiff('\n'.repeat(60_000), 'x\n'.repeat(30_000));
  expect(manyLines.diffable).toBe(true);
  expect(manyLines.diff).toContain('+x');
});
