/** Jira address, email and API token: storage key `jira`; the token goes to the Keychain when Settings says so. */
import { JIRA_HOST } from '../lib/jira.js'
import { KEYCHAIN_REF, loadSettings } from '../lib/store.js'
import { secrets } from '../platform.js'

/** The permission origin for an address, or null if it is not a Jira Cloud site. @param {string} url */
export function jiraOrigin(url) {
  const base = url.replace(/\/+$/, '')
  return JIRA_HOST.test(base) ? base : null
}

/** @returns {Promise<{url: string, user: string, token: string}>} */
export async function loadJira() {
  const { jira } = /** @type {any} */ (await chrome.storage.local.get('jira'))
  return { url: jira?.url ?? '', user: jira?.user ?? '', token: jira?.token ?? '' }
}

/** An empty token keeps the saved one. @param {{url: string, user: string, token: string}} next */
export async function saveJira(next) {
  let token = next.token || (await loadJira()).token
  if (next.token && (await loadSettings()).keychain) {
    await secrets.set('jira', next.token)
    token = KEYCHAIN_REF
  }
  await chrome.storage.local.set({ jira: { url: next.url, user: next.user, token } })
}

/** With the token read back from the Keychain if that is where it lives. */
export async function jiraCredentials() {
  const jira = await loadJira()
  return { ...jira, token: jira.token === KEYCHAIN_REF ? await secrets.get('jira') : jira.token }
}
