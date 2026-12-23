import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { OAuthConsent } from './OAuthConsent';
import { ArrowRight, Check, Copy, KeyRound, Layers3, LoaderCircle, LockKeyhole, LogOut, ShieldCheck, Trash2, UserRound, X } from 'lucide-react';
import App from './App';
import { api } from './api';
import { auth, AuthError, lockAuthSession, onSessionExpired, setAuthSession, type AuthSession, type TokenInfo, type User } from './auth';
import { passwordCredentials, prepareRegistration, preparePasswordChange, prepareRecovery, recoveryCredentials, unlockVault, type VaultKeys } from './vault-crypto';
import './accounts.css';

const message = (error: unknown) => error instanceof Error ? error.message : 'The request could not be completed.';
const date = (value: number) => new Intl.DateTimeFormat(undefined, { dateStyle: 'medium' }).format(value);
function ErrorText({ children }: { children: ReactNode }) { return <p className="account-error" role="alert">{children}</p>; }
function Submit({ busy, children }: { busy: boolean; children: ReactNode }) { return <button className="button primary" type="submit" disabled={busy}>{busy ? <LoaderCircle className="spin" size={17} /> : <ArrowRight size={17} />}{children}</button>; }
function PasswordField({ id, label, value, onChange, current = false, disabled = false }: { id: string; label: string; value: string; onChange: (value: string) => void; current?: boolean; disabled?: boolean }) {
  return <div className="field"><label htmlFor={id}>{label}</label><input id={id} type="password" autoComplete={current ? 'current-password' : 'new-password'} required minLength={current ? 1 : 12} maxLength={128} value={value} onChange={event => onChange(event.target.value)} disabled={disabled} />{!current && <span className="field-hint">Use at least 12 characters. A unique passphrase works well.</span>}</div>;
}

