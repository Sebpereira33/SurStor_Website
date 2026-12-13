import { useCallback, useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { ArrowDownToLine, ArrowLeft, ArrowRight, Check, ChevronDown, CircleCheck, CircleX, Copy, FilePlus2, FileText, Fingerprint, Folder, GitCompareArrows, Layers3, LoaderCircle, MessageSquareText, Plus, RefreshCw, Search, ShieldCheck, Sparkles, UserRound, LockKeyhole, X } from 'lucide-react';
import { api } from './api';
import { ACCOUNT_MODE, CAPTURE_PATH } from './config';
import type { AuthSession } from './auth';
import { AccountDialog } from './Accounts';
import type { Artifact, ArtifactSummary, SearchHit, Session, StoreInput, Verification } from './types';
import './styles.css';

type LibraryItem = (ArtifactSummary | SearchHit) & { artifact?: Artifact; previewError?: boolean };
type DiffResult = Awaited<ReturnType<typeof api.diff>>;
const PAGE_SIZE = 20;
const SAMPLE = `SurStor project notes\n\nOur next milestone is a working storage demo by 30 September.\n\nThe demo should save an artifact, ${ACCOUNT_MODE ? 'find it with private text search' : 'find it with natural language'}, verify its integrity, and export the session.\n\nNext step: share the first draft with the team.`;
const errorMessage = (error: unknown) => error instanceof Error ? error.message : 'Something went wrong. Please try again.';
const shortId = (id: string) => `ss_${id.slice(0, 12)}`;
const titleOf = (content: string) => content.split('\n').find(line => line.trim())?.replace(/^#{1,6}\s+/, '').trim().slice(0, 100) || 'Untitled artifact';
const dateOf = (timestamp: number, full = false) => new Intl.DateTimeFormat(undefined, full ? { dateStyle: 'medium', timeStyle: 'short' } : { month: 'short', day: 'numeric' }).format(new Date(timestamp));
const ESTIMATE_WARNING = 'Estimated API cost, not a provider invoice. Rates come from a dated or operator-installed schedule; usage is caller-supplied. Only supplied, supported charges are counted. Unpriced records are excluded. Verification checks integrity and arithmetic, not the provider’s bill.';

function BillingView({ artifact }: { artifact: Artifact }) {
  const { billing, costUsd, warning } = artifact.metadata;
  const supported = !billing || billing.version === 2;
  const unpriced = billing?.status === 'unpriced' || (!billing && costUsd === undefined);
  const amount = billing?.totalUsd ?? costUsd;
  return <section className="billing-section" aria-label="Artifact billing">
    <div className="section-heading"><h3>Cost estimate</h3><span>{billing ? `Billing v${billing.version}` : 'Legacy record'}</span></div>
    <p className="billing-amount">{!supported ? 'Unsupported billing version' : unpriced ? 'Unpriced' : amount !== undefined ? `$${amount} ${billing?.currency || 'USD'}` : 'Estimate unavailable'}</p>
    {unpriced && <p className="billing-reason">{billing?.reason || 'No cost estimate was recorded.'} This record is excluded from cost totals; it is not a claim of free usage.</p>}
    {billing?.checkedAt && <p className="billing-source-date">Price snapshot checked: {billing.checkedAt.slice(0, 10)}</p>}
    <p className="billing-warning">{warning || billing?.warning || ESTIMATE_WARNING}</p>
  </section>;
}

function SessionBilling({ session }: { session: Session }) {
  const coverage = session.unpricedCount === null
    ? 'Historical unpriced count unknown'
    : `${session.unpricedCount} unpriced ${session.unpricedCount === 1 ? 'record' : 'records'} excluded`;
  return <details className="session-billing">
    <summary><span>Session estimate <strong>${session.totalCostUsd} USD</strong></span><span>{coverage}</span></summary>
    <p>Estimated API costs, not provider invoices. A zero total does not mean all activity was free.</p>
    <p className="billing-warning">{session.warning || ESTIMATE_WARNING}</p>
  </details>;
}

function Busy({ children = 'Loading…' }: { children?: ReactNode }) {
  return <span className="busy"><LoaderCircle size={15} className="spin" aria-hidden="true" />{children}</span>;
}

function ErrorNotice({ children, onRetry }: { children: ReactNode; onRetry?: () => void }) {
  return <div className="error-notice" role="alert"><CircleX size={17} aria-hidden="true" /><span>{children}</span>{onRetry && <button className="text-button" onClick={onRetry}>Try again</button>}</div>;
}

function Modal({ open, title, children, onClose, busy = false, className = '' }: { open: boolean; title: string; children: ReactNode; onClose: () => void; busy?: boolean; className?: string }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dialog = ref.current;
    if (open && dialog && !dialog.open) dialog.showModal();
    if (!open && dialog?.open) dialog.close();
  }, [open]);
  return <dialog ref={ref} className={`modal ${className}`} aria-label={title} onCancel={event => { event.preventDefault(); if (!busy) onClose(); }} onClose={() => { if (open && !busy) onClose(); }}>
    <div className="modal-header"><div><span className="eyebrow">SURSTOR WORKSPACE</span><h2>{title}</h2></div><button type="button" className="icon-button" aria-label="Close dialog" disabled={busy} onClick={onClose}><X size={20} /></button></div>
    {children}
  </dialog>;
}

