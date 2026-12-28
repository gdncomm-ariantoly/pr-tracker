/**
 * Service worker: opens the dashboard tab (for the toolbar pop-up and
 * notifications), refreshes on an alarm, keeps the
 * badge showing how many PRs are waiting for my review. Not persistent — every
 * listener is registered synchronously at top level, all state is in storage.
 */

import { addEvents } from './lib/inbox.js'
import { diffSnapshots } from './lib/notify.js'
import { badgeFor, refresh } from './lib/refresh.js'
import { loadInbox, loadSettings, loadSnapshot, saveInbox, saveSettings } from './lib/store.js'
import { claudeCode, hostAllowed, localSessions, secrets } from './platform.js'

const ALARM = 'refresh'
const APP = 'app' // notification-id prefix meaning "open the dashboard"
const MAX_SEPARATE = 4 // beyond this, one summary notification instead of a flood
/** Serialises inbox writes within this worker's lifetime (not state: nothing is lost if it restarts). */
let inboxWrites = Promise.resolve()

// The toolbar button opens pages/popup.html (manifest default_popup); it asks
// for these, since a pop-up closes as soon as it loses focus.
chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (sender.id !== chrome.runtime.id) return false
  if (message?.type === 'open-app') {
    void openApp().then(() => sendResponse({ ok: true }))
    return true
  }
  if (message?.type === 'refresh') {
    refresh({ jenkinsAllowed: hostAllowed, localSessions, claudeCode, secrets }).then(
      () => sendResponse({ ok: true }),
      (error) => sendResponse({ error: error instanceof Error ? error.message : String(error) }),
    )
    return true
  }
  return false
})

chrome.runtime.onInstalled.addListener(() => {
  void schedule()
  // Re-save settings in their current shape: drops an Anthropic API key
  // stored by versions that still had that option.
  void loadSettings().then(saveSettings)
})
chrome.runtime.onStartup.addListener(() => {
  void schedule()
})

chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === ALARM) {
    void refresh({ jenkinsAllowed: hostAllowed, localSessions, claudeCode, secrets }).catch(() => {})
  }
})

chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== 'local') return
  if (changes.snapshot) {
    void paintBadge()
    // Every snapshot write — page Refresh or alarm — passes through here with
    // both versions, so this is the one place updates are detected.
    void notifyUpdates(changes.snapshot.oldValue, changes.snapshot.newValue)
  }
  if (changes.settings) void schedule()
})

chrome.notifications.onClicked.addListener((id) => {
  void chrome.notifications.clear(id)
  const url = id.slice(0, id.indexOf('|'))
  if (url === APP) void openApp()
  else if (url.startsWith('https://github.com/')) void chrome.tabs.create({ url })
})

/** @param {any} prev @param {any} next */
async function notifyUpdates(prev, next) {
  const events = diffSnapshots(prev, next)
  if (events.length === 0) return
  // The panel keeps every update; desktop notifications are the optional extra.
  // Writes are chained so two quick refreshes can't overwrite each other's events.
  inboxWrites = inboxWrites
    .then(async () => saveInbox(addEvents(await loadInbox(), events)))
    .catch((error) => console.error('PR Tracker: could not record updates', error)) // visible in the worker's console
  await inboxWrites
  if (!(await loadSettings()).notify) return
  const base = { type: /** @type {const} */ ('basic'), iconUrl: 'icons/icon-128.png' }
  if (events.length > MAX_SEPARATE) {
    await chrome.notifications.create(`${APP}|summary:${Date.now()}`, {
      ...base,
      title: `${events.length} PR updates`,
      contextMessage: 'Click to open My Dashboard',
      message: events.slice(0, 3).map((e) => e.title).join('\n') + (events.length > 3 ? '\n…' : ''),
    })
    return
  }
  for (const e of events) {
    const side = e.side === 'mine' ? 'My PR' : e.side === 'toReview' ? 'To review' : ''
    await chrome.notifications.create(`${e.url}|${e.key}`, { ...base, title: e.title, contextMessage: [side, e.context].filter(Boolean).join(' · '), message: e.message })
  }
}

async function schedule() {
  const { refreshMinutes, token } = await loadSettings()
  await chrome.alarms.clear(ALARM)
  if (refreshMinutes > 0 && token) await chrome.alarms.create(ALARM, { periodInMinutes: refreshMinutes, delayInMinutes: 0.1 })
  await paintBadge()
}

async function paintBadge() {
  await chrome.action.setBadgeBackgroundColor({ color: '#bf3989' })
  await chrome.action.setBadgeText({ text: badgeFor(await loadSnapshot()) })
}

/** Bring up the dashboard tab, or open one. */
async function openApp() {
  const url = chrome.runtime.getURL('pages/app.html')
  // tabs.query({url}) sees nothing without the "tabs" permission; our own pages are listed here without it.
  const [existing] = await chrome.runtime.getContexts({ contextTypes: [chrome.runtime.ContextType.TAB], documentUrls: [url] })
  if (existing && existing.tabId >= 0) {
    await chrome.tabs.update(existing.tabId, { active: true })
    if (existing.windowId >= 0) await chrome.windows.update(existing.windowId, { focused: true })
    return
  }
  await chrome.tabs.create({ url })
}
