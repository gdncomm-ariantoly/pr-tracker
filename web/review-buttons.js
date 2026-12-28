/** Web-only additions to the dashboard: review buttons on every PR card, and their setting. */
import { post } from './chrome-shim.js'

const chrome = /** @type {any} */ (globalThis).chrome

function report(/** @type {unknown} */ error) {
  const banner = document.getElementById('error')
  if (!banner) return
  banner.hidden = false
  banner.textContent = `Review not started: ${error instanceof Error ? error.message : String(error)}`
}

/** @param {string} label @param {() => Promise<void>} run */
function button(label, run) {
  const el = document.createElement('button')
  el.type = 'button'
  el.textContent = label
  el.addEventListener('click', (event) => {
    event.preventDefault() // the card's summary would fold
    event.stopPropagation()
    el.disabled = true
    void run().catch(report).finally(() => setTimeout(() => (el.disabled = false), 2000))
  })
  return el
}

function decorate() {
  for (const card of document.querySelectorAll('article.pr:not([data-review])')) {
    const link = /** @type {HTMLAnchorElement | null} */ (card.querySelector('a.title'))
    const match = /github\.com\/([^/]+\/[^/]+)\/pull\/(\d+)/.exec(link?.href ?? '')
    if (!match) continue
    card.setAttribute('data-review', '')
    const body = { repo: match[1], number: Number(match[2]) }
    const row = document.createElement('div')
    row.className = 'meta review-actions'
    row.append(
      button('Review in Terminal', async () => void (await post('/api/review/terminal', body))),
      button('Open in Claude app', async () => {
        location.href = (await post('/api/review/link', body)).href
      }),
    )
    card.querySelector('.pr-head')?.append(row)
  }
}

async function addSetting() {
  const after = document.getElementById('minutes')?.closest('label')
  if (!after) return
  const label = document.createElement('label')
  label.textContent = 'Review command'
  const input = document.createElement('input')
  input.type = 'text'
  input.placeholder = '/growth-review:code-review {url}'
  const hint = document.createElement('small')
  hint.className = 'muted'
  hint.textContent = 'What the review buttons send to Claude. {url} is the PR. Saved as you type.'
  label.append(input, hint)
  after.after(label)
  input.value = (await chrome.storage.local.get('reviewCommand')).reviewCommand ?? ''
  input.addEventListener('change', () => void chrome.storage.local.set({ reviewCommand: input.value.trim() }))
  const note = document.getElementById('token')?.parentElement?.querySelector('small')
  if (note) note.textContent = note.textContent?.replace(/Stored only in this browser.*$/, 'Stored on this Mac in ~/.pr-tracker-web (or the Keychain).') ?? ''
}

new MutationObserver(decorate).observe(document.body, { childList: true, subtree: true })
decorate()
void addSetting()
