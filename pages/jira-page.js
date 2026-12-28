/** The Jira table. Ticket text goes in through textContent only. */
import { actionButton } from './actions.js'
import { paintDashboard } from './jira-dashboard.js'
import { fetchTickets } from '../lib/jira.js'
import { linkedPRs } from '../lib/jira-links.js'
import { loadSnapshot } from '../lib/store.js'
import { jiraCredentials } from './jira-store.js'

/** @typedef {import('../lib/jira.js').Ticket} Ticket */

const COLUMNS = /** @type {[keyof Ticket | 'prs', string][]} */ ([
  ['key', 'Key'], ['summary', 'Summary'], ['status', 'Status'], ['type', 'Type'], ['priority', 'Priority'], ['points', 'Points'],
  ['sprint', 'Sprint'], ['assignee', 'Assignee'], ['fixVersions', 'Fix version'], ['prs', 'Linked PRs'], ['updated', 'Updated'],
])
const $ = (/** @type {string} */ id) => /** @type {HTMLElement} */ (document.getElementById(id))
const filter = /** @type {HTMLInputElement} */ ($('filter'))

/** @type {Ticket[]} */
let tickets = []
/** @type {any[]} */
let prs = []
let sort = { col: /** @type {string} */ ('updated'), dir: -1 }
let view = ['list', 'dashboard'].includes(localStorage.getItem('jira-view') ?? '') ? String(localStorage.getItem('jira-view')) : 'board'

const value = (/** @type {Ticket} */ t, /** @type {string} */ col) =>
  col === 'prs' ? linkedPRs(t.key, prs).map((p) => `${p.repo.split('/')[1]}#${p.number}`).join(', ') : [/** @type {any} */ (t)[col] ?? ''].flat().join(', ')

/** @param {string} href @param {string} text */
function anchor(href, text) {
  const a = document.createElement('a')
  a.href = href
  a.textContent = text
  a.target = '_blank'
  a.rel = 'noopener'
  return a
}

/** @param {string} tag @param {string} className @param {string} [text] */
function el(tag, className, text) {
  const node = document.createElement(tag)
  node.className = className
  if (text !== undefined) node.textContent = text
  return node
}

const typeIcon = (/** @type {string} */ type) => {
  const icon = el('span', `type ${type.toLowerCase().replace(/[^a-z]+/g, '-')}`, type.slice(0, 1).toUpperCase())
  icon.title = type
  return icon
}

/** Jira's arrows. @param {string} priority */
function priorityIcon(priority) {
  const [tone, arrow] = /^(highest|blocker|critical)$/i.test(priority) ? ['high', '⇈'] : /^high$/i.test(priority) ? ['high', '↑'] : /^low(est)?$/i.test(priority) ? ['low', '↓'] : ['medium', '=']
  const icon = el('span', `prio ${tone}`, priority ? arrow : '')
  icon.title = priority
  return icon
}

const lozenge = (/** @type {Ticket} */ t) => el('span', `pill ${t.category === 'done' ? 'done' : t.category === 'indeterminate' ? 'doing' : ''}`.trim(), t.status)

const prLinks = (/** @type {Ticket} */ t) => linkedPRs(t.key, prs).map((p) => anchor(p.url, `${p.repo.split('/')[1]}#${p.number}`))

function fail(/** @type {unknown} */ error) {
  $('error').hidden = false
  $('error').textContent = error instanceof Error ? error.message : String(error)
}

const assess = (/** @type {Ticket} */ t) => actionButton('Assess', { action: 'assess', key: t.key }, fail)

/** Loaded the first time the dashboard is shown. @type {Ticket[] | null} */
let inSprints = null
async function dashboard() {
  if (!inSprints) {
    $('dashboard').textContent = 'Loading…'
    inSprints = await fetchTickets({ ...(await jiraCredentials()), scope: 'sprints' })
  }
  paintDashboard($('dashboard'), inSprints ?? [])
}

