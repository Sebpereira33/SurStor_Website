import { useEffect, useState } from 'react';
import { auth, getVaultKeys, type AuthSession } from './auth';
import { uploadRecipient } from './vault-crypto';

/** Consent is shown only after the account and encryption keys have been unlocked. */
export function OAuthConsent({ requestId, session }: { requestId: string; session: AuthSession }) {
  const [request, setRequest] = useState<{ clientName: string; clientId: string; scope: string }>();
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    let active = true;
    auth.oauthRequest(requestId).then(value => {
      if (value.scope !== 'usage:write') throw new Error('Unsupported permissions.');
      if (active) setRequest(value);
    }).catch(e => { if (active) setError(e instanceof Error ? e.message : 'Could not load connection request.'); });
    return () => { active = false; };
  }, [requestId]);
  async function decide(approve: boolean) {
    if (busy || !request) return;
    setBusy(true); setError('');
    try {
      const keys = getVaultKeys();
      const publicKey = approve ? await uploadRecipient(keys) : '';
      if (keys !== getVaultKeys()) throw new Error('Your account changed. Sign in again.');
      const result = approve ? await auth.oauthApprove(requestId, publicKey) : await auth.oauthDeny(requestId);
      if (keys !== getVaultKeys()) throw new Error('Your account changed. Start the connection again.');
      // This URL is constructed by the server from its exact registered redirect allowlist.
      const target = new URL(result.redirectUri);
      if (target.protocol !== 'https:') throw new Error('Invalid connection redirect.');
      window.location.assign(target.href);
    } catch (e) { setError(e instanceof Error ? e.message : 'Connection could not be confirmed.'); setBusy(false); }
  }
  return <main className="account-loading"><section className="account-form" aria-label="Authorize ChatGPT">
    <h1>Connect ChatGPT to SurStor</h1>
    <p>Signed in as <strong>{session.user?.username}</strong>.</p>
    {request && <>
      <p>Allow {request.clientName} to submit usage metadata to this account?</p>
      <p>Reports are processed over HTTPS and encrypted before storage. This connection can check connectivity and upload reports. It cannot read your vault or change your account.</p>
      <p>ChatGPT can renew access automatically. This connection expires after 30 days without renewal or after 90 days, whichever comes first. You can revoke it under Connect &amp; import.</p>
      <p>Automatic usage collection is not included; measured counts must come from your tool.</p>
      {session.usageAnalytics && <p>Your SurStor administrator can view summaries of new usage reports.</p>}
      <button className="button primary" disabled={busy} onClick={() => void decide(true)}>Allow usage reporting</button>
      <button className="button secondary" disabled={busy} onClick={() => void decide(false)}>Cancel</button>
    </>}
    {!request && !error && <p>Loading connection request…</p>}
    {error && <p className="account-error" role="alert">{error} Start a new connection from ChatGPT if this request has expired.</p>}
  </section></main>;
}
