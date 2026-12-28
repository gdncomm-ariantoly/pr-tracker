import assert from 'node:assert/strict'
import { test } from 'node:test'
import { backlogGroups, sprintList, summarizeSprint } from '../lib/stats.js'

const sp = (/** @type {number} */ id, /** @type {string} */ state) => ({ id, name: `SP${id}`, state })
const t = (/** @type {object} */ over) => /** @type {any} */ ({ category: 'new', status: 'Open', points: null, labels: [], components: [], fixVersions: [], estimate: 0, spent: 0, remaining: 0, sprints: [], ...over })
const tickets = [
  t({ points: 3, category: 'done', status: 'Done', labels: ['a', 'b'], components: ['api'], estimate: 7200, spent: 3600, sprints: [sp(1, 'closed'), sp(2, 'active')] }),
  t({ points: 5, labels: ['a'], fixVersions: ['1.0'], estimate: 3600, sprints: [sp(2, 'active')] }),
  t({ sprints: [sp(1, 'closed')] }),
]

test('lists sprints, the active one first then newest', () => {
  assert.deepEqual(sprintList(tickets).map((s) => s.name), ['SP2', 'SP1'])
  assert.deepEqual(sprintList([t({ sprints: [sp(3, 'closed'), sp(1, 'active')] })]).map((s) => s.name), ['SP1', 'SP3'])
})

test('totals one sprint', () => {
  const s = summarizeSprint(tickets, 'SP2')
  assert.deepEqual(s.totals, { count: 2, points: 8, donePoints: 3, unpointed: 0, estimate: 3, spent: 1, remaining: 0 })
})

test('groups by label, component and version, with a None bucket', () => {
  const s = summarizeSprint(tickets, 'SP2')
  assert.deepEqual(s.groups.label, [{ name: 'a', count: 2, points: 8, hours: 3 }, { name: 'b', count: 1, points: 3, hours: 2 }])
  assert.deepEqual(s.groups.component.map((g) => g.name), ['None', 'api'])
  assert.deepEqual(s.groups.version.map((g) => g.name), ['1.0', 'None'])
})

test('with no active sprint, the last finished one comes before planned ones', () => {
  assert.deepEqual(sprintList([t({ sprints: [sp(9, 'future'), sp(2, 'closed'), sp(3, 'closed')] })]).map((s) => s.name), ['SP3', 'SP2', 'SP9'])
})

test('groups the backlog by open sprint, active first, the rest under Backlog', () => {
  const t = (/** @type {string} */ key, /** @type {any[]} */ sprints, points = 1) => /** @type {any} */ ({ key, sprints, points })
  const active = { id: '2', name: 'SP2', state: 'active' }
  const future = { id: '3', name: 'SP3', state: 'future' }
  const closed = { id: '1', name: 'SP1', state: 'closed' }
  const groups = backlogGroups([t('C', [future]), t('D', [closed]), t('A', [closed, active], 3), t('B', [active], 2), t('E', [])])
  assert.deepEqual(groups.map((g) => [g.name, g.state, g.points, g.tickets.map((x) => x.key)]), [
    ['SP2', 'active', 5, ['A', 'B']],
    ['SP3', 'future', 1, ['C']],
    ['Backlog', '', 2, ['D', 'E']],
  ])
})
