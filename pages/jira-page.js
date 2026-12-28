/** Jira board, backlog list and dashboard. Ticket text goes in through textContent only. */
import { actionButton } from './actions.js'
import { paintDashboard } from './jira-dashboard.js'
import { fetchTickets } from '../lib/jira.js'
import { linkedPRs } from '../lib/jira-links.mjs'
import { backlogGroups } from '../lib/stats.js'
import { loadSnapshot } from '../lib/store.js'
import { wireJiraForm } from './jira-form.js'
import { jiraCredentials, loadJira } from './jira-store.js'

/** @typedef {import('../lib/jira.js').Ticket} Ticket */

/** What the filter searches. */
const COLUMNS = /** @type {const} */ (['key', 'summary', 'status', 'type', 'priority', 'sprint', 'assignee', 'fixVersions', 'labels', 'completion', 'prs'])
const $ = (/** @type {string} */ id) => /** @type {HTMLElement} */ (document.getElementById(id))
const filter = /** @type {HTMLInputElement} */ ($('filter'))

/** @type {Ticket[]} */
let tickets = []
/** @type {any[]} */
let prs = []
/** Sprint sections folded by hand. */
const folded = new Set()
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

/** Jira's own icon for the issue type; a coloured letter if it cannot load. @param {Ticket} t */
function typeIcon(t) {
  const letter = el('span', `type ${t.type.toLowerCase().replace(/[^a-z]+/g, '-')}`, t.type.slice(0, 1).toUpperCase())
  letter.title = t.type
  if (!t.typeIcon) return letter
  const image = document.createElement('img')
  image.className = 'type-image'
  image.src = t.typeIcon
  image.alt = t.type
  image.title = t.type
  image.referrerPolicy = 'no-referrer'
  image.addEventListener('error', () => image.replaceWith(letter))
  return image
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
  if (/Settings/.test($('error').textContent ?? '')) {
    const link = anchor('app.html#settings', 'Open Settings')
    link.target = '_self'
    $('error').append(' · ', link)
  }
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
  foot.append(typeIcon(t), key, priorityIcon(t.priority), ...prLinks(t), el('span', 'spacer'))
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
  const shown = tickets.filter((t) => !needle || COLUMNS.some((col) => value(t, col).toLowerCase().includes(needle)))
  $('count').textContent = `${shown.length} of ${tickets.length}`
  for (const btn of document.querySelectorAll('[data-view]')) btn.setAttribute('aria-pressed', String(btn.getAttribute('data-view') === view))
  $('board').hidden = view !== 'board'
  $('dashboard').hidden = view !== 'dashboard'
  if (view === 'dashboard') void dashboard().catch(fail)
  $('list').hidden = view !== 'list'
  paintBoard(shown)
  paintBacklog(shown)
}

const SHOWN_LABELS = 2

/** The first labels; the rest fold behind "+N". @param {string[]} labels @param {(className: string, name: string, text: string) => HTMLElement} tag */
function labelChips(labels, tag) {
  const chips = labels.map((l) => tag('version label', 'Label', l))
  const extra = chips.slice(SHOWN_LABELS)
  if (!extra.length) return chips
  for (const chip of extra) chip.hidden = true
  const more = document.createElement('button')
  more.type = 'button'
  more.className = 'more-labels'
  more.textContent = `+${extra.length}`
  more.title = labels.slice(SHOWN_LABELS).join(', ')
  more.setAttribute('aria-expanded', 'false')
  more.addEventListener('click', () => {
    const open = more.getAttribute('aria-expanded') !== 'true'
    for (const chip of extra) chip.hidden = !open
    more.setAttribute('aria-expanded', String(open))
    more.textContent = open ? 'less' : `+${extra.length}`
  })
  return [...chips, more]
}

/** @param {Ticket} t */
function row(t) {
  const node = el('li', 'row')
  const key = anchor(t.url, t.key)
  key.className = 'key'
  const who = el('span', 'who', t.assignee.split(/\s+/).map((w) => w[0]).slice(0, 2).join('').toUpperCase())
  who.title = t.assignee
  const tag = (/** @type {string} */ className, /** @type {string} */ name, /** @type {string} */ text) => {
    const chip = el('span', className, text)
    chip.title = `${name}: ${text}`
    return chip
  }
  const fields = [tag('version type-name', 'Type', t.type), ...labelChips(t.labels, tag), ...(t.completion ? [tag('version done-when', 'Completion criteria', t.completion)] : [])]
  node.append(typeIcon(t), key, el('span', 'title', t.summary), ...fields, ...prLinks(t), ...[t.fixVersions].flat().filter(Boolean).map((v) => el('span', 'version', String(v))), lozenge(t), el('span', 'points', t.points === null ? '-' : String(t.points)), priorityIcon(t.priority), who, assess(t))
  return node
}

/** @param {Ticket[]} shown */
function paintBacklog(shown) {
  $('list').replaceChildren(
    ...backlogGroups(shown).map((group) => {
      const section = document.createElement('details')
      section.className = 'sprint-box'
      section.open = !folded.has(group.name)
      section.addEventListener('toggle', () => (section.open ? folded.delete(group.name) : folded.add(group.name)))
      const head = document.createElement('summary')
      head.append(el('strong', '', group.name), el('span', 'muted', `${group.tickets.length} issues`), el('span', 'spacer'))
      if (group.state) head.append(el('span', `pill ${group.state === 'active' ? 'doing' : ''}`.trim(), group.state === 'future' ? 'upcoming' : group.state))
      head.append(el('span', 'points', String(group.points)))
      const rows = el('ul', 'rows')
      rows.append(...group.tickets.map(row))
      section.append(head, rows)
      return section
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
    fail(error)
  } finally {
    button.disabled = false
  }
}

async function setup() {
  const jira = await loadJira()
  if (jira.url && jira.user && jira.token) return load()
  $('jira-setup').hidden = false
  await wireJiraForm(() => {
    $('jira-setup').hidden = true
    void load()
  })
}

void setup()
filter.addEventListener('input', paint)
$('refresh').addEventListener('click', () => void load())
