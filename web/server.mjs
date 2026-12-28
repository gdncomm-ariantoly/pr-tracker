#!/usr/bin/env node
/**
 * PR Tracker as a local web app: serves the extension's own pages and lib/ on
 * 127.0.0.1 and does what a page cannot. Only this app's own page may call it.
 */
import { execFile } from 'node:child_process'
import { randomBytes, timingSafeEqual } from 'node:crypto'
import { mkdirSync, realpathSync, writeFileSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import http from 'node:http'
import { homedir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { handle } from '../native/host.mjs'
import { fetchTickets } from './jira.mjs'
import { jenkinsProxy } from './proxy.mjs'
import { reviewRoutes } from './review.mjs'
import { sessionRoutes } from './sessions.mjs'
import { createStore } from './store.mjs'

export const PORT = 4777
/** Our own Keychain items, so the extension's tokens are never overwritten or deleted. */
const KEYCHAIN_SERVICE = 'com.gdncomm.pr-tracker-web'
const ROOT = fileURLToPath(new URL('..', import.meta.url))
const DIRS = ['pages', 'lib', 'web', 'icons'].map((d) => path.join(ROOT, d) + path.sep)
const FILES = [path.join(ROOT, 'platform.js')]
const TYPES = /** @type {Record<string, string>} */ ({
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
})
const MAX_BODY = 8 * 1024 * 1024

const COOKIE = 'prt_session'
const same = (/** @type {string} */ a, /** @type {string} */ b) => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b))

/** @param {string} html @param {string} token @param {string} file */
function inject(html, token, file) {
  let out = html.replace('<meta charset="utf-8" />', `<meta charset="utf-8" />\n    <meta name="app-token" content="${token}">`)
  if (file !== path.join(ROOT, 'pages', 'app.html')) return out
  // The extension keeps its name; the web app has its own.
  out = out
    .replace('<title>PR Tracker</title>', '<title>My Dashboard</title>')
    .replace('href="../icons/icon-32.png"', 'href="/web/logo.svg"')
    .replace('src="../icons/icon-48.png"', 'src="/web/logo.svg"')
    .replace('alt="" width="24" height="24" />PR Tracker</h1>', 'alt="" width="24" height="24" />My Dashboard</h1>')
  const script = (/** @type {string} */ name) => `<script type="module" src="/web/${name}"></script>`
  out = out.replace('<script type="module" src="app.js"></script>', `${script('chrome-shim.js')}\n    <script type="module" src="app.js"></script>\n    ${script('background.js')}\n    ${script('review-buttons.js')}\n    ${script('summary-tiles.js')}\n    ${script('nav.js')}`)
  out = out.replace('<link rel="stylesheet" href="app.css" />', '<link rel="stylesheet" href="app.css" />\n    <link rel="stylesheet" href="/web/theme.css" />')
  return out
}

/**
 * @param {{dataFile: string, token: string, session: string, bootstrap: string, routes?: Record<string, (body: any, store: ReturnType<typeof createStore>) => unknown>}} options
 */
