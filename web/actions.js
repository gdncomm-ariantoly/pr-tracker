/** One click starts a Claude session, in Terminal or pre-filled in the desktop app (a setting). */
import { post } from './chrome-shim.js'

const chrome = /** @type {any} */ (globalThis).chrome

/** @param {Record<string, unknown>} body */
export async function startClaude(body) {
  const { claudeTarget } = await chrome.storage.local.get('claudeTarget')
  if (claudeTarget === 'app') location.href = (await post('/api/review/link', body)).href
  else await post('/api/review/terminal', body)
}

/** @param {string} label @param {Record<string, unknown>} body @param {(error: unknown) => void} report */
export function actionButton(label, body, report) {
  const el = document.createElement('button')
  el.type = 'button'
  el.textContent = label
  el.addEventListener('click', (event) => {
    event.preventDefault() // inside a card's summary this would fold it
    event.stopPropagation()
    el.disabled = true
    void startClaude(body).catch(report).finally(() => setTimeout(() => (el.disabled = false), 2000))
  })
  return el
}
