import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { activeItem } from '../pages/nav.js'
import { listSessions, resumeTarget } from '../native/sessions.mjs'

const A = '11111111-1111-1111-1111-111111111111'
const B = '22222222-2222-2222-2222-222222222222'

/** A transcript folder with two sessions, B newer than A. */
function projects() {
  const root = mkdtempSync(path.join(tmpdir(), 'prt-sessions-'))
  mkdirSync(path.join(root, 'p'))
  const line = (/** @type {string} */ at, /** @type {string} */ text) => JSON.stringify({ type: 'user', cwd: '/tmp/x', timestamp: at, message: { content: text } })
  writeFileSync(path.join(root, 'p', `${A}.jsonl`), line('2026-12-01T00:00:00Z', 'old one'))
  writeFileSync(path.join(root, 'p', `${B}.jsonl`), line('2026-12-02T00:00:00Z', 'review https://github.com/gdncomm/x/pull/3'))
  return root
}

test('lists sessions newest first with their PRs', () => {
  const list = listSessions(projects())
  assert.deepEqual(list.map((s) => s.sessionId), [B, A])
  assert.deepEqual(list[0]?.prs, ['gdncomm/x#3'])
  assert.equal(list[1]?.title, 'old one')
})

test('resumes only a known session, in its own folder', () => {
  const root = projects()
  assert.deepEqual(resumeTarget(root, A), { sessionId: A, cwd: '/tmp/x' })
  for (const bad of ['33333333-3333-3333-3333-333333333333', 'x; rm -rf /', undefined]) {
    assert.throws(() => resumeTarget(root, bad), (/** @type {any} */ e) => e.status === 400)
  }
})

test('the menu marks where you are', () => {
  assert.equal(activeItem('/pages/app.html', 'toReview'), 'pr')
  assert.equal(activeItem('/pages/app.html', 'signals'), 'orgsignals')
  assert.equal(activeItem('/pages/jira.html', ''), 'jira')
  assert.equal(activeItem('/pages/sessions.html', ''), 'sessions')
})

test('marks sessions archived in the desktop app and uses its title', () => {
  const desktop = mkdtempSync(path.join(tmpdir(), 'prt-desktop-'))
  mkdirSync(path.join(desktop, 'a/b'), { recursive: true })
  writeFileSync(path.join(desktop, 'a/b/local_1.json'), JSON.stringify({ cliSessionId: A, isArchived: true, title: 'Named in app' }))
  writeFileSync(path.join(desktop, 'a/b/local_2.json'), '{broken')
  const byId = Object.fromEntries(listSessions(projects(), desktop).map((s) => [s.sessionId, s]))
  assert.equal(byId[A]?.archived, true)
  assert.equal(byId[A]?.title, 'Named in app')
  assert.equal(byId[B]?.archived, false)
})
