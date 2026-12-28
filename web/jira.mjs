/** My open Jira tickets. Credentials come from the server's environment and stay here. */

export const JQL = 'assignee = currentUser() AND statusCategory != Done ORDER BY updated DESC'
/** For the statistics: finished tickets count too. */
export const SPRINT_JQL = 'assignee = currentUser() AND sprint is not EMPTY AND updated >= -365d ORDER BY updated DESC'
export { linkedPRs } from './jira-links.js'

/** @typedef {{key: string, url: string, summary: string, status: string, category: string, type: string, priority: string, points: number | null, sprint: string, assignee: string, fixVersions: string[], updated: string, labels: string[], components: string[], estimate: number, spent: number, remaining: number, sprints: {id: number, name: string, state: string}[]}} Ticket  times in seconds */

/** @param {{env?: Record<string, string | undefined>, fetchImpl?: typeof fetch, scope?: 'open' | 'sprints'}} [options] @returns {Promise<Ticket[]>} */
export async function fetchTickets({ env = process.env, fetchImpl = fetch, scope = 'open' } = {}) {
  const missing = ['JIRA_URL', 'JIRA_USER', 'JIRA_TOKEN'].filter((k) => !env[k])
  if (missing.length) throw new Error(`set ${missing.join(', ')} before starting the app`)
  const base = String(env.JIRA_URL).replace(/\/+$/, '')
  const authorization = `Basic ${Buffer.from(`${env.JIRA_USER}:${env.JIRA_TOKEN}`).toString('base64')}`

  /** @param {string} path @param {object} [body] @returns {Promise<any>} */
  async function call(path, body) {
    const response = await fetchImpl(`${base}${path}`, {
      method: body ? 'POST' : 'GET',
      headers: { authorization, accept: 'application/json', 'content-type': 'application/json' },
      body: body && JSON.stringify(body),
      redirect: 'manual',
    })
    if (response.status === 401) throw new Error('Jira rejected JIRA_USER / JIRA_TOKEN')
    if (!response.ok) throw new Error(`Jira answered HTTP ${response.status}`)
    return response.json()
  }

  // Search answers 200 and empty to a bad token; only this call says 401.
  await call('/rest/api/3/myself')
  const fields = /** @type {{id: string, name: string}[]} */ (await call('/rest/api/3/field'))
  const ids = (/** @type {string[]} */ ...names) => names.flatMap((n) => fields.filter((f) => f.name.toLowerCase() === n).map((f) => f.id))
  const pointIds = ids('story points', 'story point estimate')
  const sprintIds = ids('sprint')
  const wanted = ['summary', 'status', 'issuetype', 'priority', 'assignee', 'fixVersions', 'updated', 'labels', 'components', 'timeoriginalestimate', 'timespent', 'timeestimate', ...pointIds, ...sprintIds]

  /** @type {Ticket[]} */
  const tickets = []
  /** @type {string | undefined} */
  let nextPageToken
  do {
    const page = await call('/rest/api/3/search/jql', { jql: scope === 'sprints' ? SPRINT_JQL : JQL, fields: wanted, maxResults: 100, nextPageToken })
    for (const issue of page.issues ?? []) {
      const f = issue.fields ?? {}
      const sprints = sprintIds.flatMap((id) => f[id] ?? [])
      const sprint = sprints.find((s) => s.state === 'active') ?? sprints.at(-1)
      tickets.push({
        key: issue.key,
        url: `${base}/browse/${issue.key}`,
        summary: f.summary ?? '',
        status: f.status?.name ?? '',
        category: f.status?.statusCategory?.key ?? '',
        type: f.issuetype?.name ?? '',
        priority: f.priority?.name ?? '',
        points: pointIds.map((id) => f[id]).find((v) => typeof v === 'number') ?? null,
        sprint: sprint?.name ?? '',
        assignee: f.assignee?.displayName ?? '',
        fixVersions: (f.fixVersions ?? []).map((/** @type {{name: string}} */ v) => v.name),
        updated: f.updated ?? '',
        labels: f.labels ?? [],
        components: (f.components ?? []).map((/** @type {{name: string}} */ c) => c.name),
        estimate: f.timeoriginalestimate ?? 0,
        spent: f.timespent ?? 0,
        remaining: f.timeestimate ?? 0,
        sprints: sprints.map((s) => ({ id: s.id, name: s.name, state: s.state })),
      })
    }
    nextPageToken = page.nextPageToken
  } while (nextPageToken)
  return tickets
}
