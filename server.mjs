// Softa runs the Vite bundle and the existing Vercel handlers in one Node process.
import { createServer } from 'node:http'
import { createReadStream, readdirSync, statSync } from 'node:fs'
import { extname, join, sep } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { pipeline } from 'node:stream/promises'
import routing from './vercel.json' with { type: 'json' }
import config from './api/dashboard-config.js'
import session from './api/agent-session.js'
import check from './api/check-connection.js'
import events from './api/events.js'
import { fail } from './lib-api.js'

const handlers = new Map([
  ['/api/dashboard-config', config],
  ['/api/agent-session', session],
  ['/api/check-connection', check],
  ['/api/events', events],
])
const routes = new Set(['/', ...routing.rewrites
  .filter(rule => rule.destination === '/index.html').map(rule => rule.source)])
const types = {
  '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8', '.json': 'application/json',
  '.png': 'image/png', '.ico': 'image/x-icon', '.svg': 'image/svg+xml',
  '.md': 'text/plain; charset=utf-8', '.woff2': 'font/woff2',
  '.whl': 'application/octet-stream',
}

// Only names found in the built distribution can be served. Never join a URL to disk.
function staticFiles(directory) {
  const files = new Map()
  for (const name of readdirSync(directory, { recursive: true })) {
    if (name.split(sep).some(part => part.startsWith('.'))) continue
    const path = join(directory, name)
    const info = statSync(path)
    if (info.isFile()) files.set('/' + name.split(sep).join('/'), { path, size: info.size })
  }
  if (!files.get('/index.html')?.size) throw new Error('Missing dist/index.html. Run npm run build.')
  return files
}

async function handleApi(req, res, handler) {
  res.setHeader('Cache-Control', 'no-store')
  res.status = code => { res.statusCode = code; return res }
  res.json = value => {
    res.setHeader('Content-Type', 'application/json; charset=utf-8')
    res.end(JSON.stringify(value))
  }
  if (req.method === 'POST') {
    const limit = handler === session ? 32768 : 16384
    const tooLarge = () => {
      res.setHeader('Connection', 'close')
      return fail(res, 413, 'body_too_large', 'Maximum request size is ' + limit + ' bytes.')
    }
    if (Number(req.headers['content-length']) > limit) return tooLarge()
    let size = 0
    const chunks = []
    for await (const chunk of req.iterator({ destroyOnReturn: false })) {
      size += chunk.length
      if (size > limit) return tooLarge()
      chunks.push(chunk)
    }
    // The existing handlers parse the original JSON and choose their own error codes.
    req.body = Buffer.concat(chunks).toString('utf8')
  }
  return handler(req, res)
}

export function createWebsite(directory = fileURLToPath(new URL('./dist/', import.meta.url))) {
  const files = staticFiles(directory)
  const version = process.env.APP_VERSION || 'local'
  return createServer({ requestTimeout: 30000, headersTimeout: 15000 }, async (req, res) => {
    res.setHeader('X-Content-Type-Options', 'nosniff')
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin')
    try {
      const path = req.url.split('?', 1)[0].replace(/\/$/, '') || '/'
      const handler = handlers.get(path)
      if (handler) return await handleApi(req, res, handler)
      if (req.method !== 'GET' && req.method !== 'HEAD') {
        res.writeHead(405, { Allow: 'GET, HEAD' }).end()
        return
      }
      if (path === '/healthz') {
        res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' })
        res.end(JSON.stringify({ status: 'ok', version }))
        return
      }
      const file = files.get(routes.has(path) ? '/index.html' : path)
      if (!file) return res.writeHead(404).end()
      res.setHeader('Content-Type', types[extname(file.path)] || 'application/octet-stream')
      res.setHeader('Content-Length', file.size)
      res.setHeader('Cache-Control', path.startsWith('/assets/') ? 'public, max-age=31536000, immutable' : 'no-cache')
      if (req.method === 'HEAD') return res.end()
      await pipeline(createReadStream(file.path), res)
    } catch {
      if (req.aborted || res.destroyed) return
      console.error('Request failed')
      if (!res.headersSent) res.writeHead(500)
      res.end()
    }
  })
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  if (process.env.NODE_ENV === 'production' && !/^[0-9a-f]{40}$/.test(process.env.APP_VERSION || '')) {
    throw new Error('APP_VERSION must be the release commit')
  }
  const server = createWebsite()
  server.listen(8080, '0.0.0.0', () => console.log('SurStor website listening on port 8080'))
  function shutdown() {
    console.log('Draining requests')
    server.close()
    setTimeout(() => server.closeAllConnections(), 12000).unref()
  }
  process.once('SIGTERM', shutdown)
  process.once('SIGINT', shutdown)
}
