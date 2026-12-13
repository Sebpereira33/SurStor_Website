import test, { before, after } from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createWebsite } from '../server.mjs'

let server, origin
const request = (path, options) => fetch(origin + path, options)
const post = (path, body, authorization) => request('/api/' + path, {
  method: 'POST', headers: { 'content-type': 'application/json', authorization }, body,
})

before(async () => {
  // Node isolates each test file in its own process. Never contact a real project.
  for (const key of Object.keys(process.env)) if (key.startsWith('SUPABASE_')) delete process.env[key]
  process.env.APP_VERSION = 'e'.repeat(40)
  server = createWebsite()
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  origin = 'http://127.0.0.1:' + server.address().port
})
after(() => server?.close())

test('readiness identifies the release and requires a built site', async () => {
  assert.throws(() => createWebsite(new URL('../missing-build/', import.meta.url).pathname))
  const health = await request('/healthz')
  assert.equal(health.status, 200)
  assert.deepEqual(await health.json(), { status: 'ok', version: 'e'.repeat(40) })
})

test('direct routes, auth callbacks, hashed assets and downloads work without Vercel', async () => {
  const home = await (await request('/')).text()
  assert.match(home, /<title>SurStor/)
  for (const path of ['/dashboard', '/dashboard/personal?code=example', '/sign-in', '/sign-up/', '/enterprise', '/local-memory']) {
    const r = await request(path)
    assert.equal(r.status, 200, path)
    assert.equal(await r.text(), home)
  }
  const asset = home.match(/src="(\/assets\/[^"]+\.js)"/)[1]
  const js = await request(asset, { method: 'HEAD' })
  assert.equal(js.status, 200)
  assert.match(js.headers.get('content-type'), /javascript/)
  assert.match(js.headers.get('cache-control'), /immutable/)
  assert.equal(await js.text(), '')
  const wheel = await request('/downloads/surstor_usage_mcp-0.2.0-py3-none-any.whl')
  assert.equal(Buffer.from(await wheel.arrayBuffer()).toString('ascii', 0, 2), 'PK')
  for (const path of ['/api/missing', '/server.mjs', '/.env', '/assets/absent.js', '/api/events.js']) {
    assert.equal((await request(path)).status, 404, path)
  }
})

test('configuration fails closed before setup and never returns the privileged key', async () => {
  assert.equal((await request('/api/dashboard-config')).status, 503)
  process.env.SUPABASE_URL = 'https://sample.invalid'
  process.env.SUPABASE_SECRET_KEY = 'server-test-marker'
  process.env.SUPABASE_PUBLISHABLE_KEY = 'sb_publishable_example'
  const config = await request('/api/dashboard-config')
  assert.match(config.headers.get('cache-control'), /no-store/)
  assert.deepEqual(await config.json(), { url: 'https://sample.invalid', key: 'sb_publishable_example' })
  delete process.env.SUPABASE_SECRET_KEY
  delete process.env.SUPABASE_PUBLISHABLE_KEY
  delete process.env.SUPABASE_URL
})

test('API preserves JSON errors, methods and size limits including chunked uploads', async () => {
  assert.equal((await request('/api/events')).status, 405)
  assert.equal((await post('agent-session', '{', '')).status, 400)
  assert.equal((await post('check-connection', '{}', 'Bearer invalid')).status, 401)
  const invalid = await post('events', '{}', 'Bearer example')
  assert.equal(invalid.status, 422)
  assert.equal((await invalid.json()).error.field, 'event_id')
  const large = 'x'.repeat(16385)
  assert.equal((await post('events', large, 'Bearer example')).status, 413)
  const body = (async function * () { yield large.slice(0, 512); yield large.slice(512) })()
  const response = await request('/api/events', { method: 'POST', body, duplex: 'half' })
  assert.equal(response.status, 413)
  assert.equal((await response.json()).error.code, 'body_too_large')
})
