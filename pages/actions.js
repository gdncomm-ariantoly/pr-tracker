/** One click starts a Claude session through the helper: in Terminal, or pre-filled in the desktop app (a setting). */
import { NATIVE_HOST } from '../lib/sessions.js'

/** Ask the Claude Code helper; throws with something the user can act on. @param {Record<string, unknown>} request */
export async function helper(request) {
  const allowed = await chrome.permissions.contains({ permissions: ['nativeMessaging'] })
  if (!allowed || !chrome.runtime.sendNativeMessage) throw new Error('connect the Claude Code helper in Settings first')
  const answer = await chrome.runtime.sendNativeMessage(NATIVE_HOST, request)
  if (answer?.ok) return answer
  throw new Error(answer?.error === 'unknown request' ? 'the helper is out of date: re-run its install command from Settings' : (answer?.error ?? 'the helper gave no answer'))
}

/** @param {Record<string, unknown>} body */
export async function startClaude(body) {
  const { claudeTarget, reviewCommand, snapshot } = /** @type {any} */ (await chrome.storage.local.get(['claudeTarget', 'reviewCommand', 'snapshot']))
  const prs = [...(snapshot?.mine ?? []), ...(snapshot?.toReview ?? [])].map((p) => ({ repo: p.repo, number: p.number, headRefName: p.headRefName, title: p.title }))
  const answer = await helper({ type: 'claude', ...body, target: claudeTarget === 'app' ? 'app' : 'terminal', command: reviewCommand, prs })
  if (answer.href) location.href = answer.href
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
