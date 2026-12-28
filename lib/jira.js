/** My Jira tickets, fetched with the user's API token. No chrome.* here: credentials and fetch are passed in. */

/** Everything unfinished, plus what was finished (Closed, Live, ...) in the sprint now running. */
export const JQL = 'assignee = currentUser() AND (statusCategory != Done OR sprint in openSprints()) ORDER BY updated DESC'
/** For the statistics: finished tickets count too. */
export const SPRINT_JQL = 'assignee = currentUser() AND sprint is not EMPTY AND updated >= -365d ORDER BY updated DESC'
export { linkedPRs } from './jira-links.mjs'

export const JIRA_HOST = /^https:\/\/[a-z0-9-]+\.atlassian\.net$/i

/** @typedef {{key: string, url: string, summary: string, status: string, category: string, type: string, typeIcon: string, priority: string, points: number | null, sprint: string, assignee: string, fixVersions: string[], updated: string, labels: string[], components: string[], estimate: number, spent: number, remaining: number, completion: string, sprints: {id: number, name: string, state: string}[]}} Ticket  times in seconds */

/** @param {{url?: string, user?: string, token?: string, scope?: 'open' | 'sprints', fetchImpl?: typeof fetch}} [options] @returns {Promise<Ticket[]>} */
export async function fetchTickets({ url = '', user = '', token = '', scope = 'open', fetchImpl = fetch } = {}) {
  if (!url || !user || !token) throw new Error('add your Jira address, email and API token in Settings')
  const base = url.replace(/\/+$/, '')
  if (!JIRA_HOST.test(base)) throw new Error('the Jira address must be https://<your-site>.atlassian.net')
  const authorization = `Basic ${btoa(`${user}:${token}`)}`

  /** GET only: Jira's cross-site check can refuse a POST from a browser. @param {string} path @returns {Promise<any>} */
  async function call(path) {
    const response = await fetchImpl(`${base}${path}`, { headers: { authorization, accept: 'application/json' }, credentials: 'omit', redirect: 'error' })
    if (response.status === 401) throw new Error('Jira rejected the Jira email or token')
    if (!response.ok) throw new Error(`Jira answered HTTP ${response.status}`)
    return response.json()
  }

  // Search answers 200 and empty to a bad token; only this call says 401.
  await call('/rest/api/3/myself')
  const fields = /** @type {{id: string, name: string}[]} */ (await call('/rest/api/3/field'))
  const ids = (/** @type {string[]} */ ...names) => names.flatMap((n) => fields.filter((f) => f.name.toLowerCase() === n).map((f) => f.id))
  const pointIds = ids('story points', 'story point estimate')
  const sprintIds = ids('sprint')
  const completionIds = ids('completion criteria')
  const wanted = ['summary', 'status', 'issuetype', 'priority', 'assignee', 'fixVersions', 'updated', 'labels', 'components', 'timeoriginalestimate', 'timespent', 'timeestimate', ...pointIds, ...sprintIds, ...completionIds]

  /** @type {Ticket[]} */
  const tickets = []
  /** @type {string | undefined} */
  let nextPageToken
  do {
    const query = new URLSearchParams({ jql: scope === 'sprints' ? SPRINT_JQL : JQL, fields: wanted.join(','), maxResults: '100', ...(nextPageToken ? { nextPageToken } : {}) })
    const page = await call(`/rest/api/3/search/jql?${query}`)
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
        typeIcon: String(f.issuetype?.iconUrl ?? '').startsWith(`${base}/`) ? f.issuetype.iconUrl : '',
        priority: f.priority?.name ?? '',
        points: pointIds.map((id) => f[id]).find((v) => typeof v === 'number') ?? null,
        sprint: sprint?.name ?? '',
        assignee: f.assignee?.displayName ?? '',
        fixVersions: (f.fixVersions ?? []).map((/** @type {{name: string}} */ v) => v.name),
        updated: f.updated ?? '',
        labels: f.labels ?? [],
        components: (f.components ?? []).map((/** @type {{name: string}} */ c) => c.name),
        completion: completionIds.map((id) => f[id]?.value).find(Boolean) ?? '',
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
