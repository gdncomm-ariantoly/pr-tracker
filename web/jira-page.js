/** The Jira table. Ticket text goes in through textContent only. */
import { post } from './chrome-shim.js'
import { linkedPRs } from './jira-links.js'

/** @typedef {import('./jira.mjs').Ticket} Ticket */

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

/** @param {'status' | 'priority'} col @param {string} text */
function pill(col, text) {
  const el = document.createElement('span')
  const tone =
    col === 'priority'
      ? /^(highest|high|blocker|critical)$/i.test(text) ? 'high' : /^medium$/i.test(text) ? 'medium' : ''
      : /progress|review|test|qa|uat/i.test(text) ? 'doing' : /done|ready|approved/i.test(text) ? 'done' : ''
  el.className = `pill ${tone}`.trim()
  el.textContent = text
  return el
}

function paint() {
  const needle = filter.value.trim().toLowerCase()
  const shown = tickets
    .filter((t) => !needle || COLUMNS.some(([col]) => value(t, col).toLowerCase().includes(needle)))
    .sort((a, b) => sort.dir * value(a, sort.col).localeCompare(value(b, sort.col), undefined, { numeric: true }))
  $('count').textContent = `${shown.length} of ${tickets.length}`
  $('rows').replaceChildren(
    ...shown.map((t) => {
      const row = document.createElement('tr')
      for (const [col] of COLUMNS) {
        const cell = row.insertCell()
        cell.className = col === 'summary' ? 'summary' : col === 'key' || col === 'updated' ? 'nowrap' : ''
        if (col === 'key') cell.append(anchor(t.url, t.key))
        else if (col === 'prs') linkedPRs(t.key, prs).forEach((p, i) => cell.append(i ? ', ' : '', anchor(p.url, `${p.repo.split('/')[1]}#${p.number}`)))
        else if ((col === 'status' || col === 'priority') && t[col]) cell.append(pill(col, t[col]))
        else cell.textContent = col === 'updated' ? t.updated.slice(0, 10) : value(t, col)
      }
      return row
    }),
  )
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

async function load() {
  const button = /** @type {HTMLButtonElement} */ ($('refresh'))
  button.disabled = true
  $('count').textContent = 'Loading…'
  $('error').hidden = true
  try {
    const { snapshot } = await post('/api/storage/get', { keys: 'snapshot' })
    prs = [...(snapshot?.mine ?? []), ...(snapshot?.toReview ?? [])]
    tickets = await post('/api/jira', {})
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