function SaveDialog({ open, sessionId, sessions, onClose, onSaved }: { open: boolean; sessionId: string; sessions: Session[]; onClose: () => void; onSaved: (id: string, sessionId: string) => void }) {
  const [content, setContent] = useState('');
  const [session, setSession] = useState(sessionId || 'my-first-session');
  const [contentType, setContentType] = useState<StoreInput['contentType']>('text');
  const [agentId, setAgentId] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const previousOpen = useRef(false);
  useEffect(() => {
    if (open && !previousOpen.current && !content) setSession(sessionId || 'my-first-session');
    previousOpen.current = open;
  }, [open, sessionId, content]);
  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (saving) return;
    if (!content.trim() || !session.trim()) { setError('Add some content and a session name.'); return; }
    setSaving(true); setError('');
    try {
      const result = await api.store({ content, contentType, sessionId: session.trim(), ...(agentId.trim() ? { agentId: agentId.trim() } : {}) });
      setContent(''); setAgentId('');
      onSaved(result.id, session.trim());
    } catch (error) { setError(errorMessage(error)); }
    finally { setSaving(false); }
  }
  return <Modal open={open} title="Save an artifact" onClose={onClose} busy={saving}>
    <form onSubmit={save}>
      <div className="modal-body">
        <p className="modal-description">{ACCOUNT_MODE ? 'Content and labels are encrypted in your browser before saving.' : 'A note, a draft, a tool result. Give your work a place in the record.'}</p>
        {ACCOUNT_MODE && <p className="field-hint">64 KiB per record · 256 records per session</p>}
        <div className="field-label-row"><label htmlFor="artifact-content">Content <span className="required" aria-hidden="true">*</span></label><button type="button" className="text-button" disabled={saving} onClick={() => setContent(SAMPLE)}><Sparkles size={13} />Use sample text</button></div>
        <textarea autoFocus id="artifact-content" aria-label="Content" name="content" className="content-input" rows={9} required value={content} onChange={event => setContent(event.target.value)} placeholder="Write or paste something you want to keep…" disabled={saving} />
        <div className="form-row"><div className="field"><label htmlFor="artifact-session">Session <span className="required" aria-hidden="true">*</span></label><input id="artifact-session" aria-label="Session" name="session" list="existing-sessions" required maxLength={200} value={session} onChange={event => setSession(event.target.value)} disabled={saving} /><datalist id="existing-sessions">{sessions.map(item => <option key={item.sessionId} value={item.sessionId} />)}</datalist><span className="field-hint">Group related work under one name.</span></div><div className="field"><label htmlFor="artifact-type">Content type</label><div className="select-wrap"><select id="artifact-type" value={contentType} onChange={event => setContentType(event.target.value as StoreInput['contentType'])} disabled={saving}><option value="text">Text</option><option value="patch">Patch</option><option value="model-output">Model output</option><option value="tool-result">Tool result</option></select><ChevronDown size={14} /></div></div></div>
        <div className="field"><label htmlFor="artifact-agent">Agent <span className="optional">(optional)</span></label><input id="artifact-agent" value={agentId} onChange={event => setAgentId(event.target.value)} placeholder="e.g. research-assistant" maxLength={200} disabled={saving} /></div>
        {error && <ErrorNotice>{error}<small>Your draft is still here. If the connection failed, check the library before saving again.</small>{!ACCOUNT_MODE && <a href={CAPTURE_PATH} target="_blank" rel="noopener noreferrer">Capture conversation<ArrowRight size={13} /></a>}</ErrorNotice>}
        <div className="immutable-note"><Fingerprint size={17} aria-hidden="true" /><p>Artifacts are permanent records. To make a change, save a new version in the same session.</p></div>
      </div>
      <div className="modal-footer"><button type="button" className="button secondary" disabled={saving} onClick={onClose}>Cancel</button><button type="submit" className="button primary" disabled={saving || !content.trim() || !session.trim()}>{saving ? <Busy>Saving…</Busy> : <><Plus size={16} />Save artifact</>}</button></div>
    </form>
  </Modal>;
}

