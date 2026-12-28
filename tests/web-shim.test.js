import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { startBackground } from '../web/background.js'
import { createChrome, createPost } from '../web/chrome-shim.js'
import { jenkinsProxy } from '../web/proxy.mjs'

function fakeServer() {
  /** @type {Record<string, unknown>} */
  const data = {}
  return async (/** @type {string} */ url, /** @type {any} */ body) => {
    if (url === '/api/storage/get') return Object.fromEntries([body.keys].flat().filter((k) => k in data).map((k) => [k, data[k]]))
    const old = Object.fromEntries(Object.keys(body.items).filter((k) => k in data).map((k) => [k, data[k]]))
    Object.assign(data, body.items)
    return { old }
  }
}

/** Two tabs' channels: a message reaches the others, not the sender. */
function hub() {
  /** @type {any[]} */
  const all = []
  return () => {
    const channel = { onmessage: /** @type {any} */ (null), postMessage: (/** @type {any} */ data) => all.filter((c) => c !== channel).forEach((c) => c.onmessage?.({ data })) }
    all.push(channel)
    return channel
  }
}

test('set emits onChanged with old and new values', async () => {
  const chrome = createChrome({ post: fakeServer(), channel: hub()() })
  /** @type {any[]} */
  const seen = []
  chrome.storage.onChanged.addListener((changes, area) => seen.push([changes, area]))
  await chrome.storage.local.set({ a: 1 })
  await chrome.storage.local.set({ a: 2 })
  assert.deepEqual(seen[1], [{ a: { oldValue: 1, newValue: 2 } }, 'local'])
})

test('get accepts a string or array', async () => {
  const chrome = createChrome({ post: fakeServer(), channel: hub()() })
  await chrome.storage.local.set({ a: 1, b: 2 })
  assert.deepEqual(await chrome.storage.local.get('a'), { a: 1 })
  assert.deepEqual(await chrome.storage.local.get(['a', 'b']), { a: 1, b: 2 })
})

test("another tab's change reaches listeners", async () => {
  const post = fakeServer()
  const channel = hub()
  const one = createChrome({ post, channel: channel() })
  const two = createChrome({ post, channel: channel() })
  /** @type {any[]} */
  const seen = []
  two.storage.onChanged.addListener((changes) => seen.push(changes))
  await one.storage.local.set({ a: 1 })
  assert.equal(seen[0].a.newValue, 1)
})

test('two tabs: one owns the timer, one notification per event', async () => {
  const post = fakeServer()
  const channel = hub()
  let held = false
  const locks = {
    request: async (/** @type {string} */ _name, /** @type {() => Promise<void>} */ fn) => {
      if (held) return
      held = true
      await fn()
    },
  }
  /** @type {string[]} */
  const notified = []
  const tabs = [createChrome({ post, channel: channel() }), createChrome({ post, channel: channel() })]
  let timers = 0
  for (const chrome of tabs) {
    startBackground({
      chrome,
      locks,
      notify: (title) => notified.push(title),
      refresh: async () => {},
      diff: () => [/** @type {any} */ ({ key: 'k', title: 'New comment', url: 'https://github.com/x', message: 'm', context: 'c', side: 'mine' })],
      every: () => (timers++, () => {}),
    })
  }
  await tabs[0].storage.local.set({ settings: { token: 't', refreshMinutes: 5, notify: true } })
  await tabs[1].storage.local.set({ snapshot: { fetchedAt: '2026-12-28T00:00:00Z' } })
  await new Promise((resolve) => setTimeout(resolve, 20))
  assert.equal(timers, 1)
  assert.deepEqual(notified, ['New comment'])
  assert.equal((await tabs[0].storage.local.get('inbox')).inbox.length, 1)
})

test('jenkins proxy refuses other hosts', async () => {
  const fetchImpl = async () => assert.fail('must not fetch')
  for (const url of ['https://evil.gdn-app.com.example/', 'http://jenkins-build-ci-2.gdn-app.com/', 'https://jenkins-prod-deploy.gdn-app.com/']) {
    await assert.rejects(jenkinsProxy({ url }, fetchImpl), (/** @type {any} */ e) => e.status === 400)
  }
})

test('a tab left over from a previous run reloads, letting go of the timer', async () => {
  let reloads = 0
  const post = createPost({
    token: () => 'old',
    fetchImpl: /** @type {typeof fetch} */ (async () => new Response('{"error":"reload the page"}', { status: 403 })),
    stale: () => reloads++,
  })
  await assert.rejects(post('/api/storage/get', {}), /reload the page/)
  assert.equal(reloads, 1)
})
