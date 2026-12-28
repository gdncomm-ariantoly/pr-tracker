import assert from 'node:assert/strict'
import { test } from 'node:test'
import { sprintList, summarizeSprint } from '../web/stats.js'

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
