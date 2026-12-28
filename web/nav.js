/** The side menu, on every page. PR and OrgSignals are views of the dashboard page. */

const APP = '/pages/app.html'
const ITEMS = /** @type {const} */ ([
  ['pr', 'PR', `${APP}#pr`],
  ['orgsignals', 'OrgSignals', `${APP}#orgsignals`],
  ['jira', 'Jira', '/web/jira.html'],
  ['sessions', 'Claude Sessions', '/web/sessions.html'],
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
  logo.src = '/web/logo.svg'
  logo.alt = ''
  brand.append(logo, 'My Dashboard')
  const links = ITEMS.map(([id, label, href]) => {
    const a = document.createElement('a')
    a.href = href
    a.textContent = label
    a.dataset.nav = id
    return a
  })
  nav.append(brand, ...links)
  document.body.prepend(nav)

  const click = (/** @type {string} */ id) => document.getElementById(id)?.click()
  const selected = () => document.querySelector('[role=tab][aria-selected=true]')?.id.replace('tab-', '') ?? ''
  const mark = () => {
    const active = activeItem(location.pathname, selected())
    for (const a of links) a.toggleAttribute('aria-current', a.dataset.nav === active)
    const signals = document.getElementById('tab-signals')
    if (signals) links[1].hidden = signals.hidden
  }
  /** Act on #pr / #orgsignals / #settings, then clear it so the same link works again. */
  const route = () => {
    const target = location.hash.slice(1)
    if (!target || location.pathname !== APP) return
    if (target === 'orgsignals') click('tab-signals')
    if (target === 'pr' && selected() === 'signals') click('tab-toReview')
    if (target === 'settings' && !document.querySelector('#settings-dialog[open]')) click('toggle-settings')
    history.replaceState(null, '', APP)
    mark()
  }
  addEventListener('hashchange', route)
  const tabs = document.querySelector('[role=tablist]')
  if (tabs) new MutationObserver(mark).observe(tabs, { subtree: true, attributes: true })
  route()
  mark()
}

if (typeof document !== 'undefined') start()
