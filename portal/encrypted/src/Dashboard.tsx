import { PricingInfo, useCatalog } from '../../../src/analytics/Catalog';
import { estimate } from '../../../src/analytics/pricing';
import Analytics, { Filters } from '../../../src/analytics/Analytics';
import { useReport } from '../../../src/analytics/useReport';
import AdminUsage from './AdminUsage';
import { AgentKeys } from './AgentKeys';
import logo from '../../../public/surstor-logo-transparent.png';
import { useEffect, useMemo, useRef, useState } from 'react';
import { ArrowDownToLine, BarChart3, FileUp, LockKeyhole, RefreshCw, ShieldCheck, UserRound } from 'lucide-react';
import { AccountDialog, type WorkspaceProps } from '../../../vault/frontend/src/Accounts';
import { api, ApiError } from '../../../vault/frontend/src/api';
import { auth, lockAuthSession } from '../../../vault/frontend/src/auth';
import { fingerprint, loadUsage, parseImport, storeInput, usageSummary, type Snapshot, type UsageEvent, type UsageRecord } from './usage';

const number = (value: number | null) => value === null ? 'Unknown' : value.toLocaleString();
const message = (e: unknown) => e instanceof Error ? e.message : 'Unable to load records. Try again.';
const date = (value: string) => new Date(value).toLocaleString();


