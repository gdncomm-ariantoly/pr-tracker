/**
 * Start a Claude Code review the user can see: a Terminal window running
 * `claude`, or a link that pre-fills the desktop app.
 */
import { execFile } from 'node:child_process'
import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import path from 'node:path'
import { findClaude } from '../native/host.mjs'

export const DEFAULT_COMMAND = '/growth-review:code-review {url}'

const refuse = (/** @type {string} */ message) => Object.assign(new Error(message), { status: 400 })

/** Only a gdncomm repo and a number get in; the URL is built here. @param {any} input */
export function parseTarget(input) {
  const repo = String(input?.repo ?? '')
  const number = Number(input?.number)
  if (!/^gdncomm\/(?!\.+$)[A-Za-z0-9_.-]+$/.test(repo)) throw refuse('only gdncomm repositories can be reviewed')
  if (!Number.isInteger(number) || number < 1) throw refuse('bad PR number')
  return { repo, number, url: `https://github.com/${repo}/pull/${number}` }
}

/** The local clone whose origin is this repo, up to 3 folders below root. @param {string} repo @param {string} [root] @returns {Promise<string | null>} */
export async function findClone(repo, root = path.join(homedir(), 'Repository')) {
  const origin = new RegExp(`github\\.com[:/]${repo.replace(/[.]/g, '\\.')}(?:\\.git)?/?\\s*$`, 'im')
  /** @param {string} dir @param {number} depth @returns {Promise<string | null>} */
  async function search(dir, depth) {
    const config = await readFile(path.join(dir, '.git', 'config'), 'utf8').catch(() => null)
    if (config !== null) return origin.test(config) ? dir : null
    if (depth === 0) return null
    const entries = await readdir(dir, { withFileTypes: true }).catch(() => [])
    for (const e of entries) {
      if (!e.isDirectory() || e.name.startsWith('.') || e.name === 'node_modules') continue
      const found = await search(path.join(dir, e.name), depth - 1)
      if (found) return found
    }
    return null
  }
  return search(root, 3)
}

/** @param {string | undefined} command @param {string} url */
function prompt(command, url) {
  const text = (command?.trim() || DEFAULT_COMMAND).replaceAll('{url}', url)
  if (text.startsWith('-')) throw refuse('the review command cannot start with "-"')
  return text
}

const quote = (/** @type {string} */ s) => `'${s.replaceAll("'", `'\\''`)}'`

/** @param {{cwd: string, claude: string, command: string | undefined, url: string}} o */
export function launchScript({ cwd, claude, command, url }) {
  return `#!/bin/zsh\ncd ${quote(cwd)} || exit 1\nexec ${quote(claude)} ${quote(prompt(command, url))}\n`
}

/** @param {{cwd: string, command: string | undefined, url: string}} o */
export function desktopLink({ cwd, command, url }) {
  return `claude://code/new?folder=${encodeURIComponent(cwd)}&q=${encodeURIComponent(prompt(command, url))}`
}

/**
 * @param {string} reviews  fallback folder, and where launch scripts go
 * @returns {Record<string, (body: any, store: {get: (k: string) => Promise<Record<string, unknown>>}) => Promise<unknown>>}
 */
export function reviewRoutes(reviews) {
  /** @param {any} body @param {{get: (k: string) => Promise<Record<string, unknown>>}} store */
  async function target(body, store) {
    const pr = parseTarget(body)
    await mkdir(reviews, { recursive: true, mode: 0o700 })
    const command = (await store.get('reviewCommand')).reviewCommand
    return { ...pr, cwd: (await findClone(pr.repo)) ?? reviews, command: typeof command === 'string' ? command : undefined }
  }
  return {
    '/api/review/terminal': async (body, store) => {
      const t = await target(body, store)
      const claude = findClaude()
      if (!claude) throw new Error('the claude command was not found on this Mac')
      const file = path.join(reviews, `${t.repo.split('/')[1]}-${t.number}.command`)
      await writeFile(file, launchScript({ ...t, claude }), { mode: 0o700 })
      await new Promise((resolve, reject) => execFile('open', ['-a', 'Terminal', file], (error) => (error ? reject(new Error(`Terminal did not open: ${error.message}`)) : resolve(undefined))))
      return { cwd: t.cwd }
    },
    '/api/review/link': async (body, store) => ({ href: desktopLink(await target(body, store)) }),
  }
}