function VerificationView({ verification }: { verification: Verification }) {
  const checks: [keyof Verification['checks'], string][] = ACCOUNT_MODE
    ? [['clientContent', 'Client content authentication'], ['branchRef', 'Ciphertext reference'], ['chain', 'Ciphertext session chain'], ['signature', 'Node signature']]
    : [['branchRef', 'Content reference'], ['chain', 'Session chain'], ['schedule', 'Price schedule'], ['signature', 'Node signature']];
  return <div className={`verification ${verification.valid ? 'valid' : 'invalid'}`} aria-live="polite"><div className="verification-title">{verification.valid ? <ShieldCheck size={18} /> : <CircleX size={18} />}<strong>{verification.valid ? 'Integrity verified' : 'Verification failed'}</strong></div><div className="verification-checks">{checks.map(([key, label]) => <div key={key}>{verification.checks[key] === true ? <CircleCheck size={14} /> : <CircleX size={14} />}<span>{label}</span><span className="check-result">{verification.checks[key] === true ? 'Passed' : verification.checks[key] === false ? 'Failed' : 'Unavailable'}</span></div>)}</div>{(verification.message || verification.checks.message) && <p>{verification.message || verification.checks.message}</p>}<p className="verification-footnote">{ACCOUNT_MODE ? 'AES-GCM authenticates the decrypted content with your vault key. The node signature attests the stored ciphertext; it does not independently confirm the content’s claims.' : 'Checks the stored record and its evidence. Client-supplied details are not independently confirmed.'}</p></div>;
}

function Detail({ artifact, loading, error, onRetry, onClose, onExport, exporting }: { artifact?: Artifact; loading: boolean; error: string; onRetry: () => void; onClose: () => void; onExport: (sessionId: string) => void; exporting: boolean }) {
  const [verification, setVerification] = useState<Verification>();
  const [verifying, setVerifying] = useState(false);
  const [verifyError, setVerifyError] = useState('');
  const [copied, setCopied] = useState(false);
  const [copyError, setCopyError] = useState('');
  const verifyGeneration = useRef(0);
  const copiedTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => {
    verifyGeneration.current++; setVerification(undefined); setVerifyError(''); setVerifying(false); setCopied(false); setCopyError('');
    return () => { verifyGeneration.current++; if (copiedTimer.current) clearTimeout(copiedTimer.current); };
  }, [artifact?.id]);
  async function verify() {
    if (!artifact || verifying) return;
    const generation = ++verifyGeneration.current;
    setVerifying(true); setVerifyError('');
    try { const result = await api.verify(artifact.id); if (generation === verifyGeneration.current) setVerification(result); }
    catch (error) { if (generation === verifyGeneration.current) setVerifyError(errorMessage(error)); }
    finally { if (generation === verifyGeneration.current) setVerifying(false); }
  }
  async function copy() {
    if (!artifact) return;
    const generation = verifyGeneration.current;
    try { await navigator.clipboard.writeText(artifact.id); if (generation !== verifyGeneration.current) return; setCopied(true); setCopyError(''); copiedTimer.current = setTimeout(() => setCopied(false), 2000); }
    catch { if (generation === verifyGeneration.current) setCopyError('Could not copy. Select the full ID below to copy it manually.'); }
  }
  if (loading) return <div className="detail-state"><Busy>Opening artifact…</Busy></div>;
  if (error) return <div className="detail-state"><ErrorNotice onRetry={onRetry}>{error}</ErrorNotice><button className="button secondary mobile-only" onClick={onClose}><ArrowLeft size={15} />Back to library</button></div>;
  if (!artifact) return <div className="detail-state quiet-detail"><div className="outline-icon"><FileText size={25} strokeWidth={1.3} /></div><h3>A closer look at your work</h3><p>Select an artifact to read its content,<br />inspect its origin, and verify its integrity.</p><span className="mini-rule" /><span className="eyebrow">CONTENT. CONTEXT. CONFIDENCE.</span></div>;
  const metadata = artifact.metadata;
  return <>
    <div className="detail-toolbar"><button className="text-button mobile-only" onClick={onClose}><ArrowLeft size={15} />Library</button><span className="eyebrow">ARTIFACT DETAILS</span><button className="icon-button" onClick={onClose} aria-label="Close artifact"><X size={17} /></button></div>
    <div className="detail-scroll">
      <div className="detail-heading"><div className="detail-label"><FileText size={16} /><span>Stored artifact</span><span className="dot" /><time dateTime={new Date(metadata.timestamp).toISOString()}>{dateOf(metadata.timestamp)}</time></div><h2>{titleOf(artifact.conversationPrompt ?? artifact.content)}</h2><button className="artifact-id" onClick={copy} aria-label="Copy artifact ID"><span>{shortId(artifact.id)}</span>{copied ? <Check size={13} /> : <Copy size={13} />}<span className="copy-feedback" aria-live="polite">{copied ? 'Copied' : ''}</span></button></div>
      <div className="content-panel"><div className="content-panel-label"><span>CONTENT</span><span>{ACCOUNT_MODE ? 'Decrypted in this browser' : artifact.contentFormat === 'json' ? 'Structured JSON' : 'Plain text'}</span></div><pre data-testid="artifact-content">{artifact.content}</pre></div>
      <section className="provenance"><div className="section-heading"><h3><Fingerprint size={16} />Provenance</h3><span>{ACCOUNT_MODE ? 'Decrypted in this browser' : 'Recorded at source'}</span></div><dl><div><dt>Session</dt><dd>{metadata.sessionId}</dd></div><div><dt>Agent</dt><dd>{metadata.agentId || 'Not provided'}</dd></div>{metadata.modelVersion && <div><dt>Model</dt><dd>{metadata.modelVersion}</dd></div>}<div><dt>Saved</dt><dd>{dateOf(metadata.timestamp, true)}</dd></div>{metadata.tokenCount && <div><dt>Recorded usage</dt><dd>{Object.entries(metadata.tokenCount).map(([key, value]) => `${key}: ${value?.toLocaleString() ?? '—'}`).join(' · ')}</dd></div>}<div className="full-id-row"><dt>Artifact ID</dt><dd className="full-id">{artifact.id}</dd></div></dl>{copyError && <p className="inline-error" role="alert">{copyError}</p>}</section>
      {!ACCOUNT_MODE && <BillingView artifact={artifact} />}
      <section className="integrity-section"><div className="section-heading"><h3><ShieldCheck size={16} />Integrity</h3></div><p>{ACCOUNT_MODE ? 'Authenticate decrypted content with your key, then check the stored ciphertext and node signature.' : 'Check the content reference, session history, pricing evidence, and signature.'}</p><button className="button secondary verify-button" onClick={verify} disabled={verifying}>{verifying ? <Busy>Verifying…</Busy> : <><ShieldCheck size={15} />{verification ? 'Verify again' : 'Verify integrity'}</>}</button>{verifyError && <ErrorNotice>{verifyError}</ErrorNotice>}{verification && <VerificationView verification={verification} />}</section>
      <div className="export-section"><div><h3>Take the evidence with you</h3><p>{ACCOUNT_MODE ? 'Download the original signed ciphertext bundle. Your encryption key is needed to read its contents.' : 'Download this session as a JSON evidence bundle.'}</p></div><button className="icon-button" aria-label={ACCOUNT_MODE ? 'Export encrypted session' : 'Export session'} title={ACCOUNT_MODE ? 'Export encrypted session' : 'Export session'} onClick={() => onExport(metadata.sessionId)} disabled={exporting}>{exporting ? <LoaderCircle size={19} className="spin" /> : <ArrowDownToLine size={19} />}</button></div>
    </div>
  </>;
}

