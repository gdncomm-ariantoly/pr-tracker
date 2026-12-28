/** The Claude buttons on every PR card. */
import { actionButton } from './actions.js'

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

new MutationObserver(decorate).observe(document.body, { childList: true, subtree: true })
decorate()