export default function Dashboard({ accountSession, authEpoch, suspended, onSignedOut }: WorkspaceProps) {
  const [snapshot, setSnapshot] = useState<Snapshot>(); const [error, setError] = useState('');
  const [progress, setProgress] = useState('');
  const [busy, setBusy] = useState(false); const [account, setAccount] = useState(false);
  const [view, setView] = useState<'overview' | 'connect' | 'admin'>('overview');
  const catalog = useCatalog();
  // Keep sealed event contents and fingerprints intact. Prices live only in this view.
  const priced = useMemo(() => (snapshot?.records ?? []).map(record => {
    const cost = estimate(record.event, catalog);
    return cost ? { ...record, event: { ...record.event, cost } } : record;
  }), [snapshot, catalog]);
  const report = useReport(priced);
  const records = report.rows;
  const [staged, setStaged] = useState<UsageEvent[]>([]); const [notice, setNotice] = useState('');
  const [selected, setSelected] = useState<UsageRecord>(); const [verified, setVerified] = useState<{ id: string; message: string }>();
  const calculated = selected && estimate(selected.event, catalog);
  const [eventPage, setEventPage] = useState(0);
  const detailsHeading = useRef<HTMLHeadingElement>(null);
  const opener = useRef<HTMLButtonElement>(null);
  useEffect(() => { if (selected) detailsHeading.current?.focus(); }, [selected]);
  useEffect(() => { setSelected(undefined); setVerified(undefined); }, [eventPage, view]);
  const generation = useRef(0); const running = useRef(false);
  const fileInput = useRef<HTMLInputElement>(null);
  const active = (g: number) => generation.current === g;

  async function refresh() {
    if (running.current || suspended) return;
    const g = ++generation.current; running.current = true; setBusy(true); setError(''); setSelected(undefined); setVerified(undefined);
    try { const value = await loadUsage(api, () => active(g)); if (active(g)) setSnapshot(value); }
    catch (e) { if (active(g)) { setError(message(e)); setSnapshot(undefined); } }
    finally { if (active(g)) { running.current = false; setBusy(false); setProgress(''); } }
  }
  useEffect(() => {
    generation.current++; running.current = false; setSnapshot(undefined); setStaged([]); setSelected(undefined); setAccount(false); setProgress(''); report.clear(); setNotice(''); setVerified(undefined); setError('');
    if (!suspended) void refresh();
    return () => { generation.current++; running.current = false; };
  }, [authEpoch, suspended]);
  useEffect(() => { setEventPage(0); setSelected(undefined); setVerified(undefined); }, [report.start, report.end, report.model, report.session, report.tool, snapshot]);

  useEffect(() => {
    if (suspended || account || selected || view !== 'overview' || !snapshot) return;
    const timer = window.setInterval(async () => {
      if (document.hidden || running.current) return;
      const g = generation.current;
      try {
        const page = await api.list({ offset: 0, limit: 1 });
        if (active(g) && page.total !== snapshot.artifacts) await refresh();
      } catch { /* Explicit refresh displays errors and allows retry. */ }
    }, 30000);
    return () => window.clearInterval(timer);
  }, [authEpoch, suspended, account, selected, view, snapshot]);

  async function chooseFile(file?: File) {
    if (!file) return;
    const g = generation.current; setError(''); setNotice(''); setStaged([]);
    try {
      if (file.size > 1048576) throw new Error('Choose a file smaller than 1 MiB.');
      const events = parseImport(await file.text()); if (active(g)) setStaged(events);
    } catch (e) { if (active(g)) setError(message(e)); }
    if (fileInput.current) fileInput.current.value = '';
  }
  async function saveImport() {
    if (running.current || !staged.length || suspended) return;
    const g = ++generation.current; running.current = true; setBusy(true); setError(''); setNotice('');
    let saved = 0; let skipped = 0;
    try {
      const latest = await loadUsage(api, () => active(g));
      const existing = new Map(latest.records.map(r => [r.event.event_id, fingerprint(r.event)]));
      // Reject the complete batch before writing if it contains a known conflict.
      for (const event of staged) {
        if (latest.conflicts.includes(event.event_id) || (existing.has(event.event_id) && existing.get(event.event_id) !== fingerprint(event))) throw new Error('An event_id already exists with different data. Correct the file before importing.');
      }
      const fresh = staged.filter(e => !existing.has(e.event_id));
      if (latest.artifacts + fresh.length > 2000) throw new Error('This import would exceed the pilot limit of 2,000 stored records.');
      for (const event of staged) {
        if (!active(g)) return;
        if (existing.has(event.event_id)) { skipped++; continue; }
        setProgress(`Saving event ${saved + 1} of ${fresh.length}…`);
        try { await api.store(storeInput(event), accountSession.usageAnalytics ? usageSummary(event) : undefined); }
        catch (e) {
          if (!(e instanceof ApiError && e.status === 429 && e.definitelyNotSaved)) throw e;
          setProgress(`${saved} saved. The Vault allows 60 writes per minute. Resuming in one minute…`);
          await new Promise(resolve => setTimeout(resolve, 61000));
          if (!active(g)) return;
          await api.store(storeInput(event), accountSession.usageAnalytics ? usageSummary(event) : undefined);
        }
        saved++;
      }
      setProgress('Refreshing totals…');
      const value = await loadUsage(api, () => active(g));
      if (active(g)) { setSnapshot(value); setStaged([]); setNotice(`${saved} events saved. ${skipped} already stored events skipped.`); setView('overview'); }
    } catch (e) { if (active(g)) { setSnapshot(undefined); setError(`${message(e)} ${saved ? `${saved} saves were confirmed. ` : ''}Refresh before retrying; an unconfirmed save may already be stored.`); } }
    finally { if (active(g)) { running.current = false; setBusy(false); setProgress(''); } }
  }
  async function verifyRecord(record: UsageRecord) {
    const g = generation.current; const update = (message: string) => setVerified({ id: record.artifact.id, message }); update('Checking…'); setError('');
    try { const result = await api.verify(record.artifact.id); if (active(g)) update(result.valid ? 'Content authentication and stored evidence verified. This does not verify a provider bill.' : 'Integrity verification failed.'); }
    catch (e) { if (active(g)) update(message(e)); }
  }
  async function exportRecordSession(record: UsageRecord) {
    const g = generation.current;
    try {
      const bundle = await api.exportSession(record.artifact.metadata.sessionId); if (!active(g)) return;
      const url = URL.createObjectURL(new Blob([JSON.stringify(bundle)], { type: 'application/json' }));
      const link = document.createElement('a'); link.href = url; link.download = 'surstor-encrypted-session.json'; link.click(); setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (e) { if (active(g)) setError(message(e)); }
  }

  return <div className="usage-shell">
    <a className="skip-link" href="#usage-main">Skip to usage</a>
    <header className="usage-header"><a href="/" className="usage-brand"><img src={logo} alt="" width="30" height="30"/>SurStor <span>Private dashboard</span></a><div className="usage-actions"><button className="button secondary" onClick={lockAuthSession}><LockKeyhole size={16}/>Lock</button><button className="button secondary" onClick={() => setAccount(true)}><UserRound size={16}/><span style={{maxWidth: 'min(35vw, 16rem)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap'}}>{accountSession.user!.username}</span></button></div></header>
    <nav className="usage-nav" aria-label="Workspace"><button aria-current={view === 'overview' ? 'page' : undefined} onClick={() => setView('overview')}><BarChart3 size={17}/>Usage</button><button aria-current={view === 'connect' ? 'page' : undefined} onClick={() => setView('connect')}><FileUp size={17}/>Connect & import</button>
      {accountSession.usageAdmin && <button aria-current={view === 'admin' ? 'page' : undefined} onClick={() => setView('admin')}><ShieldCheck size={17}/>Admin</button>}
      <span><ShieldCheck size={15}/>Encrypted storage</span></nav>
    <main id="usage-main" className="usage-main">
      {view === 'admin' ? (accountSession.usageAdmin && !suspended && <AdminUsage key={authEpoch} catalog={catalog}/>) : <>
      <div className="usage-title"><div><h1>{view === 'overview' ? 'Model usage' : 'Connect & import'}</h1><p>{view === 'overview' ? 'Compare model activity and costs in your unlocked workspace.' : 'Choose how to send usage to your private workspace.'}</p></div><button className="button secondary" disabled={busy} onClick={() => void refresh()}><RefreshCw size={16} className={busy ? 'spin' : ''}/>{busy ? 'Working…' : 'Refresh'}</button></div>
      {error && <p className="usage-error" role="alert">{error}</p>}{notice && <p className="usage-notice" role="status">{notice}</p>}
      {busy && <p role="status">{progress || 'Loading and authenticating encrypted records…'}</p>}
      {!!snapshot && (snapshot.conflicts.length > 0 || snapshot.invalid > 0) && <p className="usage-error" role="alert">{snapshot.conflicts.length} conflicting event IDs and {snapshot.invalid} invalid usage records are excluded from totals. Review your reporting source before relying on these figures.</p>}
      {view === 'connect' ? <section className="usage-connect">
        {accountSession.usageAnalytics && <p className="usage-notice"><strong>Usage reporting is enabled.</strong> The administrator can see your account, UTC activity dates, models, providers, tools, token counts and costs for new reports. Your Vault contents stay encrypted. Leave prompts, responses and secrets out of usage fields.</p>}
        {!suspended && <AgentKeys key={authEpoch}/>}
        <section><h2>Import a usage file</h2><p>Choose JSON or JSON Lines using the <a href="/vault/event-contract.md">usage event contract</a>. Include only usage metadata. Leave out prompts, responses and credentials.</p><label className="usage-file">Usage file<input ref={fileInput} type="file" accept=".json,.jsonl,.ndjson,application/json" disabled={busy} onChange={event => void chooseFile(event.target.files?.[0])}/></label><p className="usage-muted">Up to 1 MiB and 1,000 events per import. Checking a file does not upload it.</p>{staged.length > 0 && <div className="usage-import-review"><strong>{staged.length} valid, unique events ready</strong><p>Saving encrypts these records and adds them permanently to your workspace. Existing identical events are skipped.</p><button className="button primary" disabled={busy} onClick={() => void saveImport()}>Encrypt and save {staged.length} events</button><button className="button secondary" disabled={busy} onClick={() => setStaged([])}>Cancel import</button></div>}</section>
        <section><details><summary>Optional terminal setup for file imports</summary><p>The encrypted reporter uses the same Vault account. Enter your password locally. The reporter sends a login proof and encrypted records.</p><pre><code>{'python3 -m pip install "https://github.com/Sebpereira33/SurStor_Website/archive/refs/heads/main.zip#subdirectory=usage-bridge"\nsurstor-vault-report --url ' + window.location.origin + ' --username YOUR_USERNAME --check\nsurstor-vault-report --url ' + window.location.origin + ' --username YOUR_USERNAME --file usage.json'}</code></pre><p>Use Python 3.11 or newer. Replace YOUR_USERNAME with your email or username and update the file path. The reporter prompts for your password, verifies existing events, and skips identical retries. <a href="/vault/encrypted-usage.md">Read the setup and privacy notes</a>.</p><p>MCP alone does not measure usage. Export real counts from your tool. Input tokens must include cache reads and writes. Run the reporter for each file you want to import.</p></details></section>
        <section><h2>What stays private</h2><p>Simple mode lets the server process usage metadata before encryption. Local connectors and file imports encrypt the full record on your device.{accountSession.usageAnalytics && ' They also send a separate usage summary for administration. Session and project IDs stay out of that summary.'} Charts are calculated in this tab after unlock. Signing out clears this view and its keys.</p><p>Email addresses, usernames, record sizes, record counts, and request timing remain visible to the service. Keep your recovery code and encrypted key backup. An administrator cannot recover your client key.</p><a href="/vault/event-schema.json">Download event JSON Schema</a></section>
      </section> : <>
        <Filters report={report} capacity={snapshot?.artifacts}/>
        {snapshot && records.length === 0 ? <section className="usage-empty"><BarChart3 size={34}/><h2>{snapshot.records.length ? 'No events match these filters.' : 'Your private usage starts here.'}</h2><p>{snapshot.records.length ? 'Choose another period or tool to see your activity.' : 'Connect an agent or import a usage file. Your first event will appear here after it is saved.'}</p><button className="button primary" onClick={() => setView('connect')}>Connect & import</button></section> : snapshot && <>
          <PricingInfo catalog={catalog} rows={records}/>
          <Analytics report={report}/>
          <section className="usage-events" aria-label="Recent events"><div className="usage-section-head"><h2>Recent events</h2>{snapshot.duplicates > 0 && <span>{snapshot.duplicates} duplicate {snapshot.duplicates === 1 ? 'record' : 'records'} excluded</span>}</div><div className="usage-table-wrap"><table><thead><tr><th scope="col">Model / tool</th><th scope="col">Recorded usage</th><th scope="col">Input</th><th scope="col">Output</th><th scope="col">Cost</th><th scope="col">Details</th></tr></thead><tbody>{records.slice(eventPage * 20, eventPage * 20 + 20).map(r => <tr key={r.event.event_id}><td><strong>{r.event.model}</strong><small>{r.event.integration}</small></td><td>{r.event.usage_status}<small>{date(r.event.occurred_at)}</small></td><td data-label="Input">{r.event.input_tokens === null ? 'Unknown' : number(r.event.input_tokens)}</td><td data-label="Output">{r.event.output_tokens === null ? 'Unknown' : number(r.event.output_tokens)}</td><td data-label="Cost">{r.event.cost ? `${r.event.cost.amount} ${r.event.cost.currency}` : 'Not priced'}<small>{r.event.cost?.kind === 'estimated' ? 'Estimated' : r.event.cost ? 'Provider-reported' : ''}</small></td><td><button className="text-button" onClick={event => { opener.current = event.currentTarget; setSelected(snapshot.records.find(original => original.artifact.id === r.artifact.id)); setVerified(undefined); }}>View event</button></td></tr>)}</tbody></table></div><div className="usage-pagination"><button className="button secondary" disabled={!eventPage} onClick={() => setEventPage(p => p - 1)}>Previous</button><span>Page {eventPage + 1} of {Math.max(1, Math.ceil(records.length / 20))}</span><button className="button secondary" disabled={(eventPage + 1) * 20 >= records.length} onClick={() => setEventPage(p => p + 1)}>Next</button></div></section>
        </>}
        {selected && <section className="usage-detail" aria-label="Selected event"><div className="usage-section-head"><h2 tabIndex={-1} ref={detailsHeading}>Event details</h2><button className="text-button" onClick={() => { setSelected(undefined); opener.current?.focus(); }}>Close</button></div>{calculated && <p>Dashboard estimate · {calculated.amount} USD · {calculated.pricing_version}. The original record below has no supplied cost.</p>}<pre>{JSON.stringify(selected.event, null, 2)}</pre><div className="usage-actions"><button className="button secondary" onClick={() => void verifyRecord(selected)}><ShieldCheck size={16}/>Verify stored evidence</button><button className="button secondary" onClick={() => void exportRecordSession(selected)}><ArrowDownToLine size={16}/>Export encrypted session</button></div><p role="status">{verified?.id === selected.artifact.id ? verified.message : ''}</p><p className="usage-muted">Exports include other records in the same storage session and remain encrypted. Keep your encrypted key backup separately.</p></section>}
      </>}
      </>}
      <footer className="usage-footer"><span>Private dashboard</span><button className="text-button" onClick={() => onSignedOut('Signed out on this device.', auth.logout())}>Sign out</button></footer>
    </main>{account && <AccountDialog session={accountSession} onClose={() => setAccount(false)} onSignedOut={onSignedOut}/>}
  </div>;
}
