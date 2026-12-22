import { bundled, estimate, validCatalog } from '../../../src/analytics/pricing';
import { activity, dateOf, forecast, fromISO, summarize, timeline } from '../../../src/analytics/stats';
import { test, expect } from '@playwright/test';
import { summarize as summarizeAdmin, period } from '../src/admin';
import { usageSummary, decimal, fingerprint, knownTotal, loadUsage, micros, modelGroups, parseImport, snapshotOf, storeInput, validateEvent } from '../src/usage';
import { prepareRegistration, encryptArtifact, decryptArtifact } from '../../../vault/frontend/src/vault-crypto';
import type { Artifact } from '../../../vault/frontend/src/types';
import type { SurStorApi } from '../../../vault/frontend/src/api';

const event = (extra = {}) => ({ version: 1, event_id: '12345678-1234-4321-8123-123456789012',
  occurred_at: '2026-01-01T10:00:00.123456Z', provider: 'anthropic', model: 'model-a', integration: 'claude-code',
  usage_source: 'harness_event', usage_status: 'reported', input_tokens: 1200, output_tokens: 45,
  cache_read_tokens: 1000, cache_write_tokens: 100, cost: null, ...extra });
const artifact = (raw: unknown, id = 'a'.repeat(64)): Artifact => ({ id, content: JSON.stringify({ format: 'surstor-usage/1', event: raw }), contentFormat: 'text',
  metadata: { cell2Id: id, sessionId: 'usage', agentId: 'agent', timestamp: 0 } });

test('normalizes timestamps, decimal precision, IDs and optional fields without losing microseconds', () => {
  const a = validateEvent(event({ cost: { amount: '0.10', currency: 'USD', kind: 'provider_reported', pricing_version: null } }));
  const b = validateEvent({ ...a, occurred_at: '2026-01-01T12:00:00.123456+02:00', cost: { ...a.cost!, amount: '0.100000' } });
  expect(fingerprint(a)).toBe(fingerprint(b));
  expect(a.occurred_at).toBe('2026-01-01T10:00:00.123456Z');
  expect(decimal(micros('0.1') + micros('0.2'))).toBe('0.300000');
});

test('rejects secrets, extra fields, cache overflow, false unknown counts and future timestamps', () => {
  for (const patch of [{ model: 'sk-private' }, { prompt: 'never send' }, { cache_write_tokens: 201 },
    { usage_status: 'unknown' }, { occurred_at: '2999-01-01T00:00:00Z' }, { input_tokens: 1.5 },
    { cost: { amount: '-1', currency: 'USD', kind: 'estimated', pricing_version: null } }]) {
    expect(() => validateEvent(event(patch))).toThrow();
  }
});

test('encrypted usage round-trips all fields without disclosing model or counts', async () => {
  const { keys } = await prepareRegistration('synthetic testing passphrase');
  const input = storeInput(validateEvent(event({ model: 'private-model-marker-671' })));
  const wire = await encryptArtifact(keys, input);
  expect(JSON.stringify(wire)).not.toContain('private-model-marker-671');
  expect(JSON.stringify(wire)).not.toContain('input_tokens');
  expect(await decryptArtifact(keys, wire, wire.sessionTag)).toEqual(input);
  const other = await prepareRegistration('another synthetic testing passphrase');
  await expect(decryptArtifact(other.keys, wire, wire.sessionTag)).rejects.toThrow();
});

test('deduplicates same events and excludes all versions of conflicting IDs', () => {
  let s = snapshotOf([artifact(event()), artifact(event(), 'b'.repeat(64))]);
  expect(s.records).toHaveLength(1); expect(s.duplicates).toBe(1);
  s = snapshotOf([artifact(event()), artifact(event({ output_tokens: 46 }), 'b'.repeat(64))]);
  expect(s.records).toHaveLength(0); expect(s.conflicts).toHaveLength(1);
  expect(snapshotOf([artifact(event({ unexpected: true }))]).invalid).toBe(1);
});

