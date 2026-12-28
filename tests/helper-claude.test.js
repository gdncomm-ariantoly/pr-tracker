import assert from 'node:assert/strict'
import { chmodSync, existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { handle, secret } from '../native/host.mjs'

/** Nothing real is opened and no file lands in the home folder. */
function sandbox() {
  const dir = mkdtempSync(path.join(tmpdir(), 'prt-helper-'))
  const log = path.join(dir, 'opened')
  const open = path.join(dir, 'open')
  writeFileSync(open, `#!/bin/sh\necho "$@" > '${log}'\n`)
  chmodSync(open, 0o755)
  Object.assign(process.env, { PR_TRACKER_OPEN: open, PR_TRACKER_LAUNCH_DIR: dir, PR_TRACKER_CLAUDE: open })
  return { dir, log }
}

test('a claude request opens Terminal on a launch script', async () => {
  const { dir, log } = sandbox()
  const answer = /** @type {any} */ (await handle({ type: 'claude', action: 'assess', key: 'TRF-1', target: 'terminal', prs: [] }))
  assert.equal(answer.ok, true)
  const script = path.join(dir, 'assess-TRF-1.command')
  assert.match(readFileSync(script, 'utf8'), /'\/dev-assessment-e2e TRF-1'/)
  assert.equal(readFileSync(log, 'utf8').trim(), `-a Terminal ${script}`)
})

test('for the desktop app it answers a link and opens nothing', async () => {
  const { log } = sandbox()
  const answer = /** @type {any} */ (await handle({ type: 'claude', action: 'assess', key: 'TRF-1', target: 'app', prs: [] }))
  assert.match(answer.href, /^claude:\/\/code\/new\?folder=/)
  assert.equal(existsSync(log), false)
})

test('a bad request answers with the reason', async () => {
  sandbox()
  assert.deepEqual(await handle({ type: 'claude', action: 'assess', key: 'x; ls' }), { ok: false, error: 'bad ticket key' })
})

test('Keychain accepts the Jira token name and Atlassian characters', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'prt-sec-'))
  const stub = path.join(dir, 'security')
  writeFileSync(stub, '#!/bin/sh\ncat >/dev/null\necho ATATT3x-abc_def=1A2B\n')
  chmodSync(stub, 0o755)
  process.env.PR_TRACKER_SECURITY = stub
  assert.deepEqual(await secret({ type: 'secret-set', name: 'jira', value: 'ATATT3x-abc_def=1A2B' }), { ok: true })
  delete process.env.PR_TRACKER_SECURITY
})
