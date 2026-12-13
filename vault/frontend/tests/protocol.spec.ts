import { expect, test } from '@playwright/test';
import { createSurStorApi } from '../src/api';

type Rpc = { jsonrpc: string; id?: number; method: string; params?: { name?: string; arguments?: Record<string, unknown>; [key: string]: unknown } };
type Call = { message: Rpc; headers: Headers; init: RequestInit; url: string };
const names = ['list', 'retrieve', 'sessions', 'search', 'store', 'verify', 'diff', 'export'].map(name => `surstor_${name}`);
const emptyPage = { items: [], total: 0, offset: 0, limit: 50 };
const saved = { id: 'a'.repeat(64), shortId: `ss_${'a'.repeat(12)}`, cell1Id: 'b'.repeat(64) };

function json(message: Rpc, result: unknown, headers?: HeadersInit) {
  return Response.json({ jsonrpc: '2.0', id: message.id, result }, { headers });
}

function tool(message: Rpc, result: unknown, asText = false) {
  return json(message, asText
    ? { content: [{ type: 'text', text: 'Operation completed.' }, { type: 'text', text: JSON.stringify(result) }] }
    : { structuredContent: result });
}

function transport(handler: (call: Call, calls: Call[]) => Promise<Response | undefined> | Response | undefined) {
  const calls: Call[] = [];
  let generation = 0;
  const fetch: typeof globalThis.fetch = async (input, init) => {
    const call: Call = {
      message: JSON.parse(String(init?.body)), headers: new Headers(init?.headers),
      init: init!, url: String(input),
    };
    calls.push(call);
    const custom = await handler(call, calls);
    if (custom) return custom;
    if (call.message.method === 'initialize') {
      generation += 1;
      return json(call.message, { protocolVersion: '2025-06-18', capabilities: { tools: {} } }, { 'Mcp-Session-Id': `session-${generation}` });
    }
    if (call.message.method === 'notifications/initialized') return new Response(null, { status: 202 });
    if (call.message.method === 'tools/list') return json(call.message, { tools: names.map(name => ({ name })) });
    throw new Error('Unhandled mock request');
  };
  return { fetch, calls };
}

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>(done => { resolve = done; });
  return { promise, resolve };
}

test('negotiates MCP sessions and reads fragmented SSE, multiline data, UTF-8 and text JSON', async () => {
  let cancelledStreams = 0;
  const stream = (text: string, headers: HeadersInit = {}) => new Response(new ReadableStream<Uint8Array>({
    start(controller) {
      // Split every UTF-8 byte, including inside non-ASCII codepoints and CRLF delimiters.
      for (const byte of new TextEncoder().encode(text)) controller.enqueue(Uint8Array.of(byte));
      // Intentionally remain open: the client must stop after its matching response.
    },
    cancel() { cancelledStreams += 1; },
  }), { headers: { 'Content-Type': 'text/event-stream', ...headers } });

  const mock = transport(({ message }) => {
    if (message.method === 'initialize') {
      return stream(`: keepalive\r\n\r\ndata: ${JSON.stringify({ jsonrpc: '2.0', id: message.id, result: { protocolVersion: '2025-06-18' } })}\r\n\r\n`, { 'Mcp-Session-Id': 'stream-session' });
    }
    if (message.method === 'tools/call') {
      const result = { content: [{ type: 'text', text: JSON.stringify({
        results: [{ ...saved, score: 0.8, snippet: 'Žinių saugykla 🗂', sessionId: 'demo', timestamp: 1 }],
      }) }] };
      return stream(`data: {"jsonrpc":"2.0","method":"notifications/progress"}\r\n\r\ndata: {"jsonrpc":"2.0",\r\ndata: "id":${message.id},"result":${JSON.stringify(result)}}\r\n\r\n`);
    }
  });
  const api = createSurStorApi({ fetch: mock.fetch });
  await api.connect();
  const hits = await api.search('knowledge');
  expect(hits[0].snippet).toBe('Žinių saugykla 🗂');
  expect(cancelledStreams).toBe(2);
  expect(mock.calls.map(call => call.message.method)).toEqual(['initialize', 'notifications/initialized', 'tools/list', 'tools/call']);
  expect(mock.calls[0].headers.has('Mcp-Session-Id')).toBe(false);
  expect(mock.calls[1].message.id).toBeUndefined();
  for (const call of mock.calls) {
    expect(call.url).toBe('/mcp');
    expect(call.init.credentials).toBe('same-origin');
    expect(call.init.cache).toBe('no-store');
    expect(call.init.redirect).toBe('error');
    expect(call.headers.has('Authorization')).toBe(false);
  }
  for (const call of mock.calls.slice(1)) {
    expect(call.headers.get('Mcp-Session-Id')).toBe('stream-session');
    expect(call.headers.get('MCP-Protocol-Version')).toBe('2025-06-18');
  }
});

