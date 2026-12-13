import { useEffect, useState, type FormEvent } from 'react';
import { Check, Copy, KeyRound } from 'lucide-react';
import { auth, getVaultKeys, type TokenInfo } from '../../../vault/frontend/src/auth';
import { uploadRecipient } from '../../../vault/frontend/src/vault-crypto';
import './agent-keys.css';

const hosts = {
  'claude-code': 'Claude Code', codex: 'Codex', cursor: 'Cursor',
  'claude-desktop': 'Claude Desktop', custom: 'Other tools',
};
type Host = keyof typeof hosts;
const install = 'pipx install "https://github.com/Sebpereira33/SurStor_Website/archive/refs/heads/main.zip#subdirectory=usage-bridge"';

function CopyButton({ text, label }: { text: string; label: string }) {
  const [state, setState] = useState('');
  return <button type="button" className="button secondary" onClick={async () => {
    try { await navigator.clipboard.writeText(text); setState('Copied'); }
    catch { setState('Select and copy manually'); }
    window.setTimeout(() => setState(''), 2500);
  }}>{state === 'Copied' ? <Check size={15}/> : <Copy size={15}/>}{state || label}</button>;
}

export function AgentKeys() {
  const [host, setHost] = useState<Host>('claude-code');
  const [name, setName] = useState('');
  const [keys, setKeys] = useState<TokenInfo[]>([]);
  const [issued, setIssued] = useState<{ id: string; value: string }>();
  const [confirm, setConfirm] = useState('');
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState('');
  const automatic = host === 'claude-code' || host === 'codex';
  const command = 'surstor-agent setup ' + host;
  const mcp = JSON.stringify({ mcpServers: { 'surstor-usage': { command: 'surstor-agent', args: ['mcp', host] } } }, null, 2);
  useEffect(() => {
    let live = true;
    auth.tokens().then(r => { if (live) setKeys(r.tokens.filter(k => k.scope === 'usage:write')); })
      .catch(() => { if (live) setError('Could not load agent keys. Reopen Connect & import to retry.'); })
      .finally(() => { if (live) setBusy(false); });
    return () => { live = false; };
  }, []);
  async function generate(e: FormEvent) {
    e.preventDefault();
    setBusy(true); setError('');
    try {
      const vault = getVaultKeys();
      const pub = await uploadRecipient(vault);
      if (vault !== getVaultKeys()) throw new Error('Workspace changed. Please try again.');
      const { token, info } = await auth.createUploadKey(name.trim() || hosts[host]);
      if (vault !== getVaultKeys() || info.scope !== 'usage:write') throw new Error('Could not confirm upload permissions.');
      setIssued({ id: info.id, value: [token, vault.vaultId, pub].join('.') });
      setKeys(old => [info, ...old]); setName('');
    } catch (err) { setError((err as Error).message); }
    finally { setBusy(false); }
  }
  async function revoke(id: string) {
    setBusy(true); setError('');
    try {
      await auth.revokeToken(id);
      setKeys(old => old.filter(k => k.id !== id)); setConfirm('');
      if (issued?.id === id) setIssued(undefined);
    } catch (err) { setError((err as Error).message); }
    finally { setBusy(false); }
  }
  return <section className="agent-keys">
    <h2>Connect an agent</h2>
    <p>Give each device its own upload-only API key. It can send encrypted usage for 30 days. It cannot read history or change your account.</p>
    <form onSubmit={generate}>
      <label>Tool<select value={host} onChange={e => setHost(e.target.value as Host)}>
        {Object.entries(hosts).map(([value,label]) => <option key={value} value={value}>{label}</option>)}
      </select></label>
      <label>Key name<input maxLength={80} value={name} placeholder={hosts[host] + ' · laptop'} onChange={e => setName(e.target.value)}/></label>
      <button className="button primary" disabled={busy || !!issued}><KeyRound size={16}/>Generate API key</button>
    </form>
    {error && <p role="alert" className="usage-error">{error}</p>}
    {issued && <div className="agent-secret">
      <strong>Copy this key before leaving this page</strong>
      <p>Paste it only at the terminal prompt below. Keep it out of chats and source files.</p>
      <div className="agent-line"><input aria-label="Upload-only API key" type="password" autoComplete="off" readOnly value={issued.value} onFocus={e => e.target.select()}/>
        <CopyButton label="Copy key" text={issued.value}/><button className="text-button" onClick={() => setIssued(undefined)}>Done</button></div>
    </div>}
    <div className="agent-setup">
      <h3>Set up {hosts[host]}</h3>
      <p>Install once with Python 3.11+ and <a href="https://pipx.pypa.io/stable/installation/" target="_blank" rel="noreferrer">pipx</a>. Run setup in your terminal and paste the key when prompted. The connector saves it in your system credential store.</p>
      <div className="agent-line"><pre>{install}</pre><CopyButton label="Copy install" text={install}/></div>
      <div className="agent-line"><pre>{command}</pre><CopyButton label="Copy setup" text={command}/></div>
      {automatic ? <>
        <p>Setup adds user-wide hooks for {hosts[host]}. Restart the tool and approve the hooks if prompted. After a turn ends, the connector reads local session logs and sends measured usage, including earlier requests in that session. Prompts and responses stay local.</p>
        <p>To use MCP separately, register <code>surstor-agent mcp {host}</code> as a local stdio server. Avoid reporting the same requests twice.</p>
      </> : host === 'custom' ? <p>Use <code>surstor-agent report custom --file usage.jsonl</code> or register <code>surstor-agent mcp custom</code> as a local stdio server.</p> : <>
        <p>Merge this entry into <code>{host === 'cursor' ? '~/.cursor/mcp.json' : 'claude_desktop_config.json'}</code> and restart. Use the full path to surstor-agent if your app cannot find it.</p>
        <div className="agent-line"><pre>{mcp}</pre><CopyButton label="Copy config" text={mcp}/></div>
      </>}
      {!automatic && <p>MCP does not measure usage. Your tool must call <code>surstor_report_usage</code> with real counts from the <a href="/vault/event-contract.md">event contract</a>.</p>}
      <p>Test without saving data with <code>surstor-agent check {host}</code>. <a href="/vault/encrypted-usage.md">Setup and troubleshooting</a></p>
    </div>
    {keys.length > 0 && <><h3>Active upload keys</h3>{keys.map(k => <div key={k.id} className="agent-row">
      <div><strong>{k.name}</strong><small>Expires {new Date(k.expiresAt).toLocaleDateString()} · {k.id.slice(0,8)}</small></div>
      {confirm === k.id ? <><button className="text-button" onClick={() => setConfirm('')}>Cancel</button>
        <button className="button secondary" disabled={busy} onClick={() => void revoke(k.id)}>Confirm revoke</button></>
        : <button className="text-button" disabled={busy} onClick={() => setConfirm(k.id)}>Revoke</button>}
    </div>)}</>}
  </section>;
}
