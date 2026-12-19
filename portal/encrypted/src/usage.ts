import type { SurStorApi } from '../../../vault/frontend/src/api';
import type { Artifact, StoreInput } from '../../../vault/frontend/src/types';
import { validationError } from '../../usage-validation.js';

export type Cost = { amount: string; currency: string; kind: 'provider_reported' | 'estimated'; pricing_version: string | null };
export type UsageEvent = {
  version: 1; event_id: string; occurred_at: string; provider: string; model: string; integration: string;
  usage_source: 'provider_response' | 'harness_event' | 'inference_server' | 'manual';
  usage_status: 'reported' | 'estimated' | 'incomplete' | 'unknown';
  input_tokens: number | null; output_tokens: number | null;
  cache_read_tokens: number | null; cache_write_tokens: number | null; session_id?: string; project_id?: string; cost: Cost | null;
};
export type UsageRecord = { event: UsageEvent; artifact: Artifact };
export type Snapshot = { records: UsageRecord[]; duplicates: number; conflicts: string[]; invalid: number; artifacts: number };
const MAX_RECORDS = 2000;

export function validateEvent(input: unknown): UsageEvent {
  const issue = validationError(input);
  if (issue) throw new Error(`${issue.field}: ${issue.message}`);
  if (new TextEncoder().encode(JSON.stringify(input)).length > 16384) throw new Error('Event exceeds the 16 KiB limit.');
  const e = input as UsageEvent;
  const fraction = (/\.(\d+)/.exec(e.occurred_at)?.[1] ?? '').padEnd(6, '0');
  return {
    ...e, event_id: e.event_id.toLowerCase(),
    ...(e.session_id ? { session_id: e.session_id.toLowerCase() } : {}),
    ...(e.project_id ? { project_id: e.project_id.toLowerCase() } : {}),
    occurred_at: new Date(e.occurred_at).toISOString().slice(0, 19) + '.' + fraction + 'Z',
    cache_read_tokens: e.cache_read_tokens ?? null, cache_write_tokens: e.cache_write_tokens ?? null,
    cost: e.cost ? { ...e.cost, amount: decimal(micros(e.cost.amount)) } : null,
  };
}
export function micros(amount: string): bigint {
  const [whole, fraction = ''] = amount.split('.');
  return BigInt(whole) * 1000000n + BigInt(fraction.padEnd(6, '0'));
}
export function decimal(value: bigint): string { return `${value / 1000000n}.${(value % 1000000n).toString().padStart(6, '0')}`; }
export function fingerprint(e: UsageEvent): string {
  // Fixed order, including nested cost, independent of the sender's JSON key order.
  return JSON.stringify([e.version, e.event_id, e.occurred_at, e.provider, e.model, e.integration, e.usage_source,
    e.usage_status, e.input_tokens, e.output_tokens, e.cache_read_tokens, e.cache_write_tokens, e.project_id ?? null, e.session_id ?? null,
    e.cost && [e.cost.amount, e.cost.currency, e.cost.kind, e.cost.pricing_version]]);
}
// Explicit allowlist. Do not spread the full event or the pricing metadata onto the wire.
export function usageSummary(e: UsageEvent) {
  return {
    event_id: e.event_id, occurred_at: e.occurred_at.slice(0, 10) + 'T00:00:00Z',
    provider: e.provider, model: e.model, integration: e.integration, usage_status: e.usage_status,
    input_tokens: e.input_tokens, output_tokens: e.output_tokens,
    cache_read_tokens: e.cache_read_tokens, cache_write_tokens: e.cache_write_tokens,
    cost: e.cost && { amount: e.cost.amount, currency: e.cost.currency, kind: e.cost.kind },
  };
}
export function storeInput(event: UsageEvent): StoreInput {
  return { content: JSON.stringify({ format: 'surstor-usage/1', event }), contentType: 'tool-result',
    sessionId: `usage/${event.occurred_at.slice(0, 10)}/${event.event_id.slice(0, 2)}`,
    agentId: event.integration, modelVersion: event.model };
}
export function readRecord(artifact: Artifact): UsageEvent | null {
  let payload: unknown;
  try { payload = JSON.parse(artifact.content); } catch { return null; }
  if (!payload || typeof payload !== 'object' || !('format' in payload) || payload.format !== 'surstor-usage/1') return null;
  if (Object.keys(payload).sort().join(',') !== 'event,format' || !('event' in payload)) throw new Error('Invalid usage record.');
  return validateEvent(payload.event);
}
export function snapshotOf(artifacts: Artifact[]): Snapshot {
  const found = new Map<string, UsageRecord>(); const conflicts = new Set<string>();
  let duplicates = 0; let invalid = 0;
  for (const artifact of artifacts) {
    let event: UsageEvent | null;
    try { event = readRecord(artifact); } catch { invalid++; continue; }
    if (!event) continue;
    const old = found.get(event.event_id);
    if (!old) found.set(event.event_id, { event, artifact });
    else if (fingerprint(old.event) === fingerprint(event)) duplicates++;
    else conflicts.add(event.event_id);
  }
  return { records: [...found.values()].filter(r => !conflicts.has(r.event.event_id)).sort((a, b) => b.event.occurred_at.localeCompare(a.event.occurred_at)),
    duplicates, conflicts: [...conflicts], invalid, artifacts: artifacts.length };
}
export async function loadUsage(api: SurStorApi, active = () => true): Promise<Snapshot> {
  const artifacts: Artifact[] = []; const seen = new Set<string>(); let total: number | undefined;
  for (let offset = 0; total === undefined || offset < total;) {
    if (!active()) throw new Error('Workspace locked.');
    const page = await api.list({ offset, limit: 100 });
    if (!active()) throw new Error('Workspace locked.');
    if (page.total > MAX_RECORDS) throw new Error('This view supports 2,000 records. Export and archive your workspace before adding more.');
    if (total !== undefined && total !== page.total) throw new Error('Records changed while loading. Refresh for a consistent view.');
    total = page.total;
    if (page.offset !== offset || (!page.items.length && offset < total)) throw new Error('Incomplete record list. Refresh to try again.');
    for (const item of page.items) {
      if (seen.has(item.id)) throw new Error('Records changed while loading. Refresh to try again.');
      seen.add(item.id);
      if (!active()) throw new Error('Workspace locked.');
      artifacts.push(await api.retrieve(item.id));
    }
    offset += page.items.length;
  }
  if (!active()) throw new Error('Workspace locked.');
  return snapshotOf(artifacts);
}
export function parseImport(text: string): UsageEvent[] {
  if (new TextEncoder().encode(text).length > 1048576) throw new Error('Choose a file smaller than 1 MiB.');
  let rows: unknown[];
  try {
    const value = JSON.parse(text); rows = Array.isArray(value) ? value : [value];
  } catch {
    try { rows = text.split(/\r?\n/).filter(line => line.trim()).map(line => JSON.parse(line)); }
    catch { throw new Error('Use a JSON event, JSON array, or one JSON event per line.'); }
  }
  if (!rows.length || rows.length > 1000) throw new Error('Import between 1 and 1,000 events at a time.');
  const events = new Map<string, UsageEvent>();
  rows.forEach((row, index) => {
    let event: UsageEvent;
    try { event = validateEvent(row); } catch (error) { throw new Error(`Event ${index + 1}: ${(error as Error).message}`); }
    const old = events.get(event.event_id);
    if (old && fingerprint(old) !== fingerprint(event)) throw new Error(`Event ${index + 1}: event_id conflicts with another event in this file.`);
    events.set(event.event_id, event);
  });
  return [...events.values()];
}
type Count = 'input_tokens' | 'output_tokens' | 'cache_read_tokens' | 'cache_write_tokens';
export function knownTotal(records: UsageRecord[], ...fields: Count[]): number | null {
  let sum: number | null = null;
  for (const { event } of records) {
    for (const field of fields) {
      const count = event[field];
      if (count !== null) sum = (sum ?? 0) + count;
    }
  }
  return sum;
}