test('keeps currencies and cost kinds separate; missing and zero prices remain distinct', () => {
  const make = (id: number, cost: unknown) => artifact(event({ event_id: `12345678-1234-4321-8123-${String(id).padStart(12, '0')}`, cost }));
  const s = snapshotOf([
    make(1, { amount: '0.1', currency: 'USD', kind: 'provider_reported', pricing_version: null }),
    make(2, { amount: '0.2', currency: 'USD', kind: 'provider_reported', pricing_version: null }),
    make(3, { amount: '10', currency: 'USD', kind: 'estimated', pricing_version: 'test-v1' }),
    make(4, { amount: '2', currency: 'EUR', kind: 'provider_reported', pricing_version: null }),
    make(5, null), make(6, { amount: '0', currency: 'JPY', kind: 'provider_reported', pricing_version: null }),
  ]);
  const [group] = modelGroups(s.records);
  expect(group.costs.get('USD:provider_reported')).toBe(300000n);
  expect(group.costs.get('USD:estimated')).toBe(10000000n);
  expect(group.costs.get('EUR:provider_reported')).toBe(2000000n);
  expect(group.costs.has('JPY:provider_reported')).toBe(true);
  expect(group.unpriced).toBe(1); expect(group.input).toBe(7200); expect(group.cache).toBe(6600);
});

test('validates complete imports before saving and handles NDJSON and duplicates', () => {
  expect(parseImport([event(), event()].map(row => JSON.stringify(row)).join('\n'))).toHaveLength(1);
  expect(() => parseImport(JSON.stringify([event(), event({ output_tokens: 90 })]))).toThrow('conflicts');
  expect(() => parseImport(JSON.stringify([event(), { version: 2 }]))).toThrow('Event 2');
  expect(() => parseImport('[]')).toThrow();
});

test('loading fails closed on changed pagination or lock and never silently returns partial totals', async () => {
  const fake = { list: async ({ offset }: { offset: number }) => ({ total: offset ? 102 : 101, offset, items: [{ id: String(offset) }], limit: 100 }),
    retrieve: async (id: string) => artifact(event(), id) } as unknown as SurStorApi;
  await expect(loadUsage(fake)).rejects.toThrow('changed');
  await expect(loadUsage(fake, () => false)).rejects.toThrow('locked');
});


test('unknown token totals stay distinct from measured zero', () => {
  const counts = { cache_read_tokens: null, cache_write_tokens: null };
  const missing = snapshotOf([artifact(event({ ...counts, usage_status: 'unknown', input_tokens: null, output_tokens: null }))]).records;
  const measured = snapshotOf([artifact(event({ ...counts, input_tokens: 0, output_tokens: 0 }))]).records;
  expect(knownTotal(missing, 'input_tokens')).toBeNull();
  expect(modelGroups(missing)[0].hasCounts).toBe(false);
  expect(knownTotal(measured, 'output_tokens')).toBe(0);
  expect(modelGroups(measured)[0].hasCounts).toBe(true);
  expect(knownTotal(measured, 'cache_read_tokens', 'cache_write_tokens')).toBeNull();
});

const reportRow = (day:number, patch={}) => ({event:validateEvent(event({
  occurred_at:new Date(2025, 0, day, 12).toISOString(),
  cost:{amount:'0.100000', currency:'USD', kind:'provider_reported', pricing_version:null}, ...patch
}))});
const usd = 'USD:provider_reported';

test('composition partitions inclusive input and weights reuse using only known cache reads', () => {
  const totals = summarize([reportRow(1), reportRow(2,{input_tokens:800,cache_read_tokens:0,cache_write_tokens:0}),
    reportRow(3,{cache_read_tokens:null,cache_write_tokens:null})],usd);
  expect(totals.cache).toBe(50);
  expect(totals.cacheSamples).toBe(2);
  expect(totals.unresolved).toBe(1200);
  expect(totals.fresh + totals.read + totals.write + totals.unresolved + totals.output).toBe(totals.tokens);
  expect(totals.tokens).toBe(3335);
});