test('serializes simultaneous writes and reads through one initialized connection', async () => {
  const firstStarted = deferred();
  const releaseFirst = deferred();
  let active = 0;
  let maxActive = 0;
  const order: string[] = [];
  const mock = transport(async ({ message }) => {
    if (message.method !== 'tools/call') return;
    active += 1;
    maxActive = Math.max(maxActive, active);
    order.push(message.params!.name!);
    if (order.length === 1) {
      firstStarted.resolve();
      await releaseFirst.promise;
    }
    active -= 1;
    return tool(message, message.params?.name === 'surstor_list' ? emptyPage : saved);
  });
  const api = createSurStorApi({ fetch: mock.fetch });
  const operations = Promise.all([api.store({ content: 'draft 1' }), api.store({ content: 'draft 2' }), api.list()]);
  await firstStarted.promise;
  expect(order).toEqual(['surstor_store']);
  releaseFirst.resolve();
  await operations;
  expect(order).toEqual(['surstor_store', 'surstor_store', 'surstor_list']);
  expect(maxActive).toBe(1);
  expect(mock.calls.filter(call => call.message.method === 'initialize')).toHaveLength(1);
});

test('does not replay a timed-out save and leaves the queue usable for checking records', async () => {
  let writes = 0;
  const mock = transport(async ({ message, init }) => {
    if (message.method !== 'tools/call') return;
    if (message.params?.name === 'surstor_store') {
      writes += 1;
      await new Promise((_resolve, reject) => {
        init.signal!.addEventListener('abort', () => reject(new Error('Network details containing private request data')), { once: true });
      });
    }
    return tool(message, emptyPage);
  });
  const api = createSurStorApi({ fetch: mock.fetch, timeoutMs: 30 });
  const saving = api.store({ content: 'private note' });
  const checking = api.list();
  await expect(saving).rejects.toThrow('may have been saved');
  await expect(checking).resolves.toEqual(emptyPage);
  expect(writes).toBe(1);
});

test('sanitizes failed save details, treats unknown results as ambiguous, and preserves definite budget rejection', async () => {
  let writes = 0;
  const mock = transport(({ message }) => {
    if (message.method !== 'tools/call') return;
    if (message.params?.name !== 'surstor_store') return tool(message, emptyPage);
    writes += 1;
    return json(message, { isError: true, content: [{ type: 'text', text: writes === 1
      ? 'Internal exception: Authorization: Basic secret-token; /private/server/path; saved note contents'
      : 'BudgetExceededException: Session budget exceeded; secret session content' }] });
  });
  const api = createSurStorApi({ fetch: mock.fetch });
  const first = await api.store({ content: 'test' }).catch(error => error as Error);
  expect(first.message).toContain('may have been saved');
  expect(first.message).not.toMatch(/secret|private|Authorization|contents/);
  expect(writes).toBe(1);
  await expect(api.list()).resolves.toEqual(emptyPage);
  const second = await api.store({ content: 'second explicit submission' }).catch(error => error as Error);
  expect(second.message).toContain('budget');
  expect(second.message).toContain('not saved');
  expect(second.message).not.toContain('secret');
  expect(writes).toBe(2);
});

