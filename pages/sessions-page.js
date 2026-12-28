/** The session table. Titles come from transcripts: textContent only. */
import { resumeCommand } from '../lib/sessions.js'
import { helper } from './actions.js'

const $ = (/** @type {string} */ id) => /** @type {HTMLElement} */ (document.getElementById(id))
const filter = /** @type {HTMLInputElement} */ ($('filter'))
/** @type {ReturnType<import('../native/sessions.mjs').listSessions>} */
let sessions = []
let showArchived = false

function fail(/** @type {unknown} */ error) {
  $('error').hidden = false
  $('error').textContent = error instanceof Error ? error.message : String(error)
}

/** @param {string} label @param {() => Promise<unknown>} run */
function button(label, run) {
  const el = document.createElement('button')
  el.type = 'button'
  el.textContent = label
  el.addEventListener('click', () => {
    $('error').hidden = true
    void run().catch(fail)
  })
  return el
}

function paint() {
  const needle = filter.value.trim().toLowerCase()
  const shown = sessions.filter((s) => !needle || `${s.title} ${s.cwd} ${s.prs.join(' ')}`.toLowerCase().includes(needle))
  $('count').textContent = `${shown.length} of ${sessions.length}`
  const rows = (/** @type {typeof sessions} */ list) =>
    list.map((s) => {
      const row = document.createElement('tr')
      const title = row.insertCell()
      title.className = 'summary'
      title.textContent = s.title || s.sessionId
      const folder = row.insertCell()
      folder.textContent = s.cwd.split('/').pop() ?? ''
      folder.title = s.cwd
      const prs = row.insertCell()
      s.prs.slice(0, 5).forEach((key, i) => {
        const [repo, number] = key.split('#')
        const a = document.createElement('a')
        a.href = `https://github.com/${repo}/pull/${number}`
        a.target = '_blank'
        a.rel = 'noopener'
        a.textContent = `${repo?.split('/')[1]}#${number}`
        prs.append(i ? ', ' : '', a)
      })
      const when = row.insertCell()
      when.className = 'nowrap'
      when.textContent = s.lastAt ? new Date(s.lastAt).toLocaleString() : ''
      const actions = row.insertCell()
      actions.className = 'nowrap'
      actions.append(
        button('Resume in Terminal', () => helper({ type: 'resume', sessionId: s.sessionId })),
        ' ',
        button('Copy command', () => navigator.clipboard.writeText(resumeCommand(s.sessionId, s.cwd))),
      )
      return row
    })

  const active = shown.filter((s) => !s.archived)
  const archived = shown.filter((s) => s.archived)
  const group = document.createElement('tr')
  group.className = 'group-row'
  const cell = group.insertCell()
  cell.colSpan = 5
  // A filter opens the group: a match hidden in it would look like no match.
  const open = showArchived || !!needle
  const toggle = button(`${open ? '▾' : '▸'} Archived (${archived.length})`, async () => {
    showArchived = !showArchived
    paint()
  })
  toggle.setAttribute('aria-expanded', String(open))
  cell.append(toggle)
  $('rows').replaceChildren(...rows(active), ...(archived.length ? [group, ...(open ? rows(archived) : [])] : []))
}

async function load() {
  $('count').textContent = 'Loading…'
  $('error').hidden = true
  try {
    sessions = (await helper({ type: 'sessions-list' })).sessions
    paint()
  } catch (error) {
    $('count').textContent = ''
    fail(error)
  }
}

filter.addEventListener('input', paint)
$('refresh').addEventListener('click', () => void load())
void load()
