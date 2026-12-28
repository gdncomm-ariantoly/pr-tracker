/**
 * The chrome.* calls the dashboard uses, on top of the local server and the
 * browser. Loaded before app.js, so the extension's page runs unchanged.
 */

/**
 * @typedef {(url: string, body: unknown) => Promise<any>} Post
 * @typedef {{onmessage: ((event: {data: any}) => void) | null, postMessage: (data: any) => void}} Channel
 */

/** @param {{post: Post, channel: Channel}} deps */
export function createChrome({ post, channel }) {
  /** @type {((changes: Record<string, {oldValue?: unknown, newValue?: unknown}>, area: string) => void)[]} */
  const listeners = []
  const emit = (/** @type {Record<string, {oldValue?: unknown, newValue?: unknown}>} */ changes) => listeners.forEach((l) => l(changes, 'local'))
  channel.onmessage = (event) => emit(event.data)

  /** @param {string | string[]} keys @returns {Promise<Record<string, any>>} */
  const get = (keys) => post('/api/storage/get', { keys })

  return {
    storage: {
      local: {
        get,
        /** @param {Record<string, unknown>} items */
        async set(items) {
          const old = await get(Object.keys(items))
          await post('/api/storage/set', { items })
          const changes = Object.fromEntries(Object.entries(items).map(([k, v]) => [k, { oldValue: old[k], newValue: v }]))
          emit(changes)
          channel.postMessage(changes)
        },
      },
      onChanged: { addListener: (/** @type {(typeof listeners)[number]} */ l) => listeners.push(l) },
    },
    permissions: { contains: async () => true, request: async () => true },
    runtime: {
      id: 'web',
      getURL: (/** @type {string} */ p) => `/${p}`,
      sendNativeMessage: (/** @type {string} */ _host, /** @type {unknown} */ request) => post('/api/helper', request),
    },
    notifications: { getAll: async () => ({}), clear: async () => true },
  }
}

/** POST to our own server with the token it put in the page. @type {Post} */
export async function post(url, body) {
  const token = document.querySelector('meta[name="app-token"]')?.getAttribute('content') ?? ''
  const response = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json', 'x-app-token': token }, body: JSON.stringify(body) })
  const answer = await response.json()
  if (!response.ok) throw new Error(answer.error ?? `HTTP ${response.status}`)
  return answer
}

if (typeof document !== 'undefined') {
  Object.assign(globalThis, { chrome: createChrome({ post, channel: /** @type {Channel} */ (/** @type {unknown} */ (new BroadcastChannel('pr-tracker-storage'))) }) })
  const direct = globalThis.fetch.bind(globalThis)
  globalThis.fetch = async (input, init) => {
    const url = input instanceof Request ? input.url : String(input)
    if (!/^https:\/\/[^/]+\.gdn-app\.com\//.test(url)) return direct(input, init)
    const { status, body } = await post('/api/jenkins', { url, headers: Object.fromEntries(new Headers(init?.headers)) })
    return new Response(body || null, { status, headers: { 'content-type': 'application/json' } })
  }
}
