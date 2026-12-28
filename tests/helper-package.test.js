import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { cpSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

test('the helper loads from the zip, which has no package.json', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'prt-pkg-'))
  for (const part of ['native', 'lib']) cpSync(path.join(ROOT, part), path.join(dir, part), { recursive: true })
  const flags = process.allowedNodeEnvironmentFlags.has('--experimental-detect-module') ? ['--no-experimental-detect-module'] : []
  const out = execFileSync(process.execPath, [...flags, '--input-type=module', '-e', `await import(${JSON.stringify(path.join(dir, 'native/host.mjs'))}); console.log('loaded')`], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
  assert.equal(out.trim(), 'loaded')
})