export default function App({ accountSession, authEpoch = 0, suspended = false, onSignedOut = () => undefined }: { accountSession?: AuthSession; authEpoch?: number; suspended?: boolean; onSignedOut?: (notice?: string) => void } = {}) {
  const [accountOpen, setAccountOpen] = useState(false);
  const searchEnabled = ACCOUNT_MODE || (accountSession?.encryption.searchEnabled ?? true);
  const [connected, setConnected] = useState(false);
  const [connecting, setConnecting] = useState(true);
  const [connectionError, setConnectionError] = useState('');
  const [connectionAttempt, setConnectionAttempt] = useState(0);
  const [sessions, setSessions] = useState<Session[]>([]);
  const [sessionsError, setSessionsError] = useState('');
  const [sessionId, setSessionId] = useState('');
  const [queryInput, setQueryInput] = useState('');
  const [query, setQuery] = useState('');
  const [items, setItems] = useState<LibraryItem[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [listError, setListError] = useState('');
  const [refresh, setRefresh] = useState(0);
  const [selectedId, setSelectedId] = useState('');
  const [artifact, setArtifact] = useState<Artifact>();
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailError, setDetailError] = useState('');
  const [detailAttempt, setDetailAttempt] = useState(0);
  const [saveOpen, setSaveOpen] = useState(false);
  const [comparison, setComparison] = useState<string[]>([]);
  const [diffOpen, setDiffOpen] = useState(false);
  const [diffLoading, setDiffLoading] = useState(false);
  const [diffResult, setDiffResult] = useState<DiffResult>();
  const [diffError, setDiffError] = useState('');
  const [exporting, setExporting] = useState(false);
  const [exportError, setExportError] = useState('');
  const [notice, setNotice] = useState('');
  const cache = useRef(new Map<string, Artifact>());
  const listGeneration = useRef(0);
  const diffGeneration = useRef(0);
  const memoryGeneration = useRef(0);

  useEffect(() => {
    if (!ACCOUNT_MODE || !suspended) return;
    memoryGeneration.current++; listGeneration.current++; diffGeneration.current++;
    cache.current.clear();
    setSessions([]); setItems([]); setArtifact(undefined); setSelectedId('');
    setSessionId(''); setQuery(''); setQueryInput(''); setComparison([]);
    setDiffResult(undefined); setDiffOpen(false); setTotal(0); setNotice('');
    setAccountOpen(false); setExportError(''); setExporting(false); setConnected(false);
  }, [suspended]);

  useEffect(() => () => {
    memoryGeneration.current++; listGeneration.current++; diffGeneration.current++;
    cache.current.clear();
  }, []);

  useEffect(() => {
    let active = true;
    if (suspended) { setConnected(false); setConnecting(false); return; }
    setConnecting(true); setConnectionError('');
    api.connect().then(() => { if (active) setConnected(true); }).catch(error => { if (active) { setConnectionError(errorMessage(error)); setConnected(false); } }).finally(() => { if (active) setConnecting(false); });
    return () => { active = false; };
  }, [connectionAttempt, authEpoch, suspended]);

  useEffect(() => {
    if (!connected || suspended) return;
    let active = true;
    api.sessions().then(result => { if (active) { setSessions(result.sort((a, b) => b.updated - a.updated)); setSessionsError(''); } }).catch(error => { if (active) setSessionsError(errorMessage(error)); });
    return () => { active = false; };
  }, [connected, refresh, suspended, authEpoch]);

  const hydrate = useCallback(async (rows: (ArtifactSummary | SearchHit)[]): Promise<LibraryItem[]> => {
    const generation = memoryGeneration.current;
    return Promise.all(rows.map(async item => {
      try {
        const stored = cache.current.get(item.id) || await api.retrieve(item.id);
        if (generation !== memoryGeneration.current) throw new Error('Vault locked.');
        cache.current.set(item.id, stored);
        return { ...item, artifact: stored };
      } catch { return { ...item, previewError: true }; }
    }));
  }, []);

  useEffect(() => {
    if (!connected || suspended) return;
    const generation = ++listGeneration.current;
    setLoading(true); setLoadingMore(false); setListError(''); setItems([]); setTotal(0);
    async function load() {
      try {
        const result = query ? await api.search(query, sessionId || undefined) : await api.list({ sessionId: sessionId || undefined, limit: PAGE_SIZE, offset: 0 });
        if (generation !== listGeneration.current) return;
        const rows = Array.isArray(result) ? result : result.items;
        setItems(rows); setTotal(Array.isArray(result) ? result.length : result.total); setLoading(false);
        const hydrated = await hydrate(rows);
        if (generation !== listGeneration.current) return;
        const previews = new Map(hydrated.map(item => [item.id, item]));
        setItems(previous => previous.map(item => previews.get(item.id) || item));
      } catch (error) { if (generation === listGeneration.current) { setListError(errorMessage(error)); setLoading(false); } }
    }
    void load();
    return () => { listGeneration.current++; };
  }, [connected, sessionId, query, refresh, hydrate, suspended, authEpoch]);

  useEffect(() => {
    setArtifact(undefined); setDetailError('');
    if (!selectedId || suspended) { setDetailLoading(false); return; }
    let active = true;
    const existing = cache.current.get(selectedId);
    if (existing) { setArtifact(existing); setDetailLoading(false); return; }
    setDetailLoading(true);
    api.retrieve(selectedId).then(result => { if (active) { cache.current.set(selectedId, result); setArtifact(result); } }).catch(error => { if (active) setDetailError(errorMessage(error)); }).finally(() => { if (active) setDetailLoading(false); });
    return () => { active = false; };
  }, [selectedId, detailAttempt, suspended, authEpoch]);

  async function loadMore() {
    if (loadingMore) return;
    const generation = listGeneration.current;
    setLoadingMore(true); setListError('');
    try {
      const result = await api.list({ sessionId: sessionId || undefined, offset: items.length, limit: PAGE_SIZE });
      if (generation !== listGeneration.current) return;
      const hydrated = await hydrate(result.items);
      if (generation !== listGeneration.current) return;
      setItems(previous => [...previous, ...hydrated]); setTotal(result.total);
    } catch (error) { if (generation === listGeneration.current) setListError(errorMessage(error)); }
    finally { if (generation === listGeneration.current) setLoadingMore(false); }
  }

  function selectSession(id: string) {
    setSessionId(id); setSelectedId(''); setComparison([]); setNotice(''); setExportError('');
  }
  function search(event: FormEvent<HTMLFormElement>) {
    event.preventDefault(); setQuery(queryInput.trim()); setSelectedId(''); setComparison([]); setRefresh(value => value + 1);
  }
  function clearSearch() { setQuery(''); setQueryInput(''); setSelectedId(''); setComparison([]); }
  function toggleComparison(id: string) { setComparison(previous => previous.includes(id) ? previous.filter(item => item !== id) : previous.length < 2 ? [...previous, id] : previous); }

  async function compare() {
    if (comparison.length !== 2) return;
    const generation = ++diffGeneration.current;
    setDiffOpen(true); setDiffLoading(true); setDiffError(''); setDiffResult(undefined);
    try { const result = await api.diff(comparison[0], comparison[1]); if (generation === diffGeneration.current) setDiffResult(result); }
    catch (error) { if (generation === diffGeneration.current) setDiffError(errorMessage(error)); }
    finally { if (generation === diffGeneration.current) setDiffLoading(false); }
  }
  function closeDiff() { diffGeneration.current++; setDiffOpen(false); }

  async function exportSession(id: string) {
    if (exporting) return;
    const generation = memoryGeneration.current;
    setExporting(true); setExportError('');
    try {
      const bundle = await api.exportSession(id);
      if (generation !== memoryGeneration.current) return;
      const blob = new Blob([JSON.stringify(bundle, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a'); link.href = url; link.download = ACCOUNT_MODE ? `surstor-encrypted-session-${Date.now()}.json` : `surstor-${id.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 80) || 'session'}.json`;
      document.body.appendChild(link); link.click(); link.remove(); setTimeout(() => URL.revokeObjectURL(url), 1000);
      setNotice(ACCOUNT_MODE ? 'Encrypted evidence bundle downloaded. Keep your recovery code separately.' : `Export downloaded for ${id}.`);
    } catch (error) { if (generation === memoryGeneration.current) setExportError(errorMessage(error)); }
    finally { if (generation === memoryGeneration.current) setExporting(false); }
  }

  const allCount = sessions.reduce((sum, session) => sum + session.artifactCount, 0);
  const hasSelection = Boolean(selectedId);
  const activeSession = sessions.find(session => session.sessionId === sessionId);

  return <div className="app-shell">
    {accountOpen && accountSession && !suspended && <AccountDialog session={accountSession} onClose={() => setAccountOpen(false)} onSignedOut={onSignedOut} />}
    <a className="skip-link" href="#main-content">Skip to content</a>
    <aside className="sidebar" aria-label="Workspace navigation" hidden={suspended} style={suspended ? { display: 'none' } : undefined}>
      <a href="#" className="brand" onClick={event => { event.preventDefault(); selectSession(''); clearSearch(); }} aria-label="SurStor home"><span className="brand-mark"><Layers3 size={24} strokeWidth={1.65} /></span><span>SurStor<span className="brand-eu">EU</span></span></a>
      <div className="workspace-label"><span className="workspace-symbol">S</span><div>{accountSession ? accountSession.user!.username : 'Explorer'}<span>{accountSession ? 'Your encrypted workspace' : 'Your artifact workspace'}</span></div><span className="workspace-version">01</span></div>
      <nav className="library-nav"><span className="sidebar-label">WORKSPACE</span><button className={`nav-item ${!sessionId ? 'active' : ''}`} onClick={() => selectSession('')}><Layers3 size={17} /><span>All artifacts</span>{connected && !sessionsError && <span className="nav-count">{allCount}</span>}</button></nav>
      <div className="session-nav"><div className="session-nav-heading"><span className="sidebar-label">SESSIONS</span><span>{sessions.length.toString().padStart(2, '0')}</span></div><div className="session-list">{sessions.map(session => <button key={session.sessionId} className={`nav-item session-item ${sessionId === session.sessionId ? 'active' : ''}`} onClick={() => selectSession(session.sessionId)} title={session.sessionId}><Folder size={15} /><span>{session.sessionId}</span><span className="nav-count">{session.artifactCount}</span></button>)}{connected && !sessions.length && !sessionsError && <p className="sidebar-empty">Your sessions will appear here<br />when you save your first artifact.</p>}{sessionsError && <div className="sidebar-error"><p>Could not load sessions.</p><button onClick={() => setRefresh(value => value + 1)}>Try again</button></div>}</div></div>
      <div className="sidebar-bottom"><div className="sidebar-note"><Fingerprint size={22} strokeWidth={1.2} /><p>A lasting record<br />of work in progress.</p></div><div className="connection-status" role="status"><span className={`status-dot ${connected ? 'online' : connectionError ? 'offline' : ''}`} /><span>{connecting ? 'Connecting…' : connected ? 'Connected' : 'Connection unavailable'}</span><span className="status-protocol">MCP</span></div></div>
    </aside>

    <main id="main-content" className="main-workspace" hidden={suspended} style={suspended ? { display: 'none' } : undefined}>
      <div className="topbar"><span className="breadcrumb"><span>Workspace</span><span>/</span><strong>Artifacts</strong></span><div className="topbar-right"><span className="environment-label"><span className="small-square" />EXPLORER</span><span className="avatar" aria-label="SurStor workspace">S</span>{accountSession && <button className="button secondary account-open-button" onClick={() => setAccountOpen(true)}><UserRound size={16} />Account</button>}</div></div>
      <header className="page-header"><div><div className="eyebrow page-eyebrow">YOUR WORK, REMEMBERED</div><h1>Artifact library<span className="heading-period">.</span></h1><p>Save something useful. Find it later. Know where it came from.</p></div><button className="button primary new-artifact" onClick={() => { setNotice(''); setSaveOpen(true); }} disabled={!connected}><Plus size={17} />New artifact</button></header>
      {!ACCOUNT_MODE && <div className="capture-entry"><a href={CAPTURE_PATH} target="_blank" rel="noopener noreferrer"><MessageSquareText size={16} />Capture conversation<ArrowRight size={14} /></a><span>Filter and review a prompt and response before saving. {searchEnabled ? 'Browse captured conversations here; semantic search covers text artifacts.' : 'Your captured conversations stay in your own encrypted workspace.'}</span></div>}
      <div className="mobile-session"><label htmlFor="mobile-session">Session</label><div className="select-wrap"><select id="mobile-session" aria-label="Filter by session" value={sessionId} onChange={event => selectSession(event.target.value)}><option value="">All artifacts</option>{sessions.map(session => <option key={session.sessionId} value={session.sessionId}>{session.sessionId} ({session.artifactCount})</option>)}</select><ChevronDown size={15} /></div></div>
      {connectionError && <ErrorNotice onRetry={() => setConnectionAttempt(value => value + 1)}>{connectionError}</ErrorNotice>}
      {notice && <div className="notice" role="status"><CircleCheck size={16} /><span>{notice}</span><button className="icon-button" aria-label="Dismiss notification" onClick={() => setNotice('')}><X size={14} /></button></div>}
      {exportError && <ErrorNotice>{exportError}</ErrorNotice>}
      <div className="search-toolbar">{searchEnabled ? <form className="search-form" role="search" onSubmit={search}><Search size={19} aria-hidden="true" /><input type="search" aria-label="Search artifacts" value={queryInput} onChange={event => setQueryInput(event.target.value)} placeholder={ACCOUNT_MODE ? 'Search text privately in your browser…' : 'Ask your library a question…'} disabled={!connected} />{(queryInput || query) && <button className="icon-button" type="button" aria-label="Clear search" onClick={clearSearch}><X size={15} /></button>}<button type="submit" className="search-submit" disabled={!connected || !queryInput.trim() || loading}>Search<ArrowRight size={14} /></button></form> : <div className="encrypted-library-note"><LockKeyhole size={17} /><span>Encrypted storage. Browse by session; semantic search is unavailable.</span></div>}<button className="icon-button refresh-button" aria-label="Refresh library" title="Refresh library" disabled={!connected || loading} onClick={() => setRefresh(value => value + 1)}><RefreshCw size={17} className={loading ? 'spin' : ''} /></button></div>
      <div className="library-meta"><div><span className="library-scope">{query ? 'Search results' : sessionId || 'All artifacts'}</span>{!loading && connected && <span className="count-badge">{total}</span>}{query && <span className="search-context">for “{query}”</span>}</div><span className="library-sort">{query ? ACCOUNT_MODE ? 'Local text matches · up to 20 results' : 'Ranked by semantic similarity · up to 20 results' : 'Select two to compare'}</span></div>

      {!ACCOUNT_MODE && activeSession && !sessionsError && <SessionBilling session={activeSession} />}

      <div className={`library-workspace ${hasSelection ? 'has-selection' : ''}`}>
        <section className="artifact-list-panel" aria-label="Artifact library">
          <div className="artifact-list-scroll">
            {listError && <ErrorNotice onRetry={() => items.length ? void loadMore() : setRefresh(value => value + 1)}>{listError}</ErrorNotice>}
            {(loading || connecting) && <div className="list-loading" role="status"><Busy>Loading your library…</Busy>{[1, 2, 3, 4].map(item => <div className="skeleton-row" key={item}><span /><div><span /><span /><span /></div></div>)}</div>}
            {!loading && !connecting && connected && !listError && items.length === 0 && <div className="empty-library"><div className="empty-artwork"><div /><div /><span>{query ? <Search size={27} strokeWidth={1.3} /> : <FilePlus2 size={27} strokeWidth={1.3} />}</span></div><span className="eyebrow">{query ? 'KEEP EXPLORING' : 'No artifacts yet'}</span><h2>{query ? 'No matches this time' : sessionId ? 'Nothing in this session yet' : 'Good work deserves a memory.'}</h2><p>{query ? 'Try a different phrase or look across all your sessions.' : 'Save a project note, an AI response, or a first draft. This is where its story starts.'}</p>{query ? <button className="button secondary" onClick={clearSearch}>Clear search<ArrowRight size={15} /></button> : <button className="button secondary" onClick={() => setSaveOpen(true)}>Save your first artifact<ArrowRight size={15} /></button>}</div>}
            {!loading && items.map(item => {
              const content = item.artifact?.content || ('snippet' in item ? item.snippet : '');
              const title = content ? titleOf(item.artifact?.conversationPrompt ?? content) : item.previewError ? 'Preview unavailable' : shortId(item.id);
              const preview = content.split('\n').filter(line => line.trim()).slice(1).join(' ').slice(0, 140) || (content ? 'Open to explore this artifact and its evidence.' : item.previewError ? 'Open this artifact to try loading its content.' : 'Loading content preview…');
              const checked = comparison.includes(item.id);
              return <article className={`artifact-row ${selectedId === item.id ? 'selected' : ''} ${checked ? 'comparing' : ''}`} data-testid="artifact-row" data-artifact-id={item.id} key={item.id}><div className="row-selection"><input type="checkbox" aria-label={`Compare artifact ${item.id}`} checked={checked} disabled={!checked && comparison.length === 2} onChange={() => toggleComparison(item.id)} /></div><button className="artifact-open" aria-label={`View artifact ${item.id}`} onClick={() => setSelectedId(item.id)}><div className="row-topline"><span className="row-file-icon"><FileText size={15} /></span><span className="row-session" title={item.sessionId}>{item.sessionId}</span><time dateTime={new Date(item.timestamp).toISOString()}>{dateOf(item.timestamp)}</time></div><h3>{title}</h3><p>{preview}</p><div className="row-footer"><code>{shortId(item.id)}</code>{'score' in item ? <span className="similarity">{ACCOUNT_MODE ? 'Text match' : `Similarity ${item.score.toFixed(3)}`}</span> : <span className="row-agent">{item.agentId || 'Unspecified agent'}</span>}<ArrowRight size={14} className="row-arrow" /></div></button></article>;
            })}
            {!loading && !query && items.length > 0 && <div className="pagination"><span>Showing {items.length} of {total}</span>{items.length < total && <button className="button secondary" disabled={loadingMore} onClick={loadMore}>{loadingMore ? <Busy>Loading…</Busy> : <>Load more<ChevronDown size={14} /></>}</button>}</div>}
          </div>
          {comparison.length > 0 && <div className="compare-tray"><GitCompareArrows size={18} /><span><strong>{comparison.length} of 2</strong> selected</span><button className="text-button" onClick={() => setComparison([])}>Clear</button><button className="button primary" disabled={comparison.length !== 2} onClick={compare}>Compare selected<ArrowRight size={14} /></button></div>}
        </section>
        <aside className="artifact-detail" aria-label="Artifact detail"><Detail artifact={artifact} loading={detailLoading} error={detailError} onRetry={() => setDetailAttempt(value => value + 1)} onClose={() => setSelectedId('')} onExport={exportSession} exporting={exporting} /></aside>
      </div>
      <footer className="workspace-footer"><span><Fingerprint size={13} />Preserved by SurStor</span><span>Every artifact has a story.</span></footer>
    </main>
    <SaveDialog open={saveOpen && !suspended} sessionId={sessionId} sessions={sessions} onClose={() => setSaveOpen(false)} onSaved={(id, savedSession) => { setSaveOpen(false); setSessionId(savedSession); setQuery(''); setQueryInput(''); setSelectedId(id); setComparison([]); setRefresh(value => value + 1); setNotice('Artifact saved. Its record is now part of this session.'); }} />
    <Modal open={diffOpen && !suspended} title="Compare artifacts" onClose={closeDiff} className="diff-modal"><div className="modal-body"><p className="modal-description">{ACCOUNT_MODE ? 'Compared privately in your browser. Selection order is A → B.' : 'See how two saved versions differ. Selection order is A → B.'}</p><div className="diff-ids"><span><strong>A</strong><code>{shortId(comparison[0] || '')}</code></span><ArrowRight size={15} /><span><strong>B</strong><code>{shortId(comparison[1] || '')}</code></span></div>{diffLoading && <div className="diff-loading"><Busy>Comparing artifacts…</Busy></div>}{diffError && <ErrorNotice onRetry={compare}>{diffError}</ErrorNotice>}{diffResult && (diffResult.diffable ? diffResult.diff ? <><div className="diff-legend"><span><i className="removed-dot" />Removed from A</span><span><i className="added-dot" />Added in B</span></div><pre className="diff-content" data-testid="artifact-diff">{diffResult.diff.split('\n').map((line, index) => <span key={index} className={line.startsWith('@@') ? 'diff-hunk' : line.startsWith('---') || line.startsWith('+++') ? 'diff-file' : line.startsWith('-') ? 'diff-removed' : line.startsWith('+') ? 'diff-added' : ''}>{line || ' '}{'\n'}</span>)}</pre></> : <div className="diff-identical"><CircleCheck size={24} /><h3>Same content, separate records.</h3><p>There are no text differences between these artifacts.</p></div> : <div className="diff-identical"><FileText size={24} /><h3>Comparison unavailable</h3><p>{diffResult.message || 'These artifacts cannot be compared as text.'}</p></div>)}</div><div className="modal-footer"><button className="button secondary" onClick={closeDiff}>Done</button></div></Modal>
  </div>;
}
