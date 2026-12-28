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
  const menu = document.createElement('div')
  menu.className = 'menu'
  menu.append(...links)
  nav.append(brand, menu)
  document.body.prepend(nav)

  const click = (/** @type {string} */ id) => document.getElementById(id)?.click()
  const selected = () => document.querySelector('[role=tab][aria-selected=true]')?.id.replace('tab-', '') ?? ''
  const mark = () => {
    const settings = document.querySelector('#settings-dialog[open]')
    const active = settings ? 'settings' : activeItem(location.pathname, selected())
    for (const a of links) a.toggleAttribute('aria-current', a.dataset.nav === active)
    const signals = document.getElementById('tab-signals')
    if (signals) links[1].hidden = signals.hidden
  }
  /** Act on #pr / #orgsignals / #settings, then clear it so the same link works again. */
  const route = () => {
    const target = location.hash.slice(1)
    if (!target || location.pathname !== APP) return
    if (target !== 'settings') dialog?.close()
    if (target === 'orgsignals') click('tab-signals')
    if (target === 'pr' && selected() === 'signals') click('tab-toReview')
    if (target === 'settings' && !document.querySelector('#settings-dialog[open]')) click('toggle-settings')
    history.replaceState(null, '', APP)
    mark()
  }
  // Settings is a page here: the extension's pop-up is opened in place instead,
  // whoever asks for it (the menu, first run, the Jenkins banner).
  const dialog = /** @type {HTMLDialogElement | null} */ (document.getElementById('settings-dialog'))
  if (dialog) {
    const modal = dialog.matches(':modal')
    if (modal) dialog.close()
    dialog.classList.add('as-page')
    dialog.showModal = () => {
      dialog.show()
      document.body.classList.add('view-settings')
      mark()
    }
    dialog.addEventListener('close', () => {
      document.body.classList.remove('view-settings')
      mark()
    })
    // The pop-up closes on a click outside its form; a page must not.
    dialog.addEventListener('click', (event) => event.target === dialog && event.stopImmediatePropagation(), { capture: true })
    if (modal) dialog.showModal()
  }
  addEventListener('hashchange', route)
  const tabs = document.querySelector('[role=tablist]')
  if (tabs) new MutationObserver(mark).observe(tabs, { subtree: true, attributes: true })
  route()
  mark()
}

if (typeof document !== 'undefined') start()
