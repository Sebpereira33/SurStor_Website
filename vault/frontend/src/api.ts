import type {
  Artifact, ArtifactPage, ArtifactSummary, Billing, DiffResult, ExportBundle,
  SearchHit, Session, StoreInput, TokenUsage, Verification,
} from './types';
import { ACCOUNT_MODE, APP_BASE } from './config';
import { accountHeaders, getVaultKeys, lockAuthSession, onSessionExpired } from './auth';
import { createEncryptedApi } from './encrypted-api';

type RecordValue = Record<string, unknown>;
type ListOptions = { sessionId?: string; offset?: number; limit?: number };
type StoredArtifact = { id: string; shortId: string; cell1Id: string };

export interface SurStorApi {
  reset(): void;
  connect(): Promise<void>;
  list(options?: ListOptions): Promise<ArtifactPage>;
  retrieve(id: string): Promise<Artifact>;
  sessions(): Promise<Session[]>;
  search(query: string, sessionId?: string): Promise<SearchHit[]>;
  store(input: StoreInput, usageSummary?: Record<string, unknown>): Promise<StoredArtifact>;
  verify(id: string): Promise<Verification>;
  diff(idA: string, idB: string): Promise<DiffResult>;
  exportSession(sessionId: string): Promise<ExportBundle>;
}

