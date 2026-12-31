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

const launchClaude = 'claude --plugin-url https://www.surstor.net/downloads/surstor-claude-code.zip';
const remoteUrl = window.location.origin + '/vault/api/usage-mcp';
const instruction = 'Run surstor_check_connection. When measured usage is available, call surstor_report_usage once per completed request. Use the same event ID and time for retries. Never estimate counts or send prompts, responses, paths or secrets. If counts are unavailable, tell me.';

function ChatGPTSetup() {
  const check = 'Run surstor_check_connection using SurStor Usage (Production).';
  return <div className="agent-setup">
    <h3>1. Open the private plugin</h3>
    <p>In <a href="https://chatgpt.com/plugins" target="_blank" rel="noopener noreferrer">ChatGPT Plugins</a>, select <strong>SurStor Usage (Production)</strong> and choose <strong>Connect</strong>. If you see <strong>Try in chat</strong>, skip to step 3.</p>
    <p>This pilot requires access to the private plugin. If it’s missing, ask your workspace administrator about access. You don’t need a Simple key or a custom MCP server.</p>
    <h3>2. Allow usage reporting</h3>
    <p>Sign in with your existing SurStor account and unlock your Vault. If you only have a staging account, create a production account first. Check the account shown, then select <strong>Allow usage reporting</strong>.</p>
    <p className="agent-privacy">ChatGPT can upload usage but cannot read your history or Vault. SurStor processes usage metadata on the server and encrypts it before storage.</p>
    <h3>3. Check the connection</h3>
    <p>Choose <strong>Try in chat</strong> and send this instruction. The check saves no usage.</p>
    <div className="agent-line"><pre>{check}</pre><CopyButton label="Copy check" text={check}/></div>
    <p>Connecting does not automatically log chats or count tokens. If ChatGPT has measured counts for a completed request, ask it to call <code>surstor_report_usage</code> once. Otherwise, import a usage file with real counts below. Never estimate tokens or send prompts, responses or secrets.</p>
    <p>After a report, open <strong>Usage</strong> and select <strong>Refresh</strong>. To disconnect, find <strong>ChatGPT OAuth</strong> under Active upload keys and select <strong>Revoke</strong>.</p>
  </div>;
}

function ClaudeSetup() {
  return <div className="agent-setup">
    <h3>1. Enable the skill in Claude.ai</h3>
    <p>Download <a href="https://www.surstor.net/downloads/surstor-usage.zip">surstor-usage.zip</a>. In Claude, open <strong>Customize → Skills</strong>, choose <strong>Upload skill</strong> and enable it. Skills require code execution and file creation.</p>
    <h3>2. Connect your SurStor account</h3>
    <p>In <strong>Customize → Connectors</strong>, add a custom connector named <strong>SurStor Usage</strong>. Use this server URL and leave the optional OAuth fields blank.</p>
    <div className="agent-line"><pre>{remoteUrl}</pre><CopyButton label="Copy server URL" text={remoteUrl}/></div>
    <p>Connect, sign in to SurStor and select <strong>Allow usage reporting</strong>. Revoke <strong>Claude OAuth</strong> here to disconnect.</p>
    <h3>3. Test without uploading</h3>
    <p>Ask “Check my SurStor connection without saving usage.” For a report, provide measured counts for one completed request and ask to preview it before uploading. Claude.ai may lack those counts.</p>
    <p className="agent-privacy">SurStor encrypts reports on the server. The connector cannot read your Vault or track chats automatically. For local Claude Code sessions, choose Automatic.</p>
  </div>;
}

function KimiSetup() {
  const installKimi = '/plugins install https://www.surstor.net/downloads/surstor-kimi.zip';
  const login = '/mcp-config login plugin-surstor-kimi:surstor';
  return <div className="agent-setup">
    <h3>1. Install SurStor in Kimi Code</h3>
    <p>Run this command in Kimi Code, review the plugin and run <code>/reload</code>.</p>
    <div className="agent-line"><pre>{installKimi}</pre><CopyButton label="Copy install command" text={installKimi}/></div>
    <h3>2. Sign in through your browser</h3>
    <div className="agent-line"><pre>{login}</pre><CopyButton label="Copy login command" text={login}/></div>
    <p>Approve authentication in Kimi Code. On the same computer, sign in to SurStor, verify your account and choose <strong>Allow usage reporting</strong>. No API key is required.</p>
    <h3>3. Check the connection</h3>
    <p>Ask Kimi to check your SurStor connection without saving usage. Reports require your request and measured counts. SurStor encrypts usage on the server. The plugin cannot read your Vault.</p>
    <p>Reopen Connect &amp; import to see <strong>Kimi Code OAuth</strong> under active upload keys. Select <strong>Revoke</strong> to disconnect.</p>
  </div>;
}

function SimpleSetup() {
  return <div className="agent-setup">
    <h3>1. Add a remote MCP server</h3>
    <p>In your agent’s MCP settings, choose Streamable HTTP and enter this server URL.</p>
    <div className="agent-line"><pre>{remoteUrl}</pre><CopyButton label="Copy URL" text={remoteUrl}/></div>
    <p>Select Bearer authentication and paste your Simple key in the secret field. If your tool uses headers, set <code>Authorization</code> to <code>Bearer &lt;your key&gt;</code>. Save and reconnect.</p>
    <h3>2. Check the connection</h3>
    <p>Give your agent this instruction. The check itself saves no data.</p>
    <div className="agent-line"><pre>{instruction}</pre><CopyButton label="Copy instruction" text={instruction}/></div>
    <p>After a report, open Usage and select Refresh. If the tool cannot send measured counts or a Bearer key, choose the local connector or import a file.</p>
    <a href="/vault/encrypted-usage.md">Simple mode fields and troubleshooting</a>
  </div>;
}

