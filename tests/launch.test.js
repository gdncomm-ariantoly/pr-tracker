import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { chmodSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { desktopLink, findClone, launchScript, parseTarget } from '../native/launch.mjs'

const temp = () => mkdtempSync(path.join(tmpdir(), 'prt-review-'))

test('rejects other orgs and injected names', () => {
  for (const bad of [{ repo: 'evil/x', number: 1 }, { repo: 'gdncomm/x;rm -rf /', number: 1 }, { repo: 'gdncomm/x', number: '1; ls' }, { repo: 'gdncomm/..', number: 1 }, { repo: 'gdncomm/x', number: 0 }]) {
    assert.throws(() => parseTarget(bad), (/** @type {any} */ e) => e.status === 400, JSON.stringify(bad))
  }
  assert.equal(parseTarget({ repo: 'gdncomm/seo-backend', number: 7 }).url, 'https://github.com/gdncomm/seo-backend/pull/7')
})

test('launch script passes a command with quotes as one argument', () => {
  const dir = temp()
  const stub = path.join(dir, 'claude')
  writeFileSync(stub, '#!/bin/sh\nprintf "%s|%s" "$#" "$1"\n')
  chmodSync(stub, 0o755)
  const command = `/review "a b"; echo 'pwn' $(id) {url}`
  const script = launchScript({ cwd: dir, claude: stub, command, url: 'https://github.com/gdncomm/x/pull/1' })
  assert.equal(execFileSync('/bin/zsh', ['-c', script]).toString(), `1|${command.replace('{url}', 'https://github.com/gdncomm/x/pull/1')}`)
})

test('refuses a command that claude would read as an option', () => {
  assert.throws(() => launchScript({ cwd: '/tmp', claude: 'claude', command: '--dangerously-skip-permissions', url: 'u' }), (/** @type {any} */ e) => e.status === 400)
})

test('finds a clone by https and ssh origin', async () => {
  const root = temp()
  for (const [dir, url] of [['a/one', 'https://github.com/gdncomm/one.git'], ['b/c/two', 'git@github.com:gdncomm/Two.git']]) {
    mkdirSync(path.join(root, dir, '.git'), { recursive: true })
    writeFileSync(path.join(root, dir, '.git', 'config'), `[remote "origin"]\n\turl = ${url}\n`)
  }
  assert.equal(await findClone('gdncomm/one', root), path.join(root, 'a/one'))
  assert.equal(await findClone('gdncomm/two', root), path.join(root, 'b/c/two'))
  assert.equal(await findClone('gdncomm/three', root), null)
})

test('link encodes folder and prompt', () => {
  const href = desktopLink({ cwd: '/Users/a b/x&y', command: undefined, url: 'https://github.com/gdncomm/x/pull/1' })
  assert.equal(href, `claude://code/new?folder=${encodeURIComponent('/Users/a b/x&y')}&q=${encodeURIComponent('/growth-review:code-review https://github.com/gdncomm/x/pull/1')}`)
})
