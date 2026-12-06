import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import vm from 'node:vm'
import ts from 'typescript'

const source = readFileSync(new URL('../src/lib/dashboard-auth.ts', import.meta.url), 'utf8')
const compiled = ts.transpileModule(source.replaceAll('import.meta.env', 'environment'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText

function fixture({ url = 'https://www.surstor.net/sign-in', exchangeError = null, failFirstFetch = false, github = false } = {}) {
  const calls = { clients: 0, exchanges: [], fetches: 0, options: null }
  const location = { href: url }
  const exports = {}
  const context = {
    exports, environment: { DEV: false }, URL, URLSearchParams,
    window: { location, history: { state: null, replaceState(_state, _title, path) { location.href = new URL(path, location.href).href } } },
    require(name) {
      assert.equal(name, '@supabase/supabase-js')
      return { createClient(_url, _key, options) {
        calls.clients++
        calls.options = options
        return { auth: { async exchangeCodeForSession(code, options) { calls.exchanges.push({ code, options }); return { error: exchangeError } } } }
      } }
    },
    async fetch(url) {
      calls.fetches++
      if (failFirstFetch && calls.fetches === 1) throw new Error('offline')
      return { ok: true, async json() { return String(url).endsWith('/settings') ? { external: { github } } : { url: 'https://test.supabase.co', key: 'public-test-key' } } }
    },
  }
  vm.runInNewContext(compiled, context)
  return { api: exports, calls, location }
}

test('concurrent auth consumers exchange an OAuth code only once and remove it from the URL', async () => {
  const { api, calls, location } = fixture({ url: 'https://www.surstor.net/dashboard/personal?code=sample-code&sb_flow_id=sample-flow' })
  const [first, second] = await Promise.all([api.getDashboardAuth(), api.getDashboardAuth()])
  assert.equal(first.client, second.client)
  assert.equal(calls.clients, 1)
  assert.equal(calls.exchanges.length, 1)
  assert.equal(calls.exchanges[0].options.flowId, 'sample-flow')
  assert.equal(first.callbackFailed, false)
  assert.equal(location.href, 'https://www.surstor.net/dashboard/personal')
  assert.equal(calls.options.auth.storageKey, 'surstor-pilot-auth')
  assert.equal(calls.options.auth.detectSessionInUrl, false)
})

test('cancelled OAuth returns a safe failure without exchanging or retaining provider error text', async () => {
  const { api, calls, location } = fixture({ url: 'https://www.surstor.net/dashboard/personal?error=access_denied&error_description=private-detail#error=access_denied' })
  const result = await api.getDashboardAuth()
  assert.equal(result.callbackFailed, true)
  assert.equal(calls.exchanges.length, 0)
  assert.equal(location.href, 'https://www.surstor.net/dashboard/personal')
})

test('expired OAuth code returns recoverable failure and is not retried by another consumer', async () => {
  const { api, calls, location } = fixture({ url: 'https://www.surstor.net/dashboard/personal?code=expired', exchangeError: { message: 'expired' } })
  assert.equal((await api.getDashboardAuth()).callbackFailed, true)
  await api.getDashboardAuth()
  assert.equal(calls.exchanges.length, 1)
  assert.equal(new URL(location.href).search, '')
})

test('configuration can retry after a temporary fetch failure', async () => {
  const { api, calls } = fixture({ failFirstFetch: true })
  await assert.rejects(api.getDashboardAuth())
  assert.ok((await api.getDashboardAuth()).client)
  assert.equal(calls.clients, 1)
})

test('GitHub availability follows provider settings rather than a hard-coded UI flag', async () => {
  assert.equal(await fixture({ github: false }).api.githubSignInAvailable(), false)
  assert.equal(await fixture({ github: true }).api.githubSignInAvailable(), true)
})
