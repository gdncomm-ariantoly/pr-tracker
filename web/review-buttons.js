/** Web-only additions to the dashboard: review buttons on every PR card, and their setting. */
import { actionButton } from './actions.js'

const chrome = /** @type {any} */ (globalThis).chrome

function report(/** @type {unknown} */ error) {
  const banner = document.getElementById('error')
  if (!banner) return
  banner.hidden = false
  banner.textContent = `Claude session not started: ${error instanceof Error ? error.message : String(error)}`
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
    row.append(actionButton('Code review', body, report))
    // Fixing comments is for my own PRs.
    if (document.getElementById('tab-mine')?.getAttribute('aria-selected') === 'true') row.append(actionButton('Check comments', { ...body, action: 'comments' }, report))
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
  hint.textContent = 'What Code review sends to Claude. {url} is the PR. Saved as you type.'
  label.append(input, hint)
  after.after(label)
  input.value = (await chrome.storage.local.get('reviewCommand')).reviewCommand ?? ''
  input.addEventListener('change', () => void chrome.storage.local.set({ reviewCommand: input.value.trim() }))
  const where = document.createElement('label')
  where.textContent = 'Claude buttons open in'
  const target = document.createElement('select')
  target.id = 'claude-target'
  target.append(new Option('Terminal (starts at once)', 'terminal'), new Option('Claude app (pre-filled, you press Enter)', 'app'))
  where.append(target)
  label.after(where)
  target.value = (await chrome.storage.local.get('claudeTarget')).claudeTarget ?? 'terminal'
  target.addEventListener('change', () => void chrome.storage.local.set({ claudeTarget: target.value }))
  const note = document.getElementById('token')?.parentElement?.querySelector('small')
  if (note) note.textContent = note.textContent?.replace(/Stored only in this browser.*$/, 'Stored on this Mac in ~/.pr-tracker-web (or the Keychain).') ?? ''
}

new MutationObserver(decorate).observe(document.body, { childList: true, subtree: true })
decorate()
void addSetting()
