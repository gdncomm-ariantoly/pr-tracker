import assert from 'node:assert/strict'
import { chmodSync, mkdtempSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import http from 'node:http'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { createApp } from '../web/server.mjs'

const TOKEN = 'test-token'

/** @param {import('node:test').TestContext} t @param {string} [seed] */
async function start(t, seed) {
  const dataFile = path.join(mkdtempSync(path.join(tmpdir(), 'prt-web-')), 'data.json')
  if (seed !== undefined) writeFileSync(dataFile, seed)
  const server = createApp({ dataFile, token: TOKEN, session: 'sess', bootstrap: 'once' })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(undefined)))
  t.after(() => server.close())
  const port = /** @type {import('node:net').AddressInfo} */ (server.address()).port
  /** @param {string} url @param {{method?: string, headers?: Record<string, string>, body?: unknown}} [o] @returns {Promise<{status: number, text: string, headers: http.IncomingHttpHeaders}>} */
  const call = (url, o = {}) =>
    new Promise((resolve, reject) => {
      const req = http.request({ host: '127.0.0.1', port, path: url, method: o.method ?? 'GET', headers: { cookie: 'prt_session=sess', ...o.headers } }, (res) => {
        let text = ''
        res.on('data', (c) => (text += c))
        res.on('end', () => resolve({ status: res.statusCode ?? 0, text, headers: res.headers }))
      })
      req.on('error', reject)
      req.end(o.body === undefined ? undefined : JSON.stringify(o.body))
    })
  /** @param {string} url @param {unknown} body */
  const api = async (url, body) => {
    const res = await call(url, { method: 'POST', headers: { 'x-app-token': TOKEN }, body })
    return { status: res.status, json: JSON.parse(res.text) }
  }
  return { call, api, dataFile }
}

test('rejects a foreign Host', async (t) => {
  const { call } = await start(t)
  assert.equal((await call('/pages/app.html', { headers: { host: 'evil.example' } })).status, 403)
})

test('rejects a foreign Origin', async (t) => {
  const { call } = await start(t)
  const res = await call('/api/storage/get', { method: 'POST', headers: { origin: 'https://evil.example', 'x-app-token': TOKEN }, body: { keys: 'a' } })
  assert.equal(res.status, 403)
})

test('rejects an API call without the token', async (t) => {
  const { call } = await start(t)
  assert.equal((await call('/api/storage/get', { method: 'POST', body: { keys: 'a' } })).status, 403)
})

test('never serves outside the allowed folders', async (t) => {
  const { call } = await start(t)
  for (const url of ['/native/host.mjs', '/pages/../package.json', '/pages/%2e%2e/CLAUDE.md', '/pages/..%2f..%2fCLAUDE.md', '/web/server.mjs']) {
    assert.equal((await call(url)).status, 404, url)
  }
  assert.equal((await call('/lib/store.js')).status, 200)
})

test('storage round-trips and keeps other keys under concurrent sets', async (t) => {
  const { api } = await start(t)
  await Promise.all(Array.from({ length: 20 }, (_, i) => api('/api/storage/set', { items: { [`k${i}`]: i } })))
  const { json } = await api('/api/storage/get', { keys: Array.from({ length: 20 }, (_, i) => `k${i}`) })
  assert.equal(Object.keys(json).length, 20)
})

test('starts empty on a corrupt data file', async (t) => {
  const { api } = await start(t, '{nope')
  assert.deepEqual((await api('/api/storage/get', { keys: 'settings' })).json, {})
})

test('data file mode is 0600', async (t) => {
  const { api, dataFile } = await start(t)
  await api('/api/storage/set', { items: { a: 1 } })
  assert.equal(statSync(dataFile).mode & 0o777, 0o600)
})

test('injects the shim before app.js', async (t) => {
  const { call } = await start(t)
  const { text } = await call('/pages/app.html')
  assert.ok(text.indexOf('/web/chrome-shim.js') > 0 && text.indexOf('/web/chrome-shim.js') < text.indexOf('src="app.js"'))
  assert.ok(text.includes(`<meta name="app-token" content="${TOKEN}">`))
})

test('gives no page and no API to a caller without the session cookie', async (t) => {
  const { call } = await start(t)
  const headers = { cookie: '' }
  const page = await call('/pages/app.html', { headers })
  assert.equal(page.status, 403)
  assert.ok(!page.text.includes(TOKEN))
  const api = await call('/api/storage/get', { method: 'POST', headers: { ...headers, 'x-app-token': TOKEN }, body: { keys: 'a' } })
  assert.equal(api.status, 403)
})

test('the launch link sets the cookie once', async (t) => {
  const { call } = await start(t)
  const headers = { cookie: '' }
  assert.equal((await call('/?k=wrong', { headers })).status, 403)
  const first = await call('/?k=once', { headers })
  assert.equal(first.status, 302)
  assert.match(String(first.headers['set-cookie']), /^prt_session=sess; HttpOnly; SameSite=Lax; Path=\/$/)
  assert.equal((await call('/?k=once', { headers })).status, 403)
})

test('an unreadable data file is an error, never overwritten', async (t) => {
  const { api, call, dataFile } = await start(t, '{"settings":1}')
  chmodSync(dataFile, 0o000)
  const res = await call('/api/storage/set', { method: 'POST', headers: { 'x-app-token': TOKEN }, body: { items: { a: 1 } } })
  chmodSync(dataFile, 0o600)
  assert.equal(res.status, 500)
  assert.deepEqual((await api('/api/storage/get', { keys: 'settings' })).json, { settings: 1 })
})

test('keeps a copy of a corrupt data file', async (t) => {
  const { api, dataFile } = await start(t, '{nope')
  await api('/api/storage/set', { items: { a: 1 } })
  assert.equal(readFileSync(`${dataFile}.corrupt`, 'utf8'), '{nope')
})

test('set answers with the values it replaced, one write at a time', async (t) => {
  const { api } = await start(t)
  const both = await Promise.all([api('/api/storage/set', { items: { s: 1 } }), api('/api/storage/set', { items: { s: 2 } })])
  assert.equal(both.filter((r) => r.json.old.s === undefined).length, 1)
})

test('every page has the menu and keeps the background work running', async (t) => {
  const { call } = await start(t)
  for (const url of ['/pages/app.html', '/web/jira.html', '/web/sessions.html']) {
    const { text } = await call(url)
    for (const script of ['chrome-shim.js', 'background.js', 'nav.js']) assert.ok(text.includes(script), `${url} ${script}`)
  }
})

test('the web app carries its own name and logo', async (t) => {
  const { call } = await start(t)
  const { text } = await call('/pages/app.html')
  assert.ok(text.includes('<title>My Dashboard</title>'))
  assert.ok(!text.includes('>PR Tracker<') && !text.includes('/icons/icon-48.png'))
  assert.equal((await call('/web/logo.svg')).status, 200)
})
