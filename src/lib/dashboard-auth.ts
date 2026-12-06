import { createClient, type SupabaseClient } from '@supabase/supabase-js'

type DashboardAuth = { client: SupabaseClient; callbackFailed: boolean }
let pending: Promise<DashboardAuth> | undefined
let publicConfig: { url: string; key: string } | undefined

// One client across login and dashboard routes, retaining existing browser sessions.
export function getDashboardAuth(): Promise<DashboardAuth> {
  if (!pending) {
    pending = initialize().catch(error => { pending = undefined; throw error })
  }
  return pending
}

async function initialize(): Promise<DashboardAuth> {
  let config: { url?: string; key?: string }
  if (import.meta.env.DEV && import.meta.env.VITE_SUPABASE_URL && import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY) {
    config = { url: import.meta.env.VITE_SUPABASE_URL, key: import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY }
  } else {
    const response = await fetch('/api/dashboard-config', { cache: 'no-store' })
    if (!response.ok) throw new Error('Sign-in is temporarily unavailable. Please try again shortly.')
    config = await response.json()
  }
  if (typeof config.url !== 'string' || typeof config.key !== 'string') throw new Error('Sign-in is temporarily unavailable. Please try again shortly.')
  publicConfig = { url: config.url, key: config.key }
  const client = createClient(config.url, config.key, {
    auth: { flowType: 'pkce', storageKey: 'surstor-pilot-auth', detectSessionInUrl: false },
  })
  const url = new URL(window.location.href)
  const hash = new URLSearchParams(url.hash.slice(1))
  const code = url.searchParams.get('code')
  let callbackFailed = [url.searchParams, hash].some(params => params.has('error') || params.has('error_code'))
  if (code && !callbackFailed) {
    // Keep code/verifier exchange inside this singleton so StrictMode cannot replay it.
    const flowId = url.searchParams.get('sb_flow_id')
    const { error } = await client.auth.exchangeCodeForSession(code, flowId ? { flowId } : undefined)
    callbackFailed = Boolean(error)
  }
  if (code || callbackFailed) {
    for (const key of ['code', 'error', 'error_code', 'error_description', 'sb_flow_id']) url.searchParams.delete(key)
    if (hash.has('error') || hash.has('error_code') || hash.has('access_token')) url.hash = ''
    window.history.replaceState(window.history.state, '', url.pathname + url.search + url.hash)
  }
  return { client, callbackFailed }
}

export async function githubSignInAvailable(): Promise<boolean> {
  await getDashboardAuth()
  if (!publicConfig) throw new Error('Sign-in is temporarily unavailable.')
  const response = await fetch(`${publicConfig.url}/auth/v1/settings`, { headers: { apikey: publicConfig.key } })
  if (!response.ok) throw new Error('Could not check GitHub sign-in. Please try again.')
  const settings = await response.json()
  return settings.external?.github === true
}
