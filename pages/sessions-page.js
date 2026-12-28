/** The session table. Titles come from transcripts: textContent only. */
import { resumeCommand } from '../lib/sessions.js'
import { helper } from './actions.js'

const $ = (/** @type {string} */ id) => /** @type {HTMLElement} */ (document.getElementById(id))
const filter = /** @type {HTMLInputElement} */ ($('filter'))
/** @type {ReturnType<import('../native/sessions.mjs').listSessions>} */
let sessions = []

/** Archived here only: the Claude app's own records are not touched. Storage key `archivedSessions`. */
async function archived() {
  return /** @type {string[]} */ ((await chrome.storage.local.get('archivedSessions')).archivedSessions ?? [])
}

/** @param {string[]} ids */
async function setArchived(ids) {
  await chrome.storage.local.set({ archivedSessions: ids.slice(-1000) })
  await load()
}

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
  $('count').textContent = `${shown.length} of the ${sessions.length} newest open sessions`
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
        ' ',
        button('Archive', async () => setArchived([...(await archived()), s.sessionId])),
      )
      return row
    })

  $('rows').replaceChildren(...rows(shown))
}

async function load() {
  $('count').textContent = 'Loading…'
  $('error').hidden = true
  try {
    const hidden = await archived()
    $('restore').hidden = !hidden.length
    $('restore').textContent = `Restore archived (${hidden.length})`
    sessions = (await helper({ type: 'sessions-list', hidden })).sessions
    paint()
  } catch (error) {
    $('count').textContent = ''
    fail(error)
  }
}

filter.addEventListener('input', paint)
$('restore').addEventListener('click', () => void setArchived([]).catch(fail))
$('refresh').addEventListener('click', () => void load())
void load()
