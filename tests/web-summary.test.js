import assert from 'node:assert/strict'
import { test } from 'node:test'
import { summarize } from '../web/summary.js'

const pr = (/** @type {number} */ pending, /** @type {string | null} */ decision = null, /** @type {string | null} */ build = null) =>
  /** @type {any} */ ({ findings: [], counts: { pending }, reviewDecision: decision, build: build && { state: build } })

test('counts what needs me on my own PRs', () => {
  const s = summarize(/** @type {any} */ ({ mine: [pr(2, 'CHANGES_REQUESTED', 'failure'), pr(0, 'APPROVED', 'success'), pr(1)], toReview: [] }))
  assert.deepEqual(s.map((t) => t.count), [0, 2, 1, 1])
})

test('no snapshot yet means zeros', () => {
  assert.deepEqual(summarize(null).map((t) => t.count), [0, 0, 0, 0])
})