export function AgentKeys() {
  const [mode, setMode] = useState<'simple' | 'chatgpt' | 'kimi' | 'claude' | 'automatic'>('simple');
  const simple = mode === 'simple';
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
    if (mode === 'chatgpt' || mode === 'kimi' || mode === 'claude') return;
    setBusy(true); setError('');
    try {
      const vault = getVaultKeys();
      const pub = await uploadRecipient(vault);
      if (vault !== getVaultKeys()) throw new Error('Workspace changed. Please try again.');
      const label = name.trim() || (simple ? 'Remote MCP' : hosts[host]);
      const { token, info } = simple
        ? await auth.createSimpleKey(label.slice(0, 71) + ' · Simple', pub)
        : await auth.createUploadKey(label);
      if (vault !== getVaultKeys() || info.scope !== 'usage:write') throw new Error('Could not confirm upload permissions.');
      setIssued({ id: info.id, value: simple ? token : [token, vault.vaultId, pub].join('.') });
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
    <p>Choose Claude.ai, Kimi Code or ChatGPT for browser sign-in, Simple for clients that accept Bearer keys, or Automatic for Claude Code and Codex.</p>
    <div role="group" aria-label="Connection mode" className="agent-modes">
      <button type="button" aria-pressed={simple} disabled={busy || !!issued} onClick={() => { setMode('simple'); setError(''); }}>Simple<span>Bearer key</span></button>
      <button type="button" aria-pressed={mode === 'chatgpt'} disabled={busy || !!issued} onClick={() => { setMode('chatgpt'); setError(''); }}>ChatGPT<span>OAuth · Private pilot</span></button>
      <button type="button" aria-pressed={mode === 'kimi'} disabled={busy || !!issued} onClick={() => { setMode('kimi'); setError(''); }}>Kimi Code<span>OAuth</span></button>
      <button type="button" aria-pressed={mode === 'claude'} disabled={busy || !!issued} onClick={() => { setMode('claude'); setError(''); }}>Claude.ai<span>OAuth</span></button>
      <button type="button" aria-pressed={mode === 'automatic'} disabled={busy || !!issued} onClick={() => { setMode('automatic'); setError(''); }}>Automatic<span>Local connector</span></button>
    </div>
    {mode === 'chatgpt' ? <ChatGPTSetup/> : mode === 'kimi' ? <KimiSetup/> : mode === 'claude' ? <ClaudeSetup/> : <>
    {simple ? <>
      <p>Use a remote MCP server and a Bearer key. Your agent must have access to real token counts and call the reporting tool. Connecting alone won’t measure usage.</p>
      <p className="agent-privacy">Simple mode sends usage metadata over HTTPS to Softa, where the server reads and encrypts it before storage. Choose Automatic for on-device encryption.</p>
    </> : <p>Collect usage automatically in Claude Code or Codex. Other tools can report through local MCP. The connector encrypts each record on your device.</p>}
    {!simple && host === 'claude-code' && <div className="agent-setup">
      <p>For guided setup, run this command in a terminal, then enter <code>/surstor:setup</code> in Claude Code. The plugin loads for one session. The local connector stays active until you remove its hooks.</p>
      <div className="agent-line"><pre>{launchClaude}</pre><CopyButton label="Copy launch command" text={launchClaude}/></div>
    </div>}
    <p>Use a separate key for each device and mode. Each key can upload for 30 days. It cannot read history or change your account.</p>
    <form onSubmit={generate}>
      {!simple && <label>Tool<select value={host} onChange={e => setHost(e.target.value as Host)}>
        {Object.entries(hosts).map(([value,label]) => <option key={value} value={value}>{label}</option>)}
      </select></label>}
      <label>Key name<input maxLength={simple ? 71 : 80} value={name} placeholder={simple ? 'Work laptop' : hosts[host] + ' · laptop'} onChange={e => setName(e.target.value)}/></label>
      <button className="button primary" disabled={busy || !!issued}><KeyRound size={16}/>Generate API key</button>
    </form>
    {issued && <div className="agent-secret">
      <strong>Copy this key before leaving this page</strong>
      <p>{simple ? 'Paste it only in your agent’s authentication settings.' : 'Paste it only at the terminal prompt below.'} Keep it out of chats, URLs and source files. Select Done to switch modes.</p>
      <div className="agent-line"><input aria-label="Upload-only API key" type="password" autoComplete="off" readOnly value={issued.value} onFocus={e => e.target.select()}/>
        <CopyButton label="Copy key" text={issued.value}/><button className="text-button" onClick={() => setIssued(undefined)}>Done</button></div>
    </div>}
    {simple ? <SimpleSetup/> : <div className="agent-setup">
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
    </div>}
    </>}
    {error && <p role="alert" className="usage-error">{error}</p>}
    {keys.length > 0 && <><h3>Active upload keys</h3>{keys.map(k => <div key={k.id} className="agent-row">
      <div><strong>{k.name}</strong><small>Expires {new Date(k.expiresAt).toLocaleDateString()} · {k.id.slice(0,8)}</small></div>
      {confirm === k.id ? <><button className="text-button" onClick={() => setConfirm('')}>Cancel</button>
        <button className="button secondary" disabled={busy} onClick={() => void revoke(k.id)}>Confirm revoke</button></>
        : <button className="text-button" disabled={busy} onClick={() => setConfirm(k.id)}>Revoke</button>}
    </div>)}</>}
  </section>;
}
