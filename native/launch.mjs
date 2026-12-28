/**
 * Start a Claude Code review the user can see: a Terminal window running
 * `claude`, or a link that pre-fills the desktop app.
 */
import { execFile } from 'node:child_process'
import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import path from 'node:path'
import { findClaude } from './host.mjs'
import { linkedPRs } from '../lib/jira-links.mjs'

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

const BRANCH = /^[A-Za-z0-9_./-]{1,200}$/

/**
 * What one button press runs, and where. Everything in the prompt is checked
 * or comes from our own snapshot, never free text from the request.
 *
 * @param {any} body  {action?: 'review' | 'comments' | 'assess', repo?, number?, key?}
 * @param {{snapshot: any, commands: {review?: unknown}, home: string, fallback: string, find: (repo: string) => Promise<string | null>}} deps
 */
export async function planAction(body, { snapshot, commands, home, fallback, find }) {
  const action = body?.action ?? 'review'
  /** @type {any[]} */
  const prs = [...(snapshot?.mine ?? []), ...(snapshot?.toReview ?? [])]
  if (action === 'assess') {
    const key = String(body.key ?? '')
    if (!/^[A-Z][A-Z0-9_]+-\d+$/.test(key)) throw refuse('bad ticket key')
    const linked = linkedPRs(key, prs)[0]
    const clone = linked ? await find(linked.repo) : null
    return { cwd: clone ?? home, prompt: `/dev-assessment-e2e ${key}`, name: `assess-${key}` }
  }
  if (action !== 'review' && action !== 'comments') throw refuse('unknown action')
  const { repo, number, url } = parseTarget(body)
  const name = `${action}-${repo.split('/')[1]}-${number}`
  const clone = await find(repo)
  if (action === 'review') {
    const command = typeof commands.review === 'string' ? commands.review : undefined
    return { cwd: clone ?? fallback, prompt: prompt(command, url), name }
  }
  if (!clone) throw refuse(`clone ${repo} under ~/Repository first: fixing comments needs the code`)
  const branch = prs.find((p) => p.repo === repo && p.number === number)?.headRefName
  const where = branch && BRANCH.test(branch) ? `This PR's branch is ${branch}. ` : ''
  return { cwd: clone, prompt: `/pr-comments ${url}\n${where}If the working tree is on another branch or has uncommitted changes, ask me before switching.`, name }
}

const LAUNCH_DIR = () => process.env.PR_TRACKER_LAUNCH_DIR || path.join(homedir(), '.cache', 'pr-tracker', 'launch')

/** Run a script in a new Terminal window. @param {string} name @param {string} script */
export async function openInTerminal(name, script) {
  const dir = LAUNCH_DIR()
  await mkdir(dir, { recursive: true, mode: 0o700 })
  const file = path.join(dir, `${name}.command`)
  await writeFile(file, script, { mode: 0o700 })
  // Not `open file.command`: a file written by a helper Chrome started is quarantined, and Gatekeeper
  // refuses to open it. Asking Terminal to run it goes through macOS's Automation prompt instead.
  const apple = ['on run argv', 'tell application "Terminal"', 'activate', 'do script "/bin/zsh " & quoted form of (item 1 of argv)', 'end tell', 'end run']
  await new Promise((resolve, reject) =>
    execFile(process.env.PR_TRACKER_OSASCRIPT || '/usr/bin/osascript', [...apple.flatMap((line) => ['-e', line]), file], (error) =>
      error ? reject(new Error(/-1743/.test(error.message) ? 'allow Chrome to control Terminal: System Settings > Privacy & Security > Automation' : `Terminal did not open: ${error.message}`)) : resolve(undefined),
    ),
  )
}

/** One button press from the extension. @param {any} request */
export async function launchClaude(request) {
  const scripts = LAUNCH_DIR()
  await mkdir(scripts, { recursive: true, mode: 0o700 })
  const plan = await planAction(request, { snapshot: { mine: Array.isArray(request.prs) ? request.prs : [] }, commands: { review: request.command }, home: path.join(homedir(), 'Repository'), fallback: scripts, find: (repo) => findClone(repo) })
  if (request.target === 'app') return { ok: true, href: desktopLink({ cwd: plan.cwd, command: plan.prompt, url: '' }) }
  const claude = findClaude()
  if (!claude) throw new Error('the claude command was not found: re-run the helper install command')
  await openInTerminal(plan.name, launchScript({ cwd: plan.cwd, claude, command: plan.prompt, url: '' }))
  return { ok: true, cwd: plan.cwd }
}
