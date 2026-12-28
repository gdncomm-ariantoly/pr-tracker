/**
 * What the extension's service worker does, run by one open tab: the refresh
 * timer, the Updates panel entries and desktop notifications.
 */
import { addEvents } from '../lib/inbox.js'
import { diffSnapshots } from '../lib/notify.js'
import { refresh as fullRefresh } from '../lib/refresh.js'
import { loadInbox, loadSettings, saveInbox } from '../lib/store.js'
import { claudeCode, hostAllowed, localSessions, secrets } from '../platform.js'

const MAX_SEPARATE = 4

/**
 * @param {{
 *   chrome: any,
 *   locks: {request: (name: string, run: () => Promise<void>) => Promise<unknown>},
 *   notify: (title: string, body: string, url: string | null, tag?: string) => void,
 *   refresh: () => Promise<unknown>,
 *   diff?: typeof diffSnapshots,
 *   every?: (run: () => void, ms: number) => () => void,
 * }} deps
 */
export function startBackground({ chrome, locks, notify, refresh, diff = diffSnapshots, every = (run, ms) => { const id = setInterval(run, ms); return () => clearInterval(id) } }) {
  const area = chrome.storage.local
  // Holding the lock for the tab's life makes exactly one tab do this.
  void locks.request('pr-tracker-background', async () => {
    let stop = () => {}
    let writes = Promise.resolve()

    async function schedule() {
      const { refreshMinutes, token } = await loadSettings(area)
      stop()
      stop = refreshMinutes > 0 && token ? every(() => void refresh().catch(() => {}), refreshMinutes * 60_000) : () => {}
    }

    /** @param {any} prev @param {any} next */
    async function record(prev, next) {
      const events = diff(prev, next)
      if (!events.length) return
      await saveInbox(addEvents(await loadInbox(area), events), area)
      if (!(await loadSettings(area)).notify) return
      if (events.length > MAX_SEPARATE) notify(`${events.length} PR updates`, events.slice(0, 3).map((e) => e.title).join('\n'), null)
      else for (const e of events) notify(e.title, [e.context, e.message].filter(Boolean).join('\n'), e.url, e.key)
    }

    chrome.storage.onChanged.addListener((/** @type {any} */ changes) => {
      if (changes.snapshot) writes = writes.then(() => record(changes.snapshot.oldValue, changes.snapshot.newValue)).catch((error) => console.error('PR Tracker: could not record updates', error))
      if (changes.settings) void schedule()
    })
    await schedule()
    await new Promise(() => {})
  })
}

if (typeof document !== 'undefined') {
  const chrome = /** @type {any} */ (globalThis).chrome
  startBackground({
    chrome,
    locks: navigator.locks,
    notify: (title, body, url, tag) => {
      if (Notification.permission !== 'granted') return
      const shown = new Notification(title, { body, tag, icon: '/icons/icon-128.png' })
      shown.onclick = () => (url?.startsWith('https://github.com/') ? window.open(url, '_blank', 'noopener') : window.focus())
    },
    refresh: () => fullRefresh({ jenkinsAllowed: hostAllowed, localSessions, claudeCode, secrets }),
  })
  // Browsers only ask for notification permission after a click.
  addEventListener('click', () => void (Notification.permission === 'default' && Notification.requestPermission()), { once: true })
}
