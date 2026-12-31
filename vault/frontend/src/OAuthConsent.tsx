import { useEffect, useState } from 'react';
import { auth, getVaultKeys, type AuthSession } from './auth';
import { uploadRecipient } from './vault-crypto';

/** Consent is shown only after the account and encryption keys have been unlocked. */
export function OAuthConsent({ requestId, session }: { requestId: string; session: AuthSession }) {
  const [request, setRequest] = useState<{ clientName: string; clientId: string; scope: string; loopback?: string }>();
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
  const client = request?.clientName;
  async function decide(approve: boolean) {
    if (busy || !request) return;
    setBusy(true); setError('');
    try {
      const keys = getVaultKeys();
      const publicKey = approve ? await uploadRecipient(keys) : '';
      if (keys !== getVaultKeys()) throw new Error('Your account changed. Sign in again.');
      const result = approve ? await auth.oauthApprove(requestId, publicKey) : await auth.oauthDeny(requestId);
      if (keys !== getVaultKeys()) throw new Error('Your account changed. Start the connection again.');
      const target = new URL(result.redirectUri);
      if (request.loopback) {
        // Match the exact server-validated local listener selected for this request.
        if (client !== 'Kimi Code' || !/^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}\/callback$/.test(request.loopback)
          || !result.redirectUri.startsWith(request.loopback + '?') || target.hash
          || target.origin + target.pathname !== request.loopback) throw new Error('Invalid connection redirect.');
      } else if (target.protocol !== 'https:') throw new Error('Invalid connection redirect.');
      if (client === 'Claude' && (!result.redirectUri.startsWith('https://claude.ai/api/mcp/auth_callback?') || target.hash))
        throw new Error('Invalid Claude callback.');
      window.location.assign(target.href);
    } catch (e) { setError(e instanceof Error ? e.message : 'Connection could not be confirmed.'); setBusy(false); }
  }
  return <main className="account-loading"><section className="account-form" aria-label={client ? "Authorize " + client : "Authorize connection"}>
    <h1>{client ? "Connect " + client + " to SurStor" : "Connect to SurStor"}</h1>
    <p>Signed in as <strong>{session.user?.username}</strong>.</p>
    {request && <>
      {client === 'Claude' && <p>Continue only if you started this connection in Claude. Your browser will return to <strong>claude.ai</strong>.</p>}
      {request.loopback && <p><strong>Only continue if you started this sign-in in Kimi Code on this device.</strong> SurStor cannot verify the local app’s identity. Your browser will return to <code style={{overflowWrap: 'anywhere'}}>{request.loopback}</code>. Close this page if you did not start the request.</p>}
      <p>Allow {request.clientName} to submit usage metadata to this account?</p>
      <p>Reports are processed over HTTPS and encrypted before storage. This connection can check connectivity and upload reports. It cannot read your vault or change your account.</p>
      <p>{client} can renew access automatically. This connection expires after 30 days without renewal or after 90 days, whichever comes first. You can revoke it under Connect &amp; import.</p>
      <p>Your tool supplies measured counts. Connecting does not start automatic collection.</p>
      {session.usageAnalytics && <p>Your SurStor administrator can view summaries of new usage reports.</p>}
      <button className="button primary" disabled={busy} onClick={() => void decide(true)}>Allow usage reporting</button>
      <button className="button secondary" disabled={busy} onClick={() => void decide(false)}>Cancel</button>
    </>}
    {!request && !error && <p>Loading connection requestâ€¦</p>}
    {error && <p className="account-error" role="alert">{error} Start a new connection from your app if this request has expired.</p>}
  </section></main>;
}