function SignIn({ logo, dashboard, emailMode, onAuthenticated, lockedUser, onDiscard, initialNotice = '', hasDraft = false }: { logo?: string; dashboard: boolean; emailMode: boolean; onAuthenticated: (session: AuthSession, keys: VaultKeys) => void; lockedUser?: User; onDiscard: () => void; initialNotice?: string; hasDraft?: boolean }) {
  const [mode, setMode] = useState<'login' | 'register' | 'recover'>(dashboard && !lockedUser && window.location.hash === '#register' ? 'register' : 'login');
  const [username, setUsername] = useState(lockedUser?.username || '');
  const [password, setPassword] = useState(''); const [confirmation, setConfirmation] = useState('');
  const [recoveryCode, setRecoveryCode] = useState('');
  const [prepared, setPrepared] = useState<Awaited<ReturnType<typeof prepareRegistration>>>();
  const [confirmed, setConfirmed] = useState(false);
  const [busy, setBusy] = useState(false); const [error, setError] = useState(''); const [notice, setNotice] = useState(initialNotice);
  useEffect(() => { setNotice(initialNotice); }, [initialNotice]);
  function switchMode(next: typeof mode) { if (busy) return; if (window.location.hash === '#register') history.replaceState(null, '', window.location.pathname); setMode(next); setError(''); setNotice(''); setPassword(''); setConfirmation(''); setRecoveryCode(''); setPrepared(undefined); setConfirmed(false); }
  async function submit(event: FormEvent) {
    event.preventDefault(); if (busy) return;
    if (mode !== 'login' && !prepared && password !== confirmation) { setError('The passwords do not match.'); return; }
    setBusy(true); setError(''); setNotice('');
    try {
      if (mode === 'register' && !prepared) {
        if (emailMode && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(username.trim())) {
          setError('Enter a valid email address.'); return;
        }
        const result = await prepareRegistration(password);
        setPrepared(result); setPassword(''); setConfirmation(''); return;
      }
      if (mode === 'register') {
        if (!prepared || !confirmed) return;
        const result = await auth.register(username.trim(), { authProof: prepared.authProof, recoveryAuthProof: prepared.recoveryAuthProof, keyEnvelope: prepared.keyEnvelope });
        if (!result.user || result.keyEnvelope?.vaultId !== prepared.keys.vaultId) throw new Error('The account response did not match your new vault.');
        onAuthenticated(result, prepared.keys); setPrepared(undefined); return;
      }
      const challenge = await auth.challenge(username.trim());
      if (mode === 'recover') {
        const recovery = await recoveryCredentials(recoveryCode.trim(), challenge.vaultId);
        const envelope = await auth.recoveryEnvelope(username.trim(), recovery.recoveryAuthProof);
        if (envelope.vaultId !== challenge.vaultId) throw new Error('The recovery response did not match this vault.');
        const replacement = await prepareRecovery(password, envelope, recovery.wrappingKey);
        await auth.recover(username.trim(), recovery.recoveryAuthProof, { authProof: replacement.authProof, keyEnvelope: replacement.keyEnvelope });
        setRecoveryCode(''); setPassword(''); setConfirmation(''); setMode('login');
        setNotice('Vault recovered. Sign in with your new password. Previous sessions and API tokens have ended.'); return;
      }
      const credentials = await passwordCredentials(password, challenge);
      const result = await auth.login(username.trim(), credentials.authProof);
      if (!result.user || !result.keyEnvelope || result.keyEnvelope.vaultId !== challenge.vaultId) throw new Error('The account response did not match this vault.');
      const keys = await unlockVault(result.keyEnvelope, credentials.wrappingKey);
      if (lockedUser && result.user.id !== lockedUser.id) { setAuthSession(result, keys); await auth.logout().catch(() => undefined); setAuthSession(); throw new Error('Sign in to the same account to recover your draft.'); }
      setPassword(''); onAuthenticated(result, keys);
    } catch (error) {
      if (prepared && emailMode && error instanceof AuthError && error.status === 422) {
        setPrepared(undefined); setConfirmed(false);
      }
      setError(message(error));
    } finally { setBusy(false); }
  }
  function downloadRecovery() {
    if (!prepared) return;
    const text = `SurStor vault recovery code\n\n${emailMode ? 'Email' : 'Username'}: ${username.trim()}\nRecovery code: ${prepared.recoveryCode}\n\nKeep this offline and private. Anyone with this code can recover your vault. SurStor cannot recover your data without your password or this code.\n`;
    const url = URL.createObjectURL(new Blob([text], { type: 'text/plain' })); const link = document.createElement('a'); link.href = url; link.download = 'surstor-recovery-code.txt'; link.click(); setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
  const title = prepared ? 'Keep your recovery code.' : lockedUser ? 'Unlock your vault.' : mode === 'register' ? (emailMode ? 'Create your account.' : 'A space only you can open.') : mode === 'recover' ? 'Recover your vault.' : dashboard ? 'Open your dashboard.' : 'Your work. Your keys.';
  return <main className="account-entry">
    <section className="account-introduction"><a href={dashboard ? "/" : "./"} className="brand"><span className="brand-mark">{logo ? <img src={logo} alt="" width="32" height="32" /> : <Layers3 size={27} />}</span><span>SurStor<span className="brand-eu">{dashboard ? 'DASHBOARD' : 'VAULT'}</span></span></a><div className="account-intro-copy">{dashboard ? <><h1>Compare models.<br />Keep usage private.</h1><p>See token counts and costs by model and tool. Your browser decrypts your records and calculates the totals here.</p></> : <><span className="eyebrow">A PRIVATE PLACE FOR YOUR WORK</span><h1>Keep the work.<br />Hold the keys.</h1><p>Notes, drafts, and AI conversations. Encrypted in your browser before they leave it, with a verifiable record of what was stored.</p></>}<div className="account-benefits"><span><LockKeyhole size={19} /> {dashboard ? 'Encrypted storage' : 'Encrypted before upload'}</span><span><ShieldCheck size={19} />Verifiable history</span><span><UserRound size={19} />Your own workspace</span></div></div><p className="account-intro-footnote">Your password and recovery code never leave this browser. Keep your browser and the client you use trusted.</p></section>
    <section className="account-form-side"><div className="account-form-card"><span className="account-form-icon"><LockKeyhole size={24} strokeWidth={1.5} /></span>{!dashboard && <span className="eyebrow">SURSTOR VAULT</span>}<h2>{title}</h2><p>{prepared ? 'Save this code somewhere private before creating your account. It is the only way to recover your data if you forget your password.' : lockedUser ? `Enter your password to decrypt your vault in this browser.${hasDraft ? ' Your unsaved draft is kept in this tab.' : ''}` : mode === 'register' ? (emailMode ? 'Use your email and password to sign in. No confirmation email is required.' : 'Create an account and generate your encryption keys in this browser.') : mode === 'recover' ? 'Use the recovery code you saved when you created your account. Administrators cannot reset your encryption keys.' : emailMode ? 'Sign in with your email and password. You can still use your existing username.' : dashboard ? 'Use your private dashboard username and password.' : 'Sign in to decrypt and open your private artifact library.'}</p>
      {notice && <p className="account-success" role="status">{notice}</p>}
      <form onSubmit={submit} className="account-form">
        {!prepared && <div className="field">
          <label htmlFor="account-username">{mode === 'register' ? (emailMode ? 'Email address' : 'Username') : 'Email or username'}</label>
          <input id="account-username" type={emailMode && mode === 'register' ? 'email' : 'text'}
            autoComplete="username" autoCapitalize="none" spellCheck={false} required minLength={3}
            maxLength={mode === 'register' && !emailMode ? 48 : 254}
            pattern={mode === 'register' && !emailMode ? '[a-z0-9._\\-]+' : undefined}
            value={username} readOnly={!!lockedUser} disabled={busy} onChange={event => setUsername(event.target.value)} autoFocus={!lockedUser} />
        </div>}
        {mode === 'recover' && <div className="field"><label htmlFor="account-recovery">Recovery code</label><input id="account-recovery" type="password" autoComplete="off" required value={recoveryCode} onChange={event => setRecoveryCode(event.target.value)} disabled={busy} /></div>}
        {!prepared && <PasswordField id="account-password" label={mode === 'login' ? 'Password' : 'New password'} value={password} onChange={setPassword} current={mode === 'login'} disabled={busy} />}
        {mode !== 'login' && !prepared && <PasswordField id="account-confirm" label="Confirm password" value={confirmation} onChange={setConfirmation} disabled={busy} />}
        {prepared && <><div className="recovery-code"><span>RECOVERY CODE · {username}</span><code data-testid="recovery-code">{prepared.recoveryCode}</code><button className="button secondary" type="button" onClick={downloadRecovery}>Download recovery code</button></div><label className="recovery-confirm"><input type="checkbox" checked={confirmed} onChange={event => setConfirmed(event.target.checked)} disabled={busy} /><span>I saved my recovery code somewhere safe. I understand that losing both my password and this code means losing access to my data.</span></label></>}
        {error && <ErrorText>{error}</ErrorText>}
        <button className="button primary" type="submit" disabled={busy || (!!prepared && !confirmed)}>{busy ? <LoaderCircle className="spin" size={17} /> : <ArrowRight size={17} />}{prepared ? 'Create my account' : mode === 'login' ? (dashboard && emailMode && !lockedUser ? 'Sign in' : 'Unlock vault') : mode === 'register' ? (emailMode ? 'Continue' : 'Prepare my vault') : 'Recover vault'}</button>
      </form>
      {!lockedUser && <div className="account-entry-links">{mode === 'login' ? <><span>New here? <button className="text-button" onClick={() => switchMode('register')}>Create account</button></span><button className="text-button" onClick={() => switchMode('recover')}>Recover with a code</button></> : <button className="text-button" onClick={() => switchMode('login')}>Back to sign in</button>}</div>}
      {lockedUser && <button className="text-button account-discard" disabled={busy} onClick={onDiscard}>{hasDraft ? 'Discard this tab’s draft and switch accounts' : 'Use another account'}</button>}
      {dashboard && !lockedUser && <p className="field-hint">When usage reporting is enabled, administrators can see your account, activity dates, models, providers, tools, token counts and costs. Vault contents stay encrypted.</p>}
      <div className="account-trust-note"><ShieldCheck size={18} /><p>Encryption keys stay in this tab’s memory. The server stores encrypted records and wrapped keys, never your password, recovery code, or readable artifact content.</p></div>
    </div></section>
  </main>;
}

function OneTimeValue({ value, label, lifetime }: { value: string; label: string; lifetime?: number }) {
  const [copied, setCopied] = useState(false); const [error, setError] = useState('');
  async function copy() { try { await navigator.clipboard.writeText(value); setCopied(true); setError(''); } catch { setError('Select and copy the value manually.'); } }
  return <div className="one-time-value"><strong>{label}</strong><p>Copy it now and share it only with the intended person{lifetime ? `. Valid for ${Math.round(lifetime / 3600)} hours` : ''}. It disappears when you close this dialog.</p><div><code>{value}</code><button className="icon-button" aria-label={`Copy ${label.toLowerCase()}`} onClick={copy}>{copied ? <Check size={16} /> : <Copy size={16} />}</button></div>{error && <ErrorText>{error}</ErrorText>}</div>;
}

function EmailSettings({ session, busy, run }: {
  session: AuthSession; busy: boolean; run: (operation: () => Promise<void>) => Promise<void>;
}) {
  const [linkedEmail, setLinkedEmail] = useState<string | null | undefined>(session.email || undefined);
  const [loadError, setLoadError] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  useEffect(() => {
    if (session.email) return;
    let active = true;
    auth.session().then(next => {
      if (next.user?.id !== session.user?.id) throw new Error('Sign in again to continue.');
      if (active) setLinkedEmail(next.email ?? null);
    }).catch(error => { if (active) setLoadError(message(error)); });
    return () => { active = false; };
  }, [session]);

  const address = email.trim();
  function submit(event: FormEvent) {
    event.preventDefault();
    void run(async () => {
      if (!session.keyEnvelope) throw new Error('Unlock your account first.');
      try {
        const { version, vaultId, kdf } = session.keyEnvelope;
        const { authProof } = await passwordCredentials(password, { version, vaultId, kdf });
        const result = await auth.linkEmail(address, authProof);
        setLinkedEmail(result.email);
      } finally { setPassword(''); }
    });
  }
  if (loadError) return <ErrorText>{loadError}</ErrorText>;
  if (linkedEmail === undefined) return <p role="status">Checking your email settings…</p>;
  if (linkedEmail) return <div role="status">
    <h3 className="account-section-title">Sign-in email</h3>
    <p className="account-description">Sign in with {linkedEmail} and your password.
      {session.user?.username !== linkedEmail && ' Your original username still works.'}</p>
  </div>;
  return <form className="account-form" onSubmit={submit}>
    <h3 className="account-section-title">Add an email for sign-in</h3>
    <p className="account-description">Your username will still work. Check the address carefully before saving. No email will be sent. Keep your recovery code for password resets.</p>
    <div className="field">
      <label htmlFor="link-address">Email address</label>
      <input type="email" id="link-address" autoComplete="email" required maxLength={254} disabled={busy}
        value={email} onChange={event => setEmail(event.target.value)} />
    </div>
    <PasswordField id="link-password" label="Current password" current value={password} onChange={setPassword} disabled={busy} />
    <Submit busy={busy}>Add email</Submit>
  </form>;
}

export function AccountDialog({ session, onClose, onSignedOut }: { session: AuthSession; onClose: () => void; onSignedOut: (notice?: string, revocation?: Promise<unknown>) => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  const [tab, setTab] = useState<'security' | 'email' | 'tokens'>('security');
  const [busy, setBusy] = useState(false); const [error, setError] = useState(''); const [notice, setNotice] = useState('');
  const [currentPassword, setCurrentPassword] = useState(''); const [password, setPassword] = useState(''); const [confirmation, setConfirmation] = useState('');
  const [tokens, setTokens] = useState<TokenInfo[]>([]); const [name, setName] = useState('');
  const [oneTime, setOneTime] = useState<{ value: string; label: string; lifetime?: number }>();
  useEffect(() => { ref.current?.showModal(); return () => ref.current?.close(); }, []);
  useEffect(() => { let active = true; setError(''); setNotice(''); setOneTime(undefined);
    if (tab === 'tokens') auth.tokens().then(result => { if (active) setTokens(result.tokens.filter(item => item.scope !== 'usage:write')); }).catch(error => { if (active) setError(message(error)); });
    return () => { active = false; };
  }, [tab]);
  async function run(operation: () => Promise<void>) { if (busy) return; setBusy(true); setError(''); setNotice(''); try { await operation(); } catch (error) { setError(message(error)); } finally { setBusy(false); } }
  function downloadKeyBackup() {
    if (!session.user || !session.keyEnvelope) return;
    const payload = { format: 'surstor-vault-key-backup/1', username: session.user.username, keyEnvelope: session.keyEnvelope };
    const url = URL.createObjectURL(new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' }));
    const link = document.createElement('a'); link.href = url; link.download = 'surstor-encrypted-key-backup.json'; link.click(); setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
  function changePassword(event: FormEvent) { event.preventDefault(); if (password !== confirmation) { setError('The passwords do not match.'); return; } void run(async () => { if (!session.keyEnvelope) throw new Error('Unlock your vault first.'); const credentials = await preparePasswordChange(currentPassword, password, session.keyEnvelope); await auth.changePassword(credentials); onSignedOut('Password changed. All sessions and API tokens have ended. Unlock your vault with your new password.'); }); }
  return <dialog ref={ref} className="modal account-modal" aria-label="Your account" onCancel={event => { event.preventDefault(); if (!busy) onClose(); }}>
    <div className="modal-header"><div><span className="eyebrow">YOUR PRIVATE WORKSPACE</span><h2>Your account</h2><p className="account-name">{session.user!.username}<span>Encrypted vault</span></p></div><button className="icon-button" aria-label="Close account" onClick={onClose} disabled={busy}><X size={20} /></button></div>
    <div className="account-tabs" role="tablist" aria-label="Account settings">{(['security', 'email', 'tokens'] as const).filter(value => value !== 'email' || session.registrationMode === 'email').map(value => <button key={value} role="tab" aria-selected={tab === value} onClick={() => setTab(value)} disabled={busy}>{value === 'security' ? 'Security' : value === 'email' ? 'Email' : 'API access'}</button>)}</div>
    <div className="modal-body" role="tabpanel">
      {error && <ErrorText>{error}</ErrorText>}{notice && <p className="account-success" role="status">{notice}</p>}
      {tab === 'email' && <EmailSettings session={session} busy={busy} run={run} />}
      {tab === 'security' && <><div className="account-encryption"><ShieldCheck size={23} /><div><h3>Encrypted storage</h3><p>Account ID <code style={{overflowWrap: 'anywhere'}}>{session.user!.id}</code></p>{session.usageAnalytics && <p>Administrators can see the date, model, provider, tool, token counts and cost of new usage reports.</p>}<p>File imports and local connectors encrypt on your device. With Simple mode, the server processes usage metadata over HTTPS and encrypts it before storage. The server cannot decrypt stored artifacts from its database and deployment secrets alone.</p><p>Email addresses, usernames, opaque identifiers, record sizes, counts, and request timing remain visible. A compromised browser or altered client code can expose content while you use it.</p><p>Keep your recovery code safe. Administrators cannot recover your encryption key. Decrypted downloads need separate protection.</p></div></div><div className="account-key-backup"><h3 className="account-section-title">Keep a key backup</h3><p className="account-description">Keep this encrypted key envelope with your encrypted exports. Opening them elsewhere also requires your password or separately saved recovery code. This download contains neither.</p><button className="button secondary" onClick={downloadKeyBackup}><KeyRound size={16} />Download encrypted key backup</button></div><h3 className="account-section-title">Change password</h3><form className="account-form" onSubmit={changePassword}><PasswordField id="current-password" label="Current password" value={currentPassword} onChange={setCurrentPassword} current disabled={busy} /><PasswordField id="new-password" label="New password" value={password} onChange={setPassword} disabled={busy} /><PasswordField id="confirm-new-password" label="Confirm new password" value={confirmation} onChange={setConfirmation} disabled={busy} /><p className="field-hint">Your browser rewraps the same vault key. This ends all sessions and API tokens; your data and recovery code stay the same.</p><Submit busy={busy}>Change password</Submit></form></>}
      {tab === 'tokens' && <><h3 className="account-section-title">Connect a trusted client</h3><p className="account-description">For usage reporting, use Connect & import → Generate API key instead. These full Vault tokens allow access to ciphertext. A compatible client also needs your encryption keys to read or create artifacts; a token alone cannot decrypt them.</p><form className="token-create" onSubmit={event => { event.preventDefault(); void run(async () => { const result = await auth.createToken(name.trim()); setOneTime({ value: result.token, label: 'API token' }); setTokens(previous => [...previous, result.info]); setName(''); }); }}><div className="field"><label htmlFor="token-name">Token name</label><input id="token-name" maxLength={80} required value={name} onChange={event => setName(event.target.value)} placeholder="e.g. My encrypted client" disabled={busy} /></div><Submit busy={busy}>Create token</Submit></form>{oneTime && <OneTimeValue {...oneTime} />}<div className="account-item-list">{tokens.length === 0 && <p className="field-hint">No API tokens yet.</p>}{tokens.map(token => <div className="account-list-item" key={token.id}><KeyRound size={18} /><div><strong>{token.name}</strong><span>Created {date(token.createdAt)} · expires {date(token.expiresAt)}</span></div><button className="icon-button" aria-label={`Revoke token ${token.name}`} disabled={busy} onClick={() => void run(async () => { await auth.revokeToken(token.id); setTokens(previous => previous.filter(item => item.id !== token.id)); setOneTime(undefined); setNotice('Token revoked.'); })}><Trash2 size={17} /></button></div>)}</div></>}
    </div><div className="modal-footer"><button className="button secondary" disabled={busy} onClick={() => { const revocation = auth.logout(); onSignedOut('Signed out on this device.', revocation); }}><LogOut size={16} />Sign out</button><button className="button secondary" disabled={busy} onClick={onClose}>Done</button></div>
  </dialog>;
}

export type WorkspaceProps = {
  accountSession: AuthSession; authEpoch: number; suspended: boolean;
  onSignedOut: (notice?: string, revocation?: Promise<unknown>) => void;
};

export default function VaultApp({ logo, workspace: Workspace = App }: { logo?: string; workspace?: (props: WorkspaceProps) => ReactNode } = {}) {
  const [oauthRequest] = useState(() => /^#oauth=(oq_[A-Za-z0-9_-]{20,128})$/.exec(window.location.hash)?.[1]);
  const [session, setSession] = useState<AuthSession>();
  const [emailMode, setEmailMode] = useState(false);
  const [hasWorkspace, setHasWorkspace] = useState(false);
  const [expired, setExpired] = useState(false); const [loading, setLoading] = useState(true); const [error, setError] = useState('');
  const [epoch, setEpoch] = useState(0); const [attempt, setAttempt] = useState(0); const [notice, setNotice] = useState('');
  const channel = useRef<BroadcastChannel | null>(null);
  const accountRevision = useRef(0);
  const sessionRef = useRef(session); sessionRef.current = session;
  function accept(next: AuthSession, keys: VaultKeys) { if (window.location.hash === '#register') history.replaceState(null, '', window.location.pathname); accountRevision.current++; api.reset(); setAuthSession(next, keys); setHasWorkspace(true); setSession(next); setExpired(false); setNotice(''); setEpoch(value => value + 1); channel.current?.postMessage({ event: 'account-changed' }); }
  function signOut(text = '', revocation?: Promise<unknown>) {
    const generation = ++accountRevision.current;
    api.reset(); setAuthSession(); setSession(undefined); setHasWorkspace(false); setExpired(false); setNotice(text); setLoading(false); channel.current?.postMessage({ event: 'account-changed' });
    if (revocation) void revocation.then(() => { if (accountRevision.current === generation) setNotice('Signed out.'); }).catch(() => {
      if (accountRevision.current === generation) setNotice('Signed out on this device. The server session could not be ended; it will expire automatically. Reconnect and sign out again when possible.');
    });
  }
  useEffect(() => onSessionExpired(() => { api.reset(); setExpired(true); }), []);
  useEffect(() => {
    let active = true; setLoading(true); setError('');
    auth.session().then(next => { if (active) { setEmailMode(next.registrationMode === 'email'); setAuthSession(next); setSession(next); setExpired(!!next.user); } }).catch(error => { if (active) setError(message(error)); }).finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [attempt]);
  useEffect(() => {
    if (typeof BroadcastChannel === 'undefined') return;
    const changes = new BroadcastChannel('surstor-vault-account'); channel.current = changes;
    changes.onmessage = () => { if (sessionRef.current?.user) lockAuthSession(); };
    return () => { channel.current = null; changes.close(); };
  }, []);
  useEffect(() => {
    if (!session?.user || !session.sessionExpiresAt || expired) return;
    const remaining = session.sessionExpiresAt - Date.now();
    const timeout = setTimeout(lockAuthSession, Math.max(0, Math.min(remaining, 2_147_483_647)));
    return () => clearTimeout(timeout);
  }, [session, expired]);
  if (loading) return <div className="account-loading" role="status"><LoaderCircle size={25} className="spin" />Opening your workspace…</div>;
  if (error) return <div className="account-loading"><ErrorText>{error}</ErrorText><button className="button secondary" onClick={() => setAttempt(value => value + 1)}>Try again</button></div>;
  return <>
    {(!session?.user || expired) && <SignIn emailMode={emailMode} logo={logo} dashboard={Workspace !== App} key={`${session?.user?.id ?? 'signed-out'}`} lockedUser={expired ? session?.user ?? undefined : undefined} onAuthenticated={accept} onDiscard={() => { const revocation = auth.logout(); signOut('Signed out on this device.', revocation); }} initialNotice={notice} hasDraft={hasWorkspace && Workspace === App} />}
    {session?.user && hasWorkspace && <div hidden={expired}>{oauthRequest
      ? <OAuthConsent key={session.user.id} requestId={oauthRequest} session={session} />
      : <Workspace key={session.user.id} accountSession={session} authEpoch={epoch} suspended={expired} onSignedOut={signOut} />}</div>}
  </>;
}