test('prices and averages stay separate by source and currency, including free and missing requests',()=>{
  const unpriced = reportRow(2,{cost:null});
  const free = reportRow(3,{cost:{...reportRow(1).event.cost,amount:'0'}});
  const rows = [reportRow(1),free,unpriced,reportRow(4,{cost:{...reportRow(1).event.cost,currency:'EUR'}}),
    reportRow(5,{cost:{...reportRow(1).event.cost,kind:'estimated', pricing_version:'v1'}})];
  expect(summarize(rows,usd)).toMatchObject({cost:100000n, priced:2, average:0.05});
  expect(summarize([free],usd).spend).toBe(0);
  expect(summarize([unpriced],usd).spend).toBeNull();
  expect(summarize(rows,'EUR:provider_reported').priced).toBe(1);
  expect(summarize(rows,'USD:estimated').priced).toBe(1);
});

test('daily buckets preserve gaps, period boundaries and the longest consecutive streak',()=>{
  const start=fromISO('2025-01-01');
  const rows=[reportRow(1),reportRow(2),reportRow(2),reportRow(4)];
  expect(dateOf(rows[0])).toBe(start);
  const bins=timeline(rows,usd,start,start+3);
  expect(bins.map(b=>b.count)).toEqual([1,2,0,1]);
  expect(bins[2].tokens).toBeNull();
  expect(activity(rows,start+3)).toMatchObject({longest:2,peak:2,mostActive:start+1});
  expect(activity(rows,start+365).days.has(start)).toBe(false);
  expect(timeline(rows,usd,start+2,start)).toEqual([]);
  expect(timeline(rows,usd,start-50000,start+3).length).toBeLessThanOrEqual(90);
});

test('forecast uses full calendar days, requires enough history and rejects incomplete pricing',()=>{
  const now=new Date(2025,0,8,12);
  const rows=[reportRow(1),reportRow(4),reportRow(7),reportRow(8)];
  expect(forecast(rows,usd,now).projected).toBeCloseTo(0.3*31/7);
  expect(forecast(rows,usd,new Date(2025,0,7)).projected).toBeNull();
  expect(forecast(rows.slice(1),usd,now).projected).toBeNull();
  expect(forecast([...rows,reportRow(6,{cost:null})],usd,now).projected).toBeNull();
  expect(forecast(rows,'EUR:estimated',now).projected).toBeNull();
});
test('catalog pricing accounts for cache reads, writes and standard output exactly once', () => {
  const e = validateEvent(event({model:'claude-sonnet-4-6', occurred_at:'2026-12-15T00:00:00Z'}));
  expect(estimate(e, bundled)).toMatchObject({amount:'0.001650', currency:'USD',kind:'estimated'});
  expect(e.cost).toBeNull();
  expect(estimate({...e,cost:{currency:'USD',amount:'0',kind:'provider_reported'}},bundled)).toBeNull();
  expect(estimate({...e,model:'unknown'},bundled)).toBeNull();
  expect(estimate({...e,provider:'local'},bundled)).toBeNull();
  expect(estimate({...e,input_tokens:null},bundled)).toBeNull();
  expect(estimate({...e,occurred_at:'2026-12-14T23:59:59Z'},bundled)).toBeNull();
});

test('Kimi estimates use the exact model, provider and cache rates without overriding supplied costs',()=>{
  const e = validateEvent(event({provider:'moonshot', model:'moonshotai/kimi-k3.1-pro', occurred_at:'2026-12-22T00:00:00Z'}));
  expect(validCatalog(bundled)).toBe(true);
  expect(estimate(e,bundled)).toMatchObject({amount:'0.001050',currency:'USD',kind:'estimated'});
  expect(estimate({...e,provider:'kimi-code',model:'K3.1-Pro'},bundled)?.amount).toBe('0.001050');
  expect(estimate({...e,provider:'anthropic',model:'kimi-k3.1-pro'},bundled)?.amount).toBe('0.001050');
  expect(estimate({...e,provider:'openai',integration:'codex',model:'kimi-code/k3'},bundled)?.amount).toBe('0.001575');
  expect(estimate({...e,provider:'moonshotai',model:'kimi-k3.1-pro-highspeed'},bundled)?.amount).toBe('0.001900');
  expect(estimate({...e,provider:'kimi',model:'kimi-k2.6',cache_write_tokens:0},bundled)?.amount).toBe('0.000530');
  expect(estimate({...e,model:'kimi-k2.7-code',cache_write_tokens:0},bundled)?.amount).toBe('0.000560');
  for (const patch of [{provider:'local'}, {provider:'openrouter'}, {provider:'moonshotai-cn'},
    {model:'kimi-for-coding'}, {model:'kimi-latest'}, {model:'kimi-k2.6'}, {occurred_at:'2026-12-21T23:59:59Z'},
    {cost:{currency:'USD',amount:'0',kind:'provider_reported'}}]) {
    expect(estimate({...e,...patch},bundled)).toBeNull();
  }
});

