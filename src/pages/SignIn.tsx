import { useEffect, useState, type FormEvent } from 'react'
import { Link, Navigate, useSearchParams } from 'react-router'
import { ArrowLeft, ArrowRight, Eye, EyeOff, Github, ShieldCheck } from 'lucide-react'
import useDashboardAuth from '../hooks/useDashboardAuth'
import { githubSignInAvailable } from '../lib/dashboard-auth'
import './sign-in.css'

export default function SignIn({ register = false }: { register?: boolean }) {
  const { client, session, ready, error: connectionError, retry } = useDashboardAuth()
  const [params] = useSearchParams()
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [visible, setVisible] = useState(false)
  const [busy, setBusy] = useState<'email' | 'github' | null>(null)
  const [message, setMessage] = useState('')
  const [confirmation, setConfirmation] = useState(false)
  const [useExistingAccount, setUseExistingAccount] = useState(false)
  const guest = Boolean(session?.user.is_anonymous)
  const upgradingGuest = guest && !useExistingAccount
  const creating = guest ? upgradingGuest : register
  const unavailable = !ready || !client || Boolean(connectionError)

  useEffect(() => {
    const previous = document.title
    document.title = `${creating ? 'Create account' : 'Sign in'} | SurStor`
    return () => { document.title = previous }
  }, [creating])
  useEffect(() => { setMessage(''); setConfirmation(false); setPassword(''); setVisible(false) }, [register])

  if (ready && session && !guest) return <Navigate to="/dashboard/personal" replace />

  async function authenticate(event: FormEvent) {
    event.preventDefault()
    if (!client || busy || unavailable) return
    setBusy('email')
    setMessage('')
    setConfirmation(false)
    try {
      const credentials = { email: email.trim(), password }
      if (upgradingGuest) {
        const result = await client.auth.updateUser(credentials)
        if (result.error) throw result.error
        if (result.data.user.is_anonymous) { setConfirmation(true); setPassword(''); return }
        const login = await client.auth.signInWithPassword(credentials)
        if (login.error) throw login.error
      } else if (creating) {
        const result = await client.auth.signUp({ ...credentials, options: { emailRedirectTo: `${window.location.origin}/dashboard/personal` } })
        if (result.error) throw result.error
        if (!result.data.session) setConfirmation(true)
      } else {
        const result = await client.auth.signInWithPassword(credentials)
        if (result.error) throw result.error
      }
      setPassword('')
    } catch (failure) {
      const code = typeof failure === 'object' && failure && 'code' in failure ? String(failure.code) : ''
      setMessage(code === 'invalid_credentials' ? 'The email or password is incorrect. Check your details and try again.'
        : code === 'email_not_confirmed' ? 'Please verify your email before signing in. Check your inbox for the confirmation message.'
        : code === 'over_request_rate_limit' || code === 'over_email_send_rate_limit' ? 'Too many attempts. Please wait a moment and try again.'
        : code === 'weak_password' ? 'Choose a stronger password with at least 8 characters.'
        : creating ? 'We could not create your account. Try signing in if you already have one, or try again shortly.'
        : 'We could not sign you in. Please check your details and try again.')
    } finally { setBusy(null) }
  }

  async function continueWithGitHub() {
    if (!client || busy || unavailable || guest) return
    setBusy('github')
    setMessage('')
    try {
      if (!await githubSignInAvailable()) {
        setMessage('GitHub sign-in is not available yet. You can use email and password below.')
        setBusy(null)
        return
      }
      const { error } = await client.auth.signInWithOAuth({
        provider: 'github',
        options: { redirectTo: `${window.location.origin}/dashboard/personal` },
      })
      if (error) throw error
    } catch {
      setMessage('Could not start GitHub sign-in. Please try again or use email and password.')
      setBusy(null)
    }
  }

  return <div className="surstor-auth">
    <header className="sa-header"><Link to="/" className="sa-back"><ArrowLeft size={16} aria-hidden="true" /> Back to SurStor</Link><Link to="/dashboard">Explore sample dashboard <ArrowRight size={15} aria-hidden="true" /></Link></header>
    <main className="sa-main">
      <Link to="/" className="sa-brand" aria-label="SurStor home"><img src="/surstor-logo-transparent.png" width="48" height="48" alt="" /><span>SurStor</span></Link>
      <h1>{upgradingGuest ? 'Keep your workspace.' : creating ? 'Create your account.' : 'Welcome back.'}</h1>
      <p className="sa-intro">{upgradingGuest ? 'Add an email and password to keep your existing usage across devices.' : creating ? 'One place for your models, usage, and costs.' : 'Sign in to your SurStor dashboard.'}</p>
      <div className="sa-form-panel">
        {!guest && <><button className="sa-github" type="button" onClick={continueWithGitHub} disabled={Boolean(busy) || unavailable}><Github size={20} aria-hidden="true" />{busy === 'github' ? 'Opening GitHub…' : 'Continue with GitHub'}</button><div className="sa-divider"><span>or use your email</span></div></>}
        {connectionError && <div className="sa-message" role="alert"><p>{connectionError}</p><button type="button" className="sa-retry" onClick={retry}>Try again</button></div>}
        {!ready && <p className="sa-status" role="status">Preparing secure sign-in…</p>}
        {params.get('error') === 'callback' && !message && <p className="sa-message" role="alert">Sign-in was cancelled or expired. Please start again from this page.</p>}
        {message && <p className="sa-message" role="alert">{message}</p>}
        {confirmation && <p className="sa-confirmation" role="status">Check your inbox. If confirmation is required for this address, follow the email to finish setting up your account.</p>}
        {guest && useExistingAccount && <p className="sa-message">Signing in switches this browser to your existing account. Guest usage will not be transferred, and you may lose access to it. Save a login for your guest workspace first if you want to keep it.</p>}
        <form onSubmit={authenticate} aria-label={creating ? 'Create account with email' : 'Sign in with email'}>
          <label htmlFor="surstor-email">Email address</label>
          <input id="surstor-email" type="email" autoComplete="username" autoCapitalize="none" spellCheck={false} placeholder="you@example.com" required value={email} onChange={event => setEmail(event.target.value)} disabled={Boolean(busy)} />
          <label htmlFor="surstor-password">Password</label>
          <div className="sa-password"><input id="surstor-password" type={visible ? 'text' : 'password'} autoComplete={creating ? 'new-password' : 'current-password'} minLength={creating ? 8 : undefined} aria-describedby={creating ? 'password-hint' : undefined} required value={password} onChange={event => setPassword(event.target.value)} disabled={Boolean(busy)} /><button type="button" onClick={() => setVisible(value => !value)} aria-label={visible ? 'Hide password' : 'Show password'} aria-pressed={visible}>{visible ? <EyeOff size={18} /> : <Eye size={18} />}</button></div>
          {creating && <p className="sa-hint" id="password-hint">Use at least 8 characters.</p>}
          <button className="sa-submit" disabled={Boolean(busy) || unavailable} type="submit">{busy === 'email' ? 'Please wait…' : upgradingGuest ? 'Save my login' : creating ? 'Create account' : 'Sign in'}<ArrowRight size={17} aria-hidden="true" /></button>
        </form>
        {guest && <p className="sa-switch"><button type="button" disabled={Boolean(busy)} onClick={() => { setUseExistingAccount(value => !value); setMessage(''); setConfirmation(false); setPassword(''); setVisible(false) }}>{useExistingAccount ? 'Keep my guest workspace instead' : 'Sign in to an existing account'}</button></p>}
        {!guest && <p className="sa-switch">{creating ? 'Already have an account?' : 'New to SurStor?'} <Link to={creating ? '/sign-in' : '/sign-up'} aria-disabled={Boolean(busy)} onClick={event => { if (busy) event.preventDefault() }}>{creating ? 'Sign in' : 'Create an account'}</Link></p>}
      </div>
      <p className="sa-privacy"><ShieldCheck size={16} aria-hidden="true" />Your usage in view. Your conversations stay yours.</p>
    </main>
    <footer className="sa-footer"><span>SurStor</span><a href="mailto:contact@surstor.net">Need help? Contact us</a></footer>
  </div>
}