export function createApp({ dataFile, token, session, bootstrap, routes = {} }) {
  let nonce = bootstrap
  process.env.PR_TRACKER_KEYCHAIN_SERVICE ||= KEYCHAIN_SERVICE
  const store = createStore(dataFile)
  const api = /** @type {typeof routes} */ ({
    '/api/storage/get': (body) => store.get(body.keys),
    '/api/storage/set': async (body) => ({ old: await store.set(body.items) }),
    '/api/helper': (body) => handle(body),
    '/api/jira': (body) => fetchTickets({ scope: body.scope === 'sprints' ? 'sprints' : 'open' }),
    '/api/jenkins': (body) => jenkinsProxy(body),
    ...reviewRoutes(path.join(path.dirname(dataFile), 'reviews')),
    ...sessionRoutes(path.join(path.dirname(dataFile), 'reviews')),
    ...routes,
  })

  const server = http.createServer((req, res) => {
    const send = (/** @type {number} */ status, /** @type {string | Buffer} */ body, type = 'application/json') => {
      res.writeHead(status, { 'content-type': type, 'cache-control': 'no-store', 'x-frame-options': 'DENY', 'x-content-type-options': 'nosniff' })
      res.end(body)
    }
    const json = (/** @type {number} */ status, /** @type {unknown} */ body) => send(status, JSON.stringify(body))

    void (async () => {
      // A name other than ours means another site, or DNS rebinding.
      const { port } = /** @type {import('node:net').AddressInfo} */ (server.address())
      const host = req.headers.host ?? ''
      if (host !== `127.0.0.1:${port}` && host !== `localhost:${port}`) return json(403, { error: 'foreign host' })
      if (req.headers.origin && req.headers.origin !== `http://${host}`) return json(403, { error: 'foreign origin' })

      const { pathname, searchParams } = new URL(req.url ?? '/', `http://${host}`)
      // Loopback is open to every account on the Mac: only the browser that was
      // handed the launch link (a file only this user can read) gets further.
      const key = searchParams.get('k')
      if (pathname === '/' && key !== null) {
        if (!nonce || !same(key, nonce)) return json(403, { error: 'this launch link was already used; start the app again' })
        nonce = ''
        res.writeHead(302, { location: '/pages/app.html', 'set-cookie': `${COOKIE}=${session}; HttpOnly; SameSite=Lax; Path=/` })
        return res.end()
      }
      const known = (req.headers.cookie ?? '').split(';').some((c) => {
        const [name, value = ''] = c.trim().split('=')
        return name === COOKIE && same(value, session)
      })
      const locked = () => json(403, { error: 'open the app from the terminal: npm run web' })
      if (pathname.startsWith('/api/')) {
        if (!known) return locked()
        if (req.method !== 'POST' || req.headers['x-app-token'] !== token) return json(403, { error: 'reload the page' })
        const route = Object.hasOwn(api, pathname) ? api[pathname] : null
        if (!route) return json(404, { error: 'not found' })
        /** @type {Buffer[]} */
        const chunks = []
        let size = 0
        for await (const chunk of req) {
          size += chunk.length
          if (size > MAX_BODY) return json(413, { error: 'too large' })
          chunks.push(chunk)
        }
        return json(200, await route(JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}'), store))
      }

      if (pathname === '/') {
        res.writeHead(302, { location: '/pages/app.html' })
        return res.end()
      }
      const file = path.join(ROOT, decodeURIComponent(pathname))
      const type = TYPES[path.extname(file)]
      if (!type || !(FILES.includes(file) || DIRS.some((d) => file.startsWith(d)))) return json(404, { error: 'not found' })
      if (path.extname(file) === '.html' && !known) return locked()
      let body
      try {
        body = await readFile(file)
      } catch {
        return json(404, { error: 'not found' })
      }
      return send(200, path.extname(file) === '.html' ? inject(body.toString('utf8'), token, file) : body, type)
    })().catch((error) => {
      const status = typeof error?.status === 'number' ? error.status : 500
      json(status, { error: error instanceof Error ? error.message : String(error) })
    })
  })
  return server
}

function isMain() {
  try {
    return realpathSync(fileURLToPath(import.meta.url)) === realpathSync(process.argv[1] ?? '')
  } catch {
    return false
  }
}

if (isMain()) {
  const home = path.join(homedir(), '.pr-tracker-web')
  mkdirSync(home, { recursive: true, mode: 0o700 })
  const secret = () => randomBytes(32).toString('hex')
  // New on every launch and never saved: cookies reach every port on 127.0.0.1, so a leaked one must die quickly.
  const session = secret()
  const bootstrap = secret()
  const server = createApp({ dataFile: path.join(home, 'data.json'), token: secret(), session, bootstrap })
  server.on('error', (/** @type {NodeJS.ErrnoException} */ error) => {
    console.error(error.code === 'EADDRINUSE' ? `port ${PORT} is in use (is My Dashboard already running? Stop it with Ctrl+C)` : error.message)
    process.exit(1)
  })
  server.listen(PORT, '127.0.0.1', () => {
    const url = `http://127.0.0.1:${PORT}/`
    console.log(`My Dashboard: ${url}  (Ctrl+C to stop)`)
    // Through a private file, so the key never shows in a process list.
    const launch = path.join(home, 'open.html')
    writeFileSync(launch, `<!doctype html><meta http-equiv="refresh" content="0;url=${url}?k=${bootstrap}">`, { mode: 0o600 })
    execFile('open', [launch], () => {})
    console.log(`Browser did not open? Use this once: ${url}?k=${bootstrap}`)
  })
}
