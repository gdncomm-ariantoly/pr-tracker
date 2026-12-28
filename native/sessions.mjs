/** The Claude Code sessions saved on this Mac: list them, and resume one in Terminal. */
import { readdirSync, readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import path from 'node:path'
import { findClaude } from './host.mjs'
import { openInTerminal } from './launch.mjs'
import { indexAll } from './scan.mjs'

export const PROJECTS = process.env.CLAUDE_CONFIG_DIR ? path.join(process.env.CLAUDE_CONFIG_DIR, 'projects') : path.join(homedir(), '.claude', 'projects')
const LIMIT = 500
/** Where the desktop app records its sessions, including which are archived. */
export const DESKTOP = path.join(homedir(), 'Library', 'Application Support', 'Claude', 'claude-code-sessions')

/** @param {string} dir  @returns {Map<string, {archived: boolean, title: string}>}  by CLI session id */
function desktopRecords(dir) {
  const out = new Map()
  /** @type {string[]} */
  let files = []
  try {
    files = readdirSync(dir, { recursive: true, encoding: 'utf8' }).filter((f) => f.endsWith('.json'))
  } catch {
    return out // no desktop app
  }
  for (const file of files) {
    try {
      const d = JSON.parse(readFileSync(path.join(dir, file), 'utf8'))
      if (d?.cliSessionId) out.set(d.cliSessionId, { archived: d.isArchived === true, title: typeof d.title === 'string' ? d.title : '' })
    } catch {
      // being written, or not a session record
    }
  }
  return out
}

/** @type {Map<string, Record<string, import('./scan.mjs').FileIndex>>} */
const caches = new Map()

/** Only changed transcripts are re-read. @param {string} root */
function index(root) {
  const next = indexAll(root, caches.get(root))
  caches.set(root, next)
  return next
}

/** Newest first. @param {string} [root] @param {string} [desktop] */
export function listSessions(root = PROJECTS, desktop = DESKTOP) {
  const records = desktopRecords(desktop)
  return Object.entries(index(root))
    .map(([file, e]) => {
      const sessionId = path.basename(file, '.jsonl')
      const record = records.get(sessionId)
      return { sessionId, cwd: e.cwd, title: record?.title || e.title, lastAt: e.lastAt, prs: Object.keys(e.prs), archived: record?.archived ?? false }
    })
    .filter((s) => s.cwd)
    .sort((a, b) => b.lastAt.localeCompare(a.lastAt))
    .slice(0, LIMIT)
}

/** The folder comes from the transcript, never from the request. @param {string} root @param {unknown} sessionId */
export function resumeTarget(root, sessionId) {
  const found = typeof sessionId === 'string' && /^[0-9a-f-]{36}$/i.test(sessionId) ? listSessions(root).find((s) => s.sessionId === sessionId) : undefined
  if (!found) throw Object.assign(new Error('that session no longer exists'), { status: 400 })
  return { sessionId: found.sessionId, cwd: found.cwd }
}

const quote = (/** @type {string} */ s) => `'${s.replaceAll("'", `'\\''`)}'`

/** Resume one saved session in Terminal. @param {unknown} id */
export async function resumeSession(id) {
  const { sessionId, cwd } = resumeTarget(PROJECTS, id)
  const claude = findClaude()
  if (!claude) throw new Error('the claude command was not found: re-run the helper install command')
  await openInTerminal(`resume-${sessionId}`, `#!/bin/zsh\ncd ${quote(cwd)} || exit 1\nexec ${quote(claude)} --resume ${quote(sessionId)}\n`)
  return { ok: true }
}