/** Messages are written here, never copied from an upstream response or fetch error. */
export class ApiError extends Error {
  constructor(
    message: string,
    readonly status?: number,
    readonly definitelyNotSaved = false,
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

const REQUIRED_TOOLS = [
  'surstor_list', 'surstor_retrieve', 'surstor_sessions', 'surstor_search',
  'surstor_store', 'surstor_verify', 'surstor_diff', 'surstor_export',
];
const INITIAL_PROTOCOL = '2025-03-26';
const SUPPORTED_PROTOCOLS = new Set([INITIAL_PROTOCOL, '2025-06-18', '2025-11-25']);
const AMBIGUOUS_SAVE = 'The artifact may have been saved. Refresh this session and check its records before submitting again; saving is never retried automatically.';

function malformed(): never {
  throw new ApiError('SurStor returned an unexpected response. Refresh and try again.');
}

function isRecord(value: unknown): value is RecordValue {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function record(value: unknown): RecordValue {
  return isRecord(value) ? value : malformed();
}

function string(value: unknown): string {
  return typeof value === 'string' ? value : malformed();
}

function optionalString(value: unknown): string | undefined {
  return value == null ? undefined : string(value);
}

function number(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : malformed();
}

function integer(value: unknown): number {
  const result = number(value);
  return Number.isSafeInteger(result) && result >= 0 ? result : malformed();
}

function boolean(value: unknown): boolean {
  return typeof value === 'boolean' ? value : malformed();
}

function array(value: unknown): unknown[] {
  return Array.isArray(value) ? value : malformed();
}

function decimal(value: unknown): string {
  const result = typeof value === 'number' ? String(number(value)) : string(value);
  return /^\d+(?:\.\d+)?$/.test(result) ? result : malformed();
}

function optionalDecimal(value: unknown): string | undefined {
  return value == null ? undefined : decimal(value);
}

function usage(value: unknown): TokenUsage | undefined {
  if (value == null) return undefined;
  const raw = record(value);
  const result: TokenUsage = {};
  for (const [key, amount] of Object.entries(raw)) {
    if (amount != null) result[key] = typeof amount === 'number' ? integer(amount) : decimal(amount);
  }
  return result;
}

function billing(value: unknown): Billing | undefined {
  if (value == null) return undefined;
  const raw = record(value);
  return {
    version: integer(raw.version), status: string(raw.status), currency: optionalString(raw.currency),
    totalUsd: optionalDecimal(raw['total-usd']), reason: optionalString(raw.reason),
    warning: optionalString(raw.warning), checkedAt: optionalString(raw['checked-at']),
  };
}

const PRIVACY_GUIDANCE = 'Remove sensitive content from the draft and its metadata, or use Capture conversation to filter and review it. If it still fails, ask the node operator to check the privacy policy.';

function summary(value: unknown): ArtifactSummary {
  const item = record(value);
  return {
    id: string(item.id), shortId: string(item.shortId),
    sessionId: string(item.sessionId), agentId: string(item.agentId),
    timestamp: integer(item.timestamp), costUsd: optionalDecimal(item.costUsd),
  };
}

/** Classify known failures without exposing server paths, request content, or credentials. */
function toolFailure(value: RecordValue): ApiError {
  const hints: string[] = [];
  if (typeof value.message === 'string') hints.push(value.message);
  if (Array.isArray(value.content)) {
    for (const block of value.content) {
      if (isRecord(block) && block.type === 'text' && typeof block.text === 'string') {
        hints.push(block.text);
      }
    }
  }
  const hint = hints.join(' ').toLowerCase();
  if (/capture blocked: filtering could not approve this input/.test(hint)) {
    // The adapter prevents artifact creation, but an embedded caller may already have persisted a job.
    return new ApiError(`SurStor’s privacy filter blocked this request. The artifact was not saved. ${PRIVACY_GUIDANCE}`, undefined, true);
  }
  if (/budget.*exceed|budgetexceeded/.test(hint)) {
    return new ApiError('This session has reached its configured budget. The artifact was not saved.', undefined, true);
  }
  if (/search.*unavailable|search.*disabled|searchunavailable/.test(hint)) {
    return new ApiError('Semantic search is currently unavailable. You can still browse and retrieve artifacts.');
  }
  if (/not found|artifactnotfound/.test(hint)) {
    return new ApiError('The requested artifact or session was not found. Refresh the records and try again.');
  }
  if (/exceeds export limit/.test(hint)) {
    return new ApiError('This session is too large for the backend export limit.');
  }
  if (/tamper|chain gap/.test(hint)) {
    return new ApiError('The backend could not verify the evidence chain. Inspect the session before relying on this record.');
  }
  return new ApiError('SurStor could not complete this operation. Check your input and the backend status.');
}

function toolPayload(value: unknown): RecordValue {
  const result = record(value);
  if (result.isError === true) throw toolFailure(result);
  if (isRecord(result.structuredContent)) return result.structuredContent;
  if (Array.isArray(result.content)) {
    for (const block of result.content) {
      if (!isRecord(block) || block.type !== 'text' || typeof block.text !== 'string') continue;
      try {
        const parsed: unknown = JSON.parse(block.text);
        if (isRecord(parsed)) return parsed;
      } catch {
        // A text block may be explanatory prose; another may hold the JSON result.
      }
    }
  }
  return malformed();
}

async function readSse(response: Response, id: number): Promise<RecordValue> {
  if (!response.body) return malformed();
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let data: string[] = [];
  let pendingCarriageReturn = false;

  const event = (): RecordValue | undefined => {
    if (!data.length) return undefined;
    let parsed: unknown;
    try { parsed = JSON.parse(data.join('\n')); } catch { return malformed(); }
    data = [];
    return isRecord(parsed) && parsed.id === id ? parsed : undefined;
  };

  const line = (value: string): RecordValue | undefined => {
    if (!value) return event();
    if (value.startsWith('data:')) {
      const contents = value.slice(5);
      data.push(contents.startsWith(' ') ? contents.slice(1) : contents);
    }
    return undefined;
  };

  try {
    while (true) {
      const chunk = await reader.read();
      let text = decoder.decode(chunk.value, { stream: !chunk.done });
      if (pendingCarriageReturn && text.startsWith('\n')) text = text.slice(1);
      if (text.length) pendingCarriageReturn = text.endsWith('\r');
      buffer += text.replace(/\r\n?/g, '\n');
      let end: number;
      while ((end = buffer.indexOf('\n')) !== -1) {
        const result = line(buffer.slice(0, end));
        buffer = buffer.slice(end + 1);
        if (result) return result;
      }
      if (chunk.done) {
        if (buffer) {
          const result = line(buffer);
          if (result) return result;
        }
        return event() ?? malformed();
      }
    }
  } finally {
    // A stream may remain open for notifications after this request completes.
    void reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
}

export function createSurStorApi(options: {
  fetch?: typeof globalThis.fetch;
  timeoutMs?: number;
  endpoint?: string;
  headers?: () => Record<string, string>;
  onAuthenticationLost?: () => void;
  encryptedTransport?: boolean;
} = {}): SurStorApi {
  const fetchRequest = options.fetch ?? ((...args: Parameters<typeof fetch>) => globalThis.fetch(...args));
  const timeoutMs = options.timeoutMs ?? 60_000;
  let sessionId: string | undefined;
  let protocol = INITIAL_PROTOCOL;
  let connected = false;
  let nextId = 0;
  let queue: Promise<unknown> = Promise.resolve();
  let accountGeneration = 0;

  function reset() {
    sessionId = undefined;
    protocol = INITIAL_PROTOCOL;
    connected = false;
  }

  function enqueue<T>(operation: () => Promise<T>): Promise<T> {
    const generation = accountGeneration;
    const result = queue.then(() => {
      if (generation !== accountGeneration) throw new ApiError('The account session changed. This request was not submitted.', 401, true);
      return operation();
    });
    queue = result.catch(() => undefined);
    return result;
  }

  async function rpc(method: string, params?: RecordValue, notification = false): Promise<unknown> {
    const generation = accountGeneration;
    const id = notification ? undefined : ++nextId;
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), timeoutMs);
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      Accept: 'application/json, text/event-stream',
      'MCP-Protocol-Version': protocol,
    };
    if (sessionId) headers['Mcp-Session-Id'] = sessionId;

    try {
      if (options.headers) {
        try { Object.assign(headers, options.headers()); }
        catch { throw new ApiError('Sign in again to continue. This request was not submitted.', 401, true); }
      }
      const response = await fetchRequest(options.endpoint ?? '/mcp', {
        method: 'POST', headers, credentials: 'same-origin', cache: 'no-store',
        redirect: 'error', signal: controller.signal,
        body: JSON.stringify({ jsonrpc: '2.0', id, method, ...(params ? { params } : {}) }),
      });
      if (generation !== accountGeneration) {
        void response.body?.cancel().catch(() => undefined);
        throw new ApiError('The account session changed while this request was running. Its response was discarded.');
      }
      if (!response.ok) {
        void response.body?.cancel().catch(() => undefined);
        if (response.status === 401 || response.status === 403 || response.status === 409) {
          reset();
          if (response.status === 401 || response.status === 409) options.onAuthenticationLost?.();
          throw new ApiError(options.onAuthenticationLost ? 'Your account session has ended. Sign in again to continue. This request was not submitted.' : 'Access was denied. Reload the page and sign in with your SurStor credentials.', response.status, true);
        }
        if (response.status === 404) {
          reset();
          throw new ApiError('The connection session expired or the backend is unavailable. Refresh to reconnect.', 404, true);
        }
        if (response.status === 429 && options.encryptedTransport) {
          // The Vault rate limiter rejects writes before dispatch.
          throw new ApiError('Vault rate limit reached. Wait a minute before resuming.', 429, true);
        }
        if (response.status === 413) {
          if (options.encryptedTransport) {
            throw new ApiError('Vault limit reached. Keep records below 64 KiB, or start a new session after 256 records. Accounts support 2,000 records; ask the operator if your account or storage is full.', 413, true);
          }
          throw new ApiError('This artifact is too large for the server request limit. Reduce its size and try again.', 413, true);
        }
        if (response.status === 422) {
          if (options.encryptedTransport) {
            throw new ApiError('The encrypted request was rejected before storage. Unlock the correct vault and check the artifact size before trying again.', 422, true);
          }
          // The node's ingress privacy guard rejects the request before JobManager/storage.
          throw new ApiError(`SurStor’s privacy filter blocked this request. Nothing was submitted to storage. ${PRIVACY_GUIDANCE}`, 422, true);
        }
        // An upstream timeout (including HTTP 408) can arrive after a write was accepted.
        throw new ApiError(`The backend returned HTTP ${response.status}. Please try again when it is available.`, response.status);
      }
      const returnedSession = response.headers.get('Mcp-Session-Id');
      if (returnedSession) sessionId = returnedSession;
      if (notification) {
        void response.body?.cancel().catch(() => undefined);
        return undefined;
      }
      let payload: unknown;
      if (response.headers.get('content-type')?.includes('text/event-stream')) {
        payload = await readSse(response, id!);
      } else {
        try { payload = await response.json(); } catch { return malformed(); }
      }
      const message = record(payload);
      if (message.jsonrpc !== '2.0' || message.id !== id) return malformed();
      if (isRecord(message.error)) {
        if (message.error.code === -32601 || message.error.code === -32602) {
          throw new ApiError('The backend does not support this request. Reload the application and try again.', undefined, true);
        }
        throw toolFailure(message.error);
      }
      if (!('result' in message)) return malformed();
      if (generation !== accountGeneration) throw new ApiError('The account session changed while this request was running. Its response was discarded.');
      return message.result;
    } catch (error) {
      if (controller.signal.aborted) throw new ApiError('The backend took too long to respond. Check the connection and try again.');
      if (error instanceof ApiError) throw error;
      throw new ApiError('Could not reach SurStor. Check your connection and try again.');
    } finally {
      clearTimeout(timeout);
    }
  }

  async function ensureConnected(): Promise<void> {
    if (connected) return;
    try {
      const result = record(await rpc('initialize', {
        protocolVersion: INITIAL_PROTOCOL,
        capabilities: {},
        clientInfo: { name: 'surstor-workspace', version: '1.0.0' },
      }));
      const negotiated = string(result.protocolVersion);
      if (!SUPPORTED_PROTOCOLS.has(negotiated)) {
        throw new ApiError('This backend uses an unsupported connection protocol. Update the frontend to connect.');
      }
      protocol = negotiated;
      await rpc('notifications/initialized', undefined, true);
      const names = new Set<string>();
      const cursors = new Set<string>();
      let cursor: string | undefined;
      do {
        const page = record(await rpc('tools/list', cursor ? { cursor } : {}));
        for (const tool of array(page.tools)) names.add(string(record(tool).name));
        cursor = optionalString(page.nextCursor);
        if (cursor) {
          if (cursors.has(cursor) || cursors.size >= 100) return malformed();
          cursors.add(cursor);
        }
      } while (cursor);
      const required = options.encryptedTransport ? REQUIRED_TOOLS.filter(name => name !== 'surstor_search' && name !== 'surstor_diff') : REQUIRED_TOOLS;
      if (required.some(name => !names.has(name))) {
        throw new ApiError('The connected backend is missing required SurStor tools. Check its installation.');
      }
      connected = true;
    } catch (error) {
      reset();
      throw error;
    }
  }

  function tool<T>(name: string, args: RecordValue, normalize: (value: RecordValue) => T, mutating = false): Promise<T> {
    // One queue per page prevents overlapping requests from racing the backend's session chain.
    return enqueue(async () => {
      await ensureConnected();
      const hadSession = Boolean(sessionId);
      const run = async () => normalize(toolPayload(await rpc('tools/call', { name, arguments: args })));
      try {
        return await run();
      } catch (error) {
        if (!mutating && hadSession && error instanceof ApiError && error.status === 404) {
          await ensureConnected();
          return run();
        }
        if (mutating && !(error instanceof ApiError && error.definitelyNotSaved)) {
          // A timeout or malformed reply can happen after a successful write. Never replay it.
          throw new ApiError(AMBIGUOUS_SAVE);
        }
        throw error;
      }
    });
  }

  return {
    reset: () => { accountGeneration++; reset(); },
    connect: () => enqueue(ensureConnected),
    list: (options = {}) => tool('surstor_list', { ...options }, value => ({
      items: array(value.items).map(summary), total: integer(value.total),
      offset: integer(value.offset), limit: integer(value.limit),
    })),
    retrieve: id => tool('surstor_retrieve', { id }, value => {
      const meta = record(value.metadata);
      const artifactId = string(meta.cell2Id);
      return {
        id: artifactId,
        content: typeof value.content === 'string' ? value.content : JSON.stringify(value.content, null, 2) ?? malformed(),
        contentFormat: typeof value.content === 'string' ? 'text' : 'json',
        conversationPrompt: isRecord(value.content) && typeof value.content.prompt === 'string'
          && typeof value.content.response === 'string' ? value.content.prompt : undefined,
        metadata: {
          ...meta, cell2Id: artifactId, cell1Id: optionalString(meta.cell1Id),
          sessionId: string(meta.sessionId), agentId: string(meta.agentId),
          timestamp: integer(meta.timestamp), modelVersion: optionalString(meta.modelVersion),
          tokenCount: usage(meta.tokenCount), costUsd: optionalDecimal(meta.costUsd),
          billing: billing(meta.billing), warning: optionalString(meta.warning ?? value.warning),
          priceScheduleId: optionalString(meta.priceScheduleId), prevEvent: optionalString(meta.prevEvent),
        },
      };
    }),
    sessions: () => tool('surstor_sessions', {}, value => array(value.items).map(item => {
      const session = record(item);
      return {
        sessionId: string(session.sessionId), head: optionalString(session.head) ?? null,
        count: integer(session.count), artifactCount: integer(session.artifactCount),
        totalCostUsd: decimal(session.totalCostUsd),
        unpricedCount: session.unpricedCount == null ? null : integer(session.unpricedCount),
        warning: optionalString(session.warning ?? value.warning),
        created: integer(session.created), updated: integer(session.updated),
      };
    })),
    search: (query, sessionId) => tool('surstor_search', { query, k: 20, ...(sessionId ? { sessionId } : {}) }, value => array(value.results).map(item => {
      const hit = record(item);
      return {
        id: string(hit.id), shortId: string(hit.shortId), score: number(hit.score),
        snippet: string(hit.snippet), sessionId: string(hit.sessionId), timestamp: integer(hit.timestamp),
      };
    })),
    store: (input, usageSummary) => tool('surstor_store', { ...input, ...(usageSummary ? { usageSummary } : {}) }, value => ({
      id: string(value.id), shortId: string(value.shortId), cell1Id: string(value.cell1Id),
    }), true),
    verify: id => tool('surstor_verify', { id, deep: true }, value => {
      const rawChecks = record(value.checks);
      const checks: Verification['checks'] = {};
      for (const key of ['branchRef', 'chain', 'schedule', 'signature'] as const) {
        if (rawChecks[key] != null) checks[key] = boolean(rawChecks[key]);
      }
      if (typeof rawChecks.message === 'string') {
        checks.message = 'The artifact could not be verified. It may be missing or its evidence may be incomplete.';
      }
      return { valid: boolean(value.valid), checks };
    }),
    diff: (idA, idB) => tool('surstor_diff', { idA, idB }, value => {
      const diffable = boolean(value.diffable);
      return diffable
        ? { diffable, diff: string(value.diff) }
        : { diffable, message: 'Only artifacts with text content can be compared.' };
    }),
    exportSession: sessionId => tool('surstor_export', { sessionId }, value => {
      if (value.format !== 'surstor-export/1') return malformed();
      string(value.sessionId);
      integer(value.exportedAt);
      record(value.session);
      array(value.artifacts);
      record(value.schedules);
      return value as ExportBundle;
    }),
  };
}

const transport = createSurStorApi(ACCOUNT_MODE ? {
  endpoint: `${APP_BASE}mcp`, headers: accountHeaders, onAuthenticationLost: lockAuthSession, encryptedTransport: true,
} : {});
export const api = ACCOUNT_MODE ? createEncryptedApi(transport, getVaultKeys) : transport;
if (ACCOUNT_MODE) onSessionExpired(() => api.reset());
