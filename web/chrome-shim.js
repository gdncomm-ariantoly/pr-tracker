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
          // Old values come from the write itself, so two tabs can't both see the same "before".
          const { old } = await post('/api/storage/set', { items })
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

/**
 * POST to our own server with the token it put in the page. A 403 means the
 * server restarted: the page reloads, which also frees the background lock.
 * @param {{token: () => string, fetchImpl?: typeof fetch, stale: () => void}} deps
 * @returns {Post}
 */
export function createPost({ token, fetchImpl, stale }) {
  return async (url, body) => {
    const response = await (fetchImpl ?? globalThis.fetch)(url, { method: 'POST', headers: { 'content-type': 'application/json', 'x-app-token': token() }, body: JSON.stringify(body) })
    const answer = await response.json()
    if (response.status === 403) stale()
    if (!response.ok) throw new Error(answer.error ?? `HTTP ${response.status}`)
    return answer
  }
}

export const post = createPost({
  token: () => document.querySelector('meta[name="app-token"]')?.getAttribute('content') ?? '',
  stale: () => location.reload(),
})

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
