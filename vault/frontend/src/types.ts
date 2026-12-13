export interface TokenUsage {
  input?: number | string;
  output?: number | string;
  'cached-input'?: number | string;
  /** New billing schedules also accept charge units such as token-hours. */
  [charge: string]: number | string | undefined;
}

export interface Billing {
  version: number;
  status: string;
  currency?: string;
  totalUsd?: string;
  reason?: string;
  warning?: string;
  checkedAt?: string;
}

export type ContentType = 'text' | 'blob' | 'tool-result' | 'patch' | 'model-output';

export interface StoreInput {
  content: string;
  contentType?: ContentType;
  sessionId?: string;
  agentId?: string;
  modelVersion?: string;
  usage?: TokenUsage;
}

export interface ArtifactMetadata {
  cell2Id: string;
  cell1Id?: string;
  sessionId: string;
  agentId: string;
  modelVersion?: string;
  timestamp: number;
  tokenCount?: TokenUsage;
  /** The backend returns a decimal string. Missing means unpriced, not free. */
  costUsd?: string;
  billing?: Billing;
  warning?: string;
  priceScheduleId?: string;
  prevEvent?: string;
  [key: string]: unknown;
}

export interface Artifact {
  id: string;
  content: string;
  contentFormat: 'text' | 'json';
  conversationPrompt?: string;
  metadata: ArtifactMetadata;
  encryption?: { mode: 'end-to-end'; authenticated: true; recordId: string };
}

export interface ArtifactSummary {
  id: string;
  shortId: string;
  sessionId: string;
  agentId: string;
  timestamp: number;
  costUsd?: string;
}

export interface ArtifactPage {
  items: ArtifactSummary[];
  total: number;
  offset: number;
  limit: number;
}

export interface Session {
  sessionId: string;
  head: string | null;
  count: number;
  artifactCount: number;
  totalCostUsd: string;
  /** Null/missing historical coverage must never be presented as zero. */
  unpricedCount: number | null;
  warning?: string;
  created: number;
  updated: number;
}

export interface SearchHit {
  id: string;
  shortId: string;
  score: number;
  snippet: string;
  sessionId: string;
  timestamp: number;
}

export interface Verification {
  valid: boolean;
  checks: {
    branchRef?: boolean;
    chain?: boolean;
    schedule?: boolean;
    signature?: boolean;
    clientContent?: boolean;
    message?: string;
  };
  message?: string;
}

export interface DiffResult {
  diffable: boolean;
  diff?: string;
  message?: string;
}

export type JsonValue = null | boolean | number | string | JsonValue[] | { [key: string]: JsonValue };

/** Download the original JSON without normalizing signed evidence cells. */
export interface ExportBundle {
  format: string;
  sessionId: string;
  exportedAt: number;
  session: { [key: string]: JsonValue };
  artifacts: JsonValue[];
  schedules: { [key: string]: JsonValue };
  [key: string]: JsonValue;
}
