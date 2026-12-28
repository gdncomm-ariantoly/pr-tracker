/** The side menu, on every page. PR and OrgSignals are views of the dashboard page. */

const APP = '/pages/app.html' // absolute within the extension's own origin
const ITEMS = /** @type {const} */ ([
  ['pr', 'PR', `${APP}#pr`],
  ['orgsignals', 'OrgSignals', `${APP}#orgsignals`],
  ['jira', 'Jira', '/pages/jira.html'],
  ['sessions', 'Claude Sessions', '/pages/sessions.html'],
  ['settings', 'Settings', `${APP}#settings`],
])

/** @param {string} pathname @param {string} tab  the dashboard's selected tab */
export function activeItem(pathname, tab) {
  if (pathname.endsWith('/jira.html')) return 'jira'
  if (pathname.endsWith('/sessions.html')) return 'sessions'
  return tab === 'signals' ? 'orgsignals' : 'pr'
}

function start() {
  const nav = document.createElement('nav')
  nav.className = 'side'
  nav.setAttribute('aria-label', 'Main')
  const brand = document.createElement('div')
  brand.className = 'brand'
  const logo = document.createElement('img')
  logo.src = '../icons/icon-48.png'
  logo.alt = ''
  brand.append(logo, 'My Dashboard')
  const links = ITEMS.map(([id, label, href]) => {
    const a = document.createElement('a')
    a.href = href
    a.textContent = label
    a.dataset.nav = id
    return a
  })
  const menu = document.createElement('div')
  menu.className = 'menu'
  menu.append(...links)
  nav.append(brand, menu)
  try {
    const last = JSON.parse(localStorage.getItem('nav-signals') ?? '{}')
    if (last.label) links[1].textContent = last.label
    links[1].hidden = last.hidden === true
  } catch {
    // first visit
  }
  // Coming from another page: don't show the PR list on the way to Settings.
  if (location.hash === '#settings') document.body.classList.add('view-settings')
  // Likewise OrgSignals: nothing of the PR view until the dashboard has painted the scorecard.
  const wanted = location.hash === '#orgsignals' ? 'signals' : location.hash === '#settings' ? 'settings' : ''
  if (wanted === 'signals') document.body.classList.add('view-signals')
  document.body.prepend(nav)

  const click = (/** @type {string} */ id) => document.getElementById(id)?.click()
  const selected = () => document.querySelector('[role=tab][aria-selected=true]')?.id.replace('tab-', '') ?? ''
  const mark = () => {
    const settings = document.querySelector('#settings-dialog[open]')
    const active = settings || (wanted === 'settings' && !document.documentElement.dataset.ready) ? 'settings' : activeItem(location.pathname, document.documentElement.dataset.ready ? selected() : wanted || selected())
    for (const a of links) a.toggleAttribute('aria-current', a.dataset.nav === active)
    document.body.classList.toggle('view-signals', active === 'orgsignals')
    // Only the dashboard knows the score; other pages repeat what it last showed, so nothing moves.
    const signals = document.getElementById('tab-signals')
    if (!signals || !document.documentElement.dataset.ready) return
    links[1].hidden = signals.hidden
    const score = document.getElementById('n-signals')?.textContent ?? ''
    const label = score ? `OrgSignals ${score}` : 'OrgSignals'
    if (links[1].textContent !== label) links[1].textContent = label
    localStorage.setItem('nav-signals', JSON.stringify({ label, hidden: signals.hidden }))
  }
  /** Act on #pr / #orgsignals / #settings, then clear it so the same link works again. */
  const route = () => {
    const target = location.hash.slice(1)
    // Before the dashboard has painted, the tabs do not yet show what was open last time.
    if (!target || location.pathname !== APP || !document.documentElement.dataset.ready) return
    if (target !== 'settings') dialog?.close()
    if (target === 'orgsignals') click('tab-signals')
    if (target === 'pr' && selected() === 'signals') click('tab-toReview')
    if (target === 'settings' && !document.querySelector('#settings-dialog[open]')) click('toggle-settings')
    history.replaceState(null, '', APP)
    mark()
  }
  const dialog = /** @type {HTMLDialogElement | null} */ (document.getElementById('settings-dialog'))
  // Opened by the page itself too (first run, the Jenkins banner).
  if (dialog) new MutationObserver(mark).observe(dialog, { attributes: true, attributeFilter: ['open'] })
  addEventListener('hashchange', route)
  new MutationObserver(() => {
    route()
    mark()
  }).observe(document.documentElement, { attributes: true, attributeFilter: ['data-ready'] })
  const tabs = document.querySelector('[role=tablist]')
  if (tabs) new MutationObserver(mark).observe(tabs, { subtree: true, attributes: true, childList: true, characterData: true })
  route()
  mark()
}

if (typeof document !== 'undefined') start()