test('does not report uncertain HTTP failures or mismatched response IDs as successful saves', async () => {
  for (const failure of ['timeout', 'wrong-id'] as const) {
    let writes = 0;
    const mock = transport(({ message }) => {
      if (message.method !== 'tools/call') return;
      writes += 1;
      if (failure === 'timeout') return new Response('private upstream response', { status: 408 });
      return json({ ...message, id: message.id! + 100 }, { structuredContent: saved });
    });
    const api = createSurStorApi({ fetch: mock.fetch });
    await expect(api.store({ content: 'one submission' })).rejects.toThrow('may have been saved');
    expect(writes).toBe(1);
  }
});

test('privacy rejections preserve a definite not-saved outcome without leaking details or replaying the write', async () => {
  for (const failure of ['http-422', 'adapter-filter'] as const) {
    let writes = 0;
    const mock = transport(({ message }) => {
      if (message.method !== 'tools/call') return;
      if (message.params?.name !== 'surstor_store') return tool(message, emptyPage);
      writes += 1;
      return failure === 'http-422'
        ? new Response('Sensitive raw request must not appear in the UI', { status: 422 })
        : json(message, { isError: true, content: [{ type: 'text', text: 'Capture blocked: filtering could not approve this input. Sensitive raw request.' }] });
    });
    const api = createSurStorApi({ fetch: mock.fetch });
    const error = await api.store({ content: 'rejected draft' }).catch(error => error);
    expect(error.definitelyNotSaved).toBe(true);
    expect(error.message).toContain(failure === 'http-422' ? 'Nothing was submitted to storage' : 'The artifact was not saved');
    if (failure === 'adapter-filter') expect(error.message).not.toContain('Nothing was submitted to storage');
    expect(error.message).toContain('Capture conversation');
    expect(error.message).not.toMatch(/Sensitive raw|may have been saved/);
    expect(writes).toBe(1);
    await expect(api.list()).resolves.toEqual(emptyPage);
  }
});

test('retains v2 billing decimals, unpriced and legacy coverage, warnings, and structured conversation content', async () => {
  const warning = 'Estimated API cost, not a provider invoice. Unpriced records are excluded.';
  const mock = transport(({ message }) => {
    if (message.method !== 'tools/call') return;
    if (message.params?.name === 'surstor_sessions') return tool(message, { warning, items: [
      { sessionId: 'legacy', head: null, count: 1, artifactCount: 1, totalCostUsd: '0.000000', unpricedCount: null, created: 1, updated: 1 },
      { sessionId: 'current', head: null, count: 1, artifactCount: 1, totalCostUsd: '0.000000', unpricedCount: 1, created: 1, updated: 1 },
    ] });
    const unpriced = message.params?.arguments?.id === 'unpriced';
    return tool(message, {
      content: { prompt: 'Explain the change', response: 'It improves billing records.' }, warning,
      metadata: {
        cell2Id: saved.id, sessionId: 'current', agentId: 'browser', timestamp: 1,
        tokenCount: { input: '0', output: 0, 'cache-storage-token-hours': '1000000.500000000001' },
        costUsd: unpriced ? null : '0.000000',
        billing: {
          version: 2, status: unpriced ? 'unpriced' : 'estimated', currency: 'USD', warning,
          ...(unpriced ? { reason: 'Model and usage are required for an estimate' } : { 'total-usd': '0.000000', 'checked-at': '2026-09-10T00:00:00Z' }),
        },
      },
    });
  });
  const api = createSurStorApi({ fetch: mock.fetch });
  const priced = await api.retrieve('estimated');
  expect(priced.contentFormat).toBe('json');
  expect(priced.conversationPrompt).toBe('Explain the change');
  expect(JSON.parse(priced.content).response).toBe('It improves billing records.');
  expect(priced.metadata.tokenCount).toEqual({ input: '0', output: 0, 'cache-storage-token-hours': '1000000.500000000001' });
  expect(priced.metadata.billing).toMatchObject({ status: 'estimated', totalUsd: '0.000000', checkedAt: '2026-09-10T00:00:00Z' });
  expect(priced.metadata.warning).toBe(warning);
  const unpriced = await api.retrieve('unpriced');
  expect(unpriced.metadata.costUsd).toBeUndefined();
  expect(unpriced.metadata.billing).toMatchObject({ status: 'unpriced', reason: 'Model and usage are required for an estimate' });
  expect(unpriced.metadata.billing?.totalUsd).toBeUndefined();
  expect(await api.sessions()).toMatchObject([
    { sessionId: 'legacy', unpricedCount: null, warning },
    { sessionId: 'current', unpricedCount: 1, warning },
  ]);
});

