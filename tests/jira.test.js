import assert from 'node:assert/strict'
import { test } from 'node:test'
import { analyzePR } from '../lib/analyze.js'
import { fetchTickets, JQL, linkedPRs } from '../lib/jira.js'

const creds = { url: 'https://x.atlassian.net/', user: 'u', token: 't' }
const FIELDS = [
  { id: 'cf_1', name: 'Story point estimate' },
  { id: 'cf_2', name: 'Story Points' },
  { id: 'cf_3', name: 'Sprint' },
  { id: 'cf_4', name: 'Completion Criteria' },
]
const issue = (/** @type {string} */ key, /** @type {object} */ fields = {}) => ({ key, fields: { summary: 's', status: { name: 'Open', statusCategory: { key: 'new' } }, ...fields } })

/** @param {any[]} pages @param {any[]} [sent] */
function fakeJira(pages, sent = []) {
  return /** @type {typeof fetch} */ (
    async (url) => {
      if (String(url).endsWith('/rest/api/3/myself')) return new Response('{}')
      if (String(url).endsWith('/rest/api/3/field')) return new Response(JSON.stringify(FIELDS))
      sent.push(Object.fromEntries(new URL(String(url)).searchParams))
      return new Response(JSON.stringify(pages[sent.length - 1]))
    }
  )
}

test('maps fields, using the discovered story point and sprint ids', async () => {
  const full = issue('TRF-1', {
    issuetype: { name: 'Task', iconUrl: 'https://x.atlassian.net/icon/10318' },
    priority: { name: 'High' },
    assignee: { displayName: 'Ari' },
    fixVersions: [{ name: '1.0' }],
    updated: '2026-12-01T00:00:00.000+0700',
    cf_1: null,
    cf_2: 3,
    cf_3: [{ id: 1, name: 'SP1', state: 'closed' }, { id: 2, name: 'SP2', state: 'active' }],
    labels: ['l'],
    components: [{ name: 'c' }],
    timeoriginalestimate: 7200,
    timespent: 60,
    cf_4: { value: 'Released' },
  })
  const [t] = await fetchTickets({ ...creds, fetchImpl: fakeJira([{ issues: [full] }]) })
  assert.deepEqual(t, { key: 'TRF-1', url: 'https://x.atlassian.net/browse/TRF-1', summary: 's', status: 'Open', category: 'new', type: 'Task', typeIcon: 'https://x.atlassian.net/icon/10318', priority: 'High', points: 3, sprint: 'SP2', assignee: 'Ari', fixVersions: ['1.0'], updated: '2026-12-01T00:00:00.000+0700', labels: ['l'], components: ['c'], completion: 'Released', estimate: 7200, spent: 60, remaining: 0, sprints: [{ id: 1, name: 'SP1', state: 'closed' }, { id: 2, name: 'SP2', state: 'active' }] })
})

test('follows nextPageToken', async () => {
  /** @type {any[]} */
  const sent = []
  const tickets = await fetchTickets({ ...creds, fetchImpl: fakeJira([{ issues: [issue('A-1')], nextPageToken: 'n' }, { issues: [issue('A-2')] }], sent) })
  assert.deepEqual(tickets.map((t) => t.key), ['A-1', 'A-2'])
  assert.equal(sent[0].jql, JQL)
  assert.equal(sent[1].nextPageToken, 'n')
})

test('names the missing variable', async () => {
  await assert.rejects(fetchTickets({ url: 'https://x.atlassian.net' }), /Settings/)
})

test('401 says the token was rejected', async () => {
  const fetchImpl = /** @type {typeof fetch} */ (async () => new Response('', { status: 401 }))
  await assert.rejects(fetchTickets({ ...creds, fetchImpl }), /rejected the Jira email or token/)
})

test('links by title or branch, case-insensitive, TRF-1 does not match TRF-12', () => {
  const pr = (/** @type {number} */ number, /** @type {string} */ title, headRefName = '') => ({ number, title, headRefName, url: 'u', repo: 'gdncomm/x' })
  const prs = [pr(1, 'trf-1: fix'), pr(2, 'fix', 'feature/TRF-1-x'), pr(3, 'TRF-12 other'), pr(4, 'XTRF-1')]
  assert.deepEqual(linkedPRs('TRF-1', prs).map((p) => p.number), [1, 2])
})

test('analyzed PR carries headRefName', () => {
  const empty = { nodes: [] }
  const raw = /** @type {any} */ ({ id: '1', number: 1, title: 't', url: 'u', headRefName: 'feature/TRF-9', author: { login: 'a' }, commits: empty, comments: empty, reviews: empty, reviewThreads: empty })
  assert.equal(analyzePR(raw).headRefName, 'feature/TRF-9')
})

test('a bad token is reported even when search answers 200 and empty', async () => {
  const fetchImpl = /** @type {typeof fetch} */ (async (url) => (String(url).endsWith('/myself') ? new Response('', { status: 401 }) : new Response(String(url).endsWith('/field') ? '[]' : '{"issues":[]}')))
  await assert.rejects(fetchTickets({ ...creds, fetchImpl }), /rejected the Jira email/)
})

test('the sprint query includes finished tickets', async () => {
  /** @type {any[]} */
  const sent = []
  await fetchTickets({ ...creds, scope: 'sprints', fetchImpl: fakeJira([{ issues: [] }], sent) })
  assert.match(sent[0].jql, /sprint is not EMPTY/)
  assert.ok(!sent[0].jql.includes('statusCategory != Done'))
})

test('refuses a Jira address outside atlassian.net', async () => {
  for (const url of ['https://evil.example', 'http://x.atlassian.net', 'https://x.atlassian.net.evil.example']) {
    await assert.rejects(fetchTickets({ ...creds, url, fetchImpl: async () => assert.fail('must not fetch') }), /atlassian\.net/)
  }
})

test('board and backlog also keep finished tickets of the active sprint', () => {
  assert.match(JQL, /\(statusCategory != Done OR sprint in openSprints\(\)\)/)
})

test('takes a type icon only from the Jira site itself', async () => {
  const odd = issue('A-1', { issuetype: { name: 'Task', iconUrl: 'https://evil.example/pixel' } })
  const [t] = await fetchTickets({ ...creds, fetchImpl: fakeJira([{ issues: [odd] }]) })
  assert.equal(t?.typeIcon, '')
})
