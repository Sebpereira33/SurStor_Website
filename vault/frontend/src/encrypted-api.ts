import type { SurStorApi } from './api';
import type { Artifact, ArtifactSummary, DiffResult, JsonValue, Session, StoreInput } from './types';
import { decryptArtifact, encryptArtifact, parseEncryptedArtifact, sessionTag, type VaultKeys } from './vault-crypto';

const CACHE_LIMIT = 200;
const SEARCH_LIMIT = 1000;
const SESSION_LIMIT = 1000;
const changed = () => new Error('Your vault was locked or changed. Unlock it again to continue.');
const invalid = () => new Error('Encrypted data could not be authenticated. It may be damaged or belong to another vault.');
type Scope = { keys: VaultKeys; generation: number };
type Cached = { artifact: Artifact; sessionTag: string };

function object(value: JsonValue | undefined): { [key: string]: JsonValue } {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw invalid();
  return value;
}

/** A local text comparison. No plaintext or comparison inputs leave the browser. */
export function localDiff(left: string, right: string): DiffResult {
  if (left === right) return { diffable: true, diff: '' };
  const a = left.split('\n');
  const b = right.split('\n');
  const lines = ['--- A', '+++ B', `@@ -1,${a.length} +1,${b.length} @@`];
  // Bound the matrix for documents with many short lines. A full replacement
  // remains accurate when computing a minimal comparison would be expensive.
  if (a.length * b.length > 500_000) {
    for (const line of a) lines.push(`-${line}`);
    for (const line of b) lines.push(`+${line}`);
  } else {
    const width = b.length + 1;
    const lengths = new Uint32Array((a.length + 1) * width);
    for (let i = a.length - 1; i >= 0; i--) {
      for (let j = b.length - 1; j >= 0; j--) {
        lengths[i * width + j] = a[i] === b[j] ? lengths[(i + 1) * width + j + 1] + 1
          : Math.max(lengths[(i + 1) * width + j], lengths[i * width + j + 1]);
      }
    }
    let i = 0; let j = 0;
    while (i < a.length || j < b.length) {
      if (i < a.length && j < b.length && a[i] === b[j]) { lines.push(` ${a[i++]}`); j++; }
      else if (j < b.length && (i === a.length || lengths[i * width + j + 1] > lengths[(i + 1) * width + j])) lines.push(`+${b[j++]}`);
      else lines.push(`-${a[i++]}`);
    }
  }
  return { diffable: true, diff: lines.join('\n') };
}

/**
 * The only public vault adapter. `transport` receives ciphertext and opaque
 * identifiers only. Plaintext exists in this in-memory projection, never in a
 * server search/diff/capture call or a browser persistence API.
 */