export type ModelGroup = { key: string; provider: string; model: string; requests: number; input: number; output: number; cache: number; hasCounts: boolean; missingCounts: number; unpriced: number; costs: Map<string, bigint> };
export function modelGroups(records: UsageRecord[]): ModelGroup[] {
  const groups = new Map<string, ModelGroup>();
  for (const { event: e } of records) {
    const key = JSON.stringify([e.provider, e.model]);
    const g = groups.get(key) ?? { key, provider: e.provider, model: e.model, requests: 0, input: 0, output: 0, cache: 0, hasCounts: false, missingCounts: 0, unpriced: 0, costs: new Map<string, bigint>() };
    g.hasCounts ||= e.input_tokens !== null || e.output_tokens !== null;
    g.requests++; g.input += e.input_tokens ?? 0; g.output += e.output_tokens ?? 0;
    g.cache += (e.cache_read_tokens ?? 0) + (e.cache_write_tokens ?? 0);
    if (e.input_tokens === null || e.output_tokens === null) g.missingCounts++;
    if (e.cost) { const c = `${e.cost.currency}:${e.cost.kind}`; g.costs.set(c, (g.costs.get(c) ?? 0n) + micros(e.cost.amount)); } else g.unpriced++;
    groups.set(key, g);
  }
  return [...groups.values()];
}