test('selects the applicable context tier and preserves price versions by UTC event day',()=>{
  const e = validateEvent(event({provider:'openai',model:'gpt-5.4',occurred_at:'2026-12-15T09:00:00Z',
    cache_read_tokens:0,cache_write_tokens:0,input_tokens:272000,output_tokens:0}));
  expect(estimate(e,bundled)?.amount).toBe('0.680000');
  expect(estimate({...e,input_tokens:272001},bundled)?.amount).toBe('1.360005');
  expect(estimate({...e,cache_write_tokens:25},bundled)).toBeNull();
  const later = {...e,occurred_at:'2026-12-16T00:00:01Z'};
  const first = {from:'2026-12-15', rates:bundled.versions[0].rates};
  expect(estimate(later,{checked:first.from,versions:[first]})).toBeNull();
  expect(estimate(later,{checked:'2026-12-17',versions:[
    {...first,through:'2026-12-15'}, {...first,from:'2026-12-17'}
  ]})).toBeNull();
  const catalog={checked:'2026-12-16',versions:[first,{from:'2026-12-16',
    rates:{'openai/gpt-5.4':[{above:0,input:1000000,output:1000000}]}}]};
  expect(estimate(e,catalog)?.amount).toBe('0.680000');
  expect(estimate(later,catalog)?.amount).toBe('0.272000');
  expect(validCatalog({...bundled,versions:[]})).toBe(false);
  expect(validCatalog({...bundled,versions:[{from:bundled.checked,rates:{'x/y':[{above:0,input:-2,output:10}]}}]})).toBe(false);
});

test('operator projection omits private IDs and computes UTC activity without mixing currencies', () => {
  const raw = validateEvent(event({ project_id: crypto.randomUUID(), session_id: crypto.randomUUID(),
    cost: { amount: '0.105', currency: 'USD', kind: 'estimated', pricing_version: 'internal-1' } }));
  const summary = usageSummary(raw);
  expect(summary.occurred_at).toBe('2026-01-01T00:00:00Z');
  expect(summary).not.toHaveProperty('session_id');
  expect(summary).not.toHaveProperty('project_id');
  expect(summary.cost).not.toHaveProperty('pricing_version');
  expect(period('2026-01-01','week')).toBe('2025-12-29');
  expect(period('2026-01-04','week')).toBe('2025-12-29');
  expect(period('2026-01-05','week')).toBe('2026-01-05');
  const a = { id:'one', username:'one', createdAt:0, conflicts:0, rows:[summary,
    {...summary, cost:{currency:'EUR', amount:'1.50', kind:'provider_reported'}},
    {...summary, cost:null}, {...summary, occurred_at:'2025-12-20T00:00:00Z'}] };
  const b = { ...a, id:'two', username:'two', rows:[] };
  const report = summarizeAdmin([a,b], bundled, 7, 'month', Date.parse('2026-01-07T16:00:00Z'));
  expect(report.all.events).toBe(3);
  expect(report.all.input).toBe(3600);
  expect(report.users.size).toBe(2);
  expect(report.all.users.size).toBe(1);
  expect(report.all.estimated).toBe(105000n);
  expect(report.all.other.get('EUR')).toBe(1500000n);
  expect(report.all.missingCost).toBe(1);
  expect(report.series.get('2026-01')?.events).toBe(3);
  expect(report.tools.get('claude-code')?.events).toBe(3);
  expect(report.models.get('anthropic · model-a')?.events).toBe(3);
});
