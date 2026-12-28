/** The Claude Code sessions saved on this Mac: list them, and resume one in Terminal. */
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import path from 'node:path'
import { findClaude } from './host.mjs'
import { openInTerminal } from './launch.mjs'
import { indexTranscript } from './scan.mjs'

export const PROJECTS = process.env.CLAUDE_CONFIG_DIR ? path.join(process.env.CLAUDE_CONFIG_DIR, 'projects') : path.join(homedir(), '.claude', 'projects')
const LIMIT = 30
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

/** Transcript files, newest first. Only their times are looked at. @param {string} root */
function transcripts(root) {
  const out = []
  try {
    for (const project of readdirSync(root)) {
      try {
        for (const name of readdirSync(path.join(root, project))) {
          if (!name.endsWith('.jsonl')) continue
          const file = path.join(root, project, name)
          out.push({ sessionId: name.slice(0, -6), file, at: statSync(file).mtimeMs })
        }
      } catch {
        // not a folder, or gone
      }
    }
  } catch {
    // no sessions yet
  }
  return out.sort((a, b) => b.at - a.at)
}

/** @param {string} file */
function read(file) {
  try {
    return indexTranscript(readFileSync(file, 'utf8'))
  } catch {
    return null
  }
}

/** The newest sessions archived neither in the Claude app nor on the dashboard (`hidden`). @param {string} [root] @param {string} [desktop] @param {number} [limit] @param {unknown} [hidden] */
export function listSessions(root = PROJECTS, desktop = DESKTOP, limit = LIMIT, hidden = []) {
  const skip = new Set(Array.isArray(hidden) ? hidden : [])
  const records = desktopRecords(desktop)
  const out = []
  for (const { sessionId, file } of transcripts(root)) {
    if (out.length >= limit) break
    const record = records.get(sessionId)
    if (record?.archived || skip.has(sessionId)) continue
    const e = read(file)
    if (!e?.cwd) continue
    out.push({ sessionId, cwd: e.cwd, title: record?.title || e.title, lastAt: e.lastAt, prs: Object.keys(e.prs) })
  }
  return out.sort((a, b) => b.lastAt.localeCompare(a.lastAt))
}

/** The folder comes from the transcript, never from the request. @param {string} root @param {unknown} sessionId */
export function resumeTarget(root, sessionId) {
  const found = typeof sessionId === 'string' && /^[0-9a-f-]{36}$/i.test(sessionId) ? transcripts(root).find((t) => t.sessionId === sessionId) : undefined
  const cwd = found && read(found.file)?.cwd
  if (!found || !cwd) throw Object.assign(new Error('that session no longer exists'), { status: 400 })
  return { sessionId: found.sessionId, cwd }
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