test('reconnects an expired session once for reads and never loops or retries a write', async () => {
  for (const alwaysExpired of [false, true]) {
    let attempts = 0;
    const mock = transport(({ message }) => {
      if (message.method !== 'tools/call') return;
      attempts += 1;
      return alwaysExpired || attempts === 1 ? new Response(null, { status: 404 }) : tool(message, emptyPage);
    });
    const api = createSurStorApi({ fetch: mock.fetch });
    if (alwaysExpired) await expect(api.list()).rejects.toThrow('expired');
    else await expect(api.list()).resolves.toEqual(emptyPage);
    expect(attempts).toBe(2);
    expect(mock.calls.filter(call => call.message.method === 'initialize')).toHaveLength(2);
    expect(mock.calls.filter(call => call.message.method === 'tools/call').map(call => call.headers.get('Mcp-Session-Id'))).toEqual(['session-1', 'session-2']);
  }
  const mock = transport(({ message }) => message.method === 'tools/call' ? new Response(null, { status: 404 }) : undefined);
  await expect(createSurStorApi({ fetch: mock.fetch }).store({ content: 'one submission' })).rejects.toThrow('expired');
  expect(mock.calls.filter(call => call.message.method === 'tools/call')).toHaveLength(1);
});

test('denies unauthorized access without exposing the response and can connect after sign-in', async () => {
  let signedIn = false;
  const mock = transport(({ message }) => {
    if (!signedIn) return new Response('<html>private proxy error: secret-token</html>', { status: 401 });
    if (message.method === 'tools/call') return tool(message, emptyPage);
  });
  const api = createSurStorApi({ fetch: mock.fetch });
  await expect(api.list()).rejects.toThrow('Reload the page and sign in');
  expect(mock.calls).toHaveLength(1);
  signedIn = true;
  await expect(api.list()).resolves.toEqual(emptyPage);
});

test('preserves exported evidence and decimal costs and normalizes retrieve metadata from real backend shapes', async () => {
  const bundle = {
    format: 'surstor-export/1', sessionId: 'session-demo', exportedAt: 1788827000000,
    session: { head: `0x${saved.id}`, 'total-cost-usd': '0.000001' },
    artifacts: [{
      cell1: { content: 'Δraft\nsecond line', 'content-type': 'text' },
      cell2: { 'branch-ref': `0x${saved.cell1Id}`, 'cost-usd': '0.000001', signature: 'signed-hex', 'prev-event': null },
    }],
    schedules: { priceHash: { model: { input: '0.100000' } } },
    extension: { preserve: 'unknown future fields' },
  };
  const mock = transport(({ message }) => {
    if (message.method !== 'tools/call') return;
    if (message.params?.name === 'surstor_export') return tool(message, bundle, true);
    return tool(message, {
      content: 'Draft', metadata: {
        cell2Id: saved.id, cell1Id: saved.cell1Id, sessionId: 'session-demo', agentId: 'local-user',
        timestamp: 1788827000000, modelVersion: null, costUsd: '0.000001',
        tokenCount: { input: 5, output: 10, 'cached-input': 2 }, priceScheduleId: '0xprice', prevEvent: null,
      },
    });
  });
  const api = createSurStorApi({ fetch: mock.fetch });
  expect(await api.exportSession('session-demo')).toEqual(bundle);
  const artifact = await api.retrieve(saved.shortId);
  expect(artifact.id).toBe(saved.id);
  expect(artifact.metadata.costUsd).toBe('0.000001');
  expect(artifact.metadata.tokenCount).toEqual({ input: 5, output: 10, 'cached-input': 2 });
  expect(artifact.metadata.modelVersion).toBeUndefined();
  expect(artifact.metadata.prevEvent).toBeUndefined();
});