export function createEncryptedApi(transport: SurStorApi, getKeys: () => VaultKeys): SurStorApi {
  let currentKeys: VaultKeys | undefined;
  let generation = 0;
  const cache = new Map<string, Cached>();

  function clear() { generation++; currentKeys = undefined; cache.clear(); }
  function scope(): Scope {
    let keys: VaultKeys;
    try { keys = getKeys(); } catch { clear(); throw changed(); }
    if (keys !== currentKeys) { clear(); currentKeys = keys; }
    return { keys, generation };
  }
  function active(snapshot: Scope) {
    let keys: VaultKeys;
    try { keys = getKeys(); } catch { clear(); throw changed(); }
    if (generation !== snapshot.generation || keys !== snapshot.keys) { clear(); throw changed(); }
  }
  function remember(id: string, item: Cached) {
    cache.delete(id); cache.set(id, item);
    if (cache.size > CACHE_LIMIT) cache.delete(cache.keys().next().value!);
  }
  async function retrieve(snapshot: Scope, id: string, expectedTag?: string, fresh = false): Promise<Artifact> {
    active(snapshot);
    const cached = !fresh && cache.get(id);
    if (cached) {
      if (expectedTag && cached.sessionTag !== expectedTag) throw invalid();
      return cached.artifact;
    }
    const raw = await transport.retrieve(id);
    active(snapshot);
    if (raw.id !== id || raw.metadata.cell2Id !== id || raw.contentFormat !== 'text'
      || (expectedTag && raw.metadata.sessionId !== expectedTag)) throw invalid();
    const envelope = parseEncryptedArtifact(raw.content);
    let input: StoreInput;
    try {
      input = await decryptArtifact(snapshot.keys, envelope, raw.metadata.sessionId);
    } catch (error) {
      // Bad agent ciphertext must not block the remaining records. Verification
      // and export always demand a fresh authenticated read.
      if (fresh || envelope.format !== 'surstor-upload/1') throw error;
      active(snapshot);
      return { id, content: '{"format":"surstor-usage/1","event":null}', contentFormat: 'text',
        metadata: { ...raw.metadata, sessionId: 'upload:' + envelope.sessionTag } };
    }
    active(snapshot);
    const artifact: Artifact = {
      id, content: input.content, contentFormat: 'text',
      metadata: {
        cell2Id: id, cell1Id: raw.metadata.cell1Id, timestamp: raw.metadata.timestamp,
        sessionId: input.sessionId!, agentId: input.agentId ?? '',
        modelVersion: input.modelVersion, tokenCount: input.usage,
        prevEvent: raw.metadata.prevEvent,
      },
      encryption: { mode: 'end-to-end', authenticated: true, recordId: envelope.recordId },
    };
    remember(id, { artifact, sessionTag: envelope.sessionTag });
    return artifact;
  }
  function summary(artifact: Artifact): ArtifactSummary {
    return {
      id: artifact.id, shortId: `ss_${artifact.id.slice(0, 12)}`,
      sessionId: artifact.metadata.sessionId, agentId: artifact.metadata.agentId,
      timestamp: artifact.metadata.timestamp,
    };
  }
  async function tag(snapshot: Scope, label?: string): Promise<string | undefined> {
    if (label === undefined) return undefined;
    const result = await sessionTag(snapshot.keys, label);
    active(snapshot);
    return result;
  }

  return {
    reset() { clear(); transport.reset(); },
    async connect() {
      const snapshot = scope(); await transport.connect(); active(snapshot);
    },
    async list(options = {}) {
      const snapshot = scope();
      const requestedTag = await tag(snapshot, options.sessionId);
      const page = await transport.list({ ...options, sessionId: requestedTag });
      active(snapshot);
      const items = await Promise.all(page.items.map(async item => {
        if (requestedTag && item.sessionId !== requestedTag) throw invalid();
        return summary(await retrieve(snapshot, item.id, item.sessionId));
      }));
      active(snapshot);
      return { ...page, items };
    },
    async retrieve(id) { return retrieve(scope(), id); },
    async sessions() {
      const snapshot = scope();
      const raw = await transport.sessions();
      active(snapshot);
      if (raw.length > SESSION_LIMIT) throw new Error('This vault has too many sessions to display safely. Use a dedicated export client.');
      const sessions: Session[] = [];
      const labels = new Set<string>();
      for (const item of raw) {
        active(snapshot);
        if (!item.artifactCount) continue;
        const page = await transport.list({ sessionId: item.sessionId, limit: 1, offset: 0 });
        active(snapshot);
        if (page.items.length !== 1 || page.items[0].sessionId !== item.sessionId) throw invalid();
        const artifact = await retrieve(snapshot, page.items[0].id, item.sessionId);
        if (labels.has(artifact.metadata.sessionId)) throw invalid();
        labels.add(artifact.metadata.sessionId);
        sessions.push({
          sessionId: artifact.metadata.sessionId, head: item.head,
          count: item.count, artifactCount: item.artifactCount,
          created: item.created, updated: item.updated,
          // Server billing describes the ciphertext transport, not encrypted user usage.
          totalCostUsd: '0', unpricedCount: null,
        });
      }
      active(snapshot);
      return sessions;
    },
    async store(input: StoreInput) {
      const snapshot = scope();
      const normalized: StoreInput = { ...input, sessionId: input.sessionId ?? 'default', contentType: input.contentType ?? 'text', agentId: input.agentId ?? '' };
      const envelope = await encryptArtifact(snapshot.keys, normalized);
      active(snapshot);
      const result = await transport.store({ content: JSON.stringify(envelope), contentType: 'text', sessionId: envelope.sessionTag, agentId: 'encrypted-client' });
      active(snapshot);
      return result;
    },
    async search(query, sessionId) {
      const snapshot = scope();
      const requestedTag = await tag(snapshot, sessionId);
      const needle = query.trim().toLowerCase();
      if (!needle) return [];
      const hits = [];
      let offset = 0;
      let total = 1;
      const visited = new Set<string>();
      while (offset < total) {
        active(snapshot);
        const page = await transport.list({ sessionId: requestedTag, offset, limit: 100 });
        active(snapshot);
        total = page.total;
        if (total > SEARCH_LIMIT) throw new Error(`Local search supports up to ${SEARCH_LIMIT} records at a time. Select a smaller session and search again.`);
        if (page.offset !== offset || (!page.items.length && offset < total)) throw invalid();
        for (const item of page.items) {
          if (visited.has(item.id) || (requestedTag && item.sessionId !== requestedTag)) throw invalid();
          visited.add(item.id);
          const artifact = await retrieve(snapshot, item.id, item.sessionId);
          const content = artifact.content.toLowerCase();
          const metadata = artifact.metadata;
          const location = content.indexOf(needle);
          if (location >= 0 || `${metadata.sessionId}\n${metadata.agentId}\n${metadata.modelVersion ?? ''}`.toLowerCase().includes(needle)) {
            hits.push({ ...summary(artifact), score: 1, snippet: artifact.content.slice(Math.max(0, location - 80), Math.max(0, location - 80) + 240) });
          }
        }
        offset += page.items.length;
      }
      active(snapshot);
      return hits.sort((a, b) => b.timestamp - a.timestamp).slice(0, 20);
    },
    async verify(id) {
      const snapshot = scope();
      // Do not attest a cached plaintext preview if the server now returns different bytes.
      await retrieve(snapshot, id, undefined, true);
      const result = await transport.verify(id);
      active(snapshot);
      return { ...result, checks: { ...result.checks, clientContent: true } };
    },
    async diff(idA, idB) {
      const snapshot = scope();
      const [left, right] = await Promise.all([retrieve(snapshot, idA), retrieve(snapshot, idB)]);
      active(snapshot);
      return localDiff(left.content, right.content);
    },
    async exportSession(sessionId) {
      const snapshot = scope();
      const requestedTag = /^upload:[A-Za-z0-9_-]{43}$/.test(sessionId)
        ? sessionId.slice(7) : (await tag(snapshot, sessionId))!;
      const bundle = await transport.exportSession(requestedTag);
      active(snapshot);
      if (bundle.sessionId !== requestedTag) throw invalid();
      for (const item of bundle.artifacts) {
        const entry = object(item);
        const cell1 = object(entry.cell1);
        const cell2 = object(entry.cell2);
        if (typeof cell1.content !== 'string' || cell2['session-id'] !== requestedTag) throw invalid();
        // Authenticate every exported encrypted payload, but return the exact
        // original signed object. Never insert plaintext into evidence cells.
        await decryptArtifact(snapshot.keys, parseEncryptedArtifact(cell1.content), requestedTag);
        active(snapshot);
      }
      return bundle;
    },
  };
}
