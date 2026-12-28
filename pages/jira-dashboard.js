/** The statistics view: one sprint's totals and where they went. */
import { sprintList, summarizeSprint } from '../lib/stats.js'

const MEASURES = /** @type {const} */ ([['points', 'Story points'], ['count', 'Tickets'], ['hours', 'Estimated hours']])
const GROUPS = /** @type {const} */ ([['status', 'By status'], ['label', 'By label'], ['component', 'By component'], ['version', 'By version']])

/** @param {string} tag @param {string} className @param {string} [text] */
function el(tag, className, text) {
  const node = document.createElement(tag)
  node.className = className
  if (text !== undefined) node.textContent = text
  return node
}

/** @param {HTMLElement} root @param {import('../lib/jira.js').Ticket[]} tickets */
export function paintDashboard(root, tickets) {
  const sprints = sprintList(tickets)
  if (!sprints.length) return root.replaceChildren(el('p', 'muted', 'No tickets of yours in a sprint in the last year.'))
  const picked = sprints.find((s) => s.name === root.dataset.sprint)?.name ?? sprints[0]?.name ?? ''
  const measure = MEASURES.find(([id]) => id === root.dataset.measure)?.[0] ?? 'points'
  const { totals, groups } = summarizeSprint(tickets, picked)

  /** @param {string} label @param {'sprint' | 'measure'} key @param {[string, string][]} options @param {string} value */
  function select(label, key, options, value) {
    const wrap = el('label', 'muted', `${label} `)
    const input = document.createElement('select')
    input.append(...options.map(([id, text]) => new Option(text, id)))
    input.value = value
    input.addEventListener('change', () => {
      root.dataset[key] = input.value
      paintDashboard(root, tickets)
    })
    wrap.append(input)
    return wrap
  }
  const controls = el('div', 'controls')
  controls.append(
    select('Sprint', 'sprint', sprints.map((s) => [s.name, s.state === 'active' ? `${s.name} (active)` : s.name]), picked),
    select('Measure', 'measure', MEASURES.map(([id, text]) => [id, text]), measure),
  )

  const tiles = el('section', 'tiles')
  for (const [label, value, note] of [
    ['Tickets', totals.count, totals.unpointed ? `${totals.unpointed} without points` : 'all have points'],
    ['Story points', totals.points, `${totals.donePoints} done`],
    ['Original estimate', `${totals.estimate}h`, ''],
    ['Time spent', `${totals.spent}h`, ''],
    ['Remaining', `${totals.remaining}h`, ''],
  ]) {
    const tile = el('div', 'tile')
    tile.append(el('strong', '', String(value)), el('span', '', String(label)), el('span', 'note', String(note)))
    tiles.append(tile)
  }

  const charts = el('div', 'charts')
  for (const [id, title] of GROUPS) {
    const rows = [...groups[id]].sort((a, b) => b[measure] - a[measure] || a.name.localeCompare(b.name))
    const max = Math.max(1, ...rows.map((r) => r[measure]))
    const chart = el('section', 'chart')
    chart.append(el('h2', '', title))
    for (const r of rows) {
      const row = el('div', 'bar-row')
      row.title = `${r.name}: ${r.count} tickets, ${r.points} points, ${r.hours}h estimated`
      const track = el('span', 'track')
      const fill = el('span', 'fill')
      fill.style.width = `${(r[measure] / max) * 100}%`
      track.append(fill)
      row.append(el('span', 'name', r.name), track, el('span', 'value', String(r[measure])))
      chart.append(row)
    }
    charts.append(chart)
  }
  root.replaceChildren(controls, tiles, charts)
}