/** @param {Ticket} t */
function card(t) {
  const node = el('article', 'issue')
  node.append(el('p', '', t.summary))
  if (t.sprint) node.append(el('span', 'tag', t.sprint))
  const foot = el('div', 'foot')
  const key = anchor(t.url, t.key)
  key.className = 'key'
  foot.append(typeIcon(t.type), key, priorityIcon(t.priority), ...prLinks(t), el('span', 'spacer'))
  if (t.points !== null) foot.append(el('span', 'points', String(t.points)))
  if (t.assignee) {
    const who = el('span', 'who', t.assignee.split(/\s+/).map((w) => w[0]).slice(0, 2).join('').toUpperCase())
    who.title = t.assignee
    foot.append(who)
  }
  node.append(foot, assess(t))
  return node
}

/** One column per status, in Jira's order: to do, in progress, done. @param {Ticket[]} shown */
function paintBoard(shown) {
  const order = ['new', 'indeterminate', 'done']
  const statuses = [...new Map(shown.map((t) => [t.status, t.category]))].sort((a, b) => order.indexOf(a[1]) - order.indexOf(b[1]) || a[0].localeCompare(b[0]))
  $('board').replaceChildren(
    ...statuses.map(([status]) => {
      const mine = shown.filter((t) => t.status === status)
      const column = el('section', 'column')
      column.append(el('h2', '', `${status} ${mine.length}`), ...mine.map(card))
      return column
    }),
  )
}

function paint() {
  const needle = filter.value.trim().toLowerCase()
  const shown = tickets
    .filter((t) => !needle || COLUMNS.some(([col]) => value(t, col).toLowerCase().includes(needle)))
    .sort((a, b) => sort.dir * value(a, sort.col).localeCompare(value(b, sort.col), undefined, { numeric: true }))
  $('count').textContent = `${shown.length} of ${tickets.length}`
  for (const btn of document.querySelectorAll('[data-view]')) btn.setAttribute('aria-pressed', String(btn.getAttribute('data-view') === view))
  $('board').hidden = view !== 'board'
  $('dashboard').hidden = view !== 'dashboard'
  if (view === 'dashboard') void dashboard().catch(fail)
  $('list').hidden = view !== 'list'
  paintBoard(shown)
  $('rows').replaceChildren(
    ...shown.map((t) => {
      const row = document.createElement('tr')
      for (const [col] of COLUMNS) {
        const cell = row.insertCell()
        cell.className = col === 'summary' ? 'summary' : col === 'key' || col === 'updated' ? 'nowrap' : ''
        if (col === 'key') cell.append(typeIcon(t.type), anchor(t.url, t.key))
        else if (col === 'prs') prLinks(t).forEach((a, i) => cell.append(i ? ', ' : '', a))
        else if (col === 'status') cell.append(lozenge(t))
        else if (col === 'priority') cell.append(priorityIcon(t.priority), ` ${t.priority}`)
        else cell.textContent = col === 'updated' ? t.updated.slice(0, 10) : value(t, col)
      }
      row.insertCell().append(assess(t))
      return row
    }),
  )
}

for (const btn of document.querySelectorAll('[data-view]')) {
  btn.addEventListener('click', () => {
    view = btn.getAttribute('data-view') ?? 'board'
    localStorage.setItem('jira-view', view)
    paint()
  })
}

$('head').append(
  ...COLUMNS.map(([col, label]) => {
    const th = document.createElement('th')
    const btn = document.createElement('button')
    btn.type = 'button'
    btn.textContent = label
    btn.addEventListener('click', () => {
      sort = { col, dir: sort.col === col ? -sort.dir : 1 }
      paint()
    })
    th.append(btn)
    return th
  }),
)

$('head').append(document.createElement('th'))

async function load() {
  const button = /** @type {HTMLButtonElement} */ ($('refresh'))
  button.disabled = true
  inSprints = null
  $('count').textContent = 'Loading…'
  $('error').hidden = true
  try {
    const snapshot = await loadSnapshot()
    prs = [...(snapshot?.mine ?? []), ...(snapshot?.toReview ?? [])]
    tickets = await fetchTickets(await jiraCredentials())
    paint()
  } catch (error) {
    $('count').textContent = ''
    $('error').hidden = false
    $('error').textContent = error instanceof Error ? error.message : String(error)
  } finally {
    button.disabled = false
  }
}

filter.addEventListener('input', paint)
$('refresh').addEventListener('click', () => void load())
void load()
