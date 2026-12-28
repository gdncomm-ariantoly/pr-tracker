/**
 * The local web app in a real Chromium: GitHub replayed from the fixture, and
 * Jira, the helper and Terminal stubbed so nothing outside this run is touched.
 *
 *   node tools/verify-web.mjs        # SHOT_DIR=… also saves screenshots
 */
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { chromium } from '@playwright/test'
import { createApp } from '../web/server.mjs'
import { loadFixture } from './fixture.mjs'

let failures = 0
const check = (/** @type {string} */ label, /** @type {boolean} */ ok, detail = '') => {
  if (!ok) failures += 1
  console.log(`  ${ok ? '✔' : '✘'} ${label}${!ok && detail ? ` — ${detail}` : ''}`)
}

const dir = mkdtempSync(path.join(tmpdir(), 'prt-verify-web-'))
/** @type {any[]} */
const launched = []
const server = createApp({
  dataFile: path.join(dir, 'data.json'),
  token: 'verify',
  session: 'verify-session',
  bootstrap: 'verify-once',
  routes: {
    '/api/helper': (body) => (body.type === 'sessions' ? { ok: true, sessions: {} } : { ok: false, error: 'stubbed' }),
    '/api/review/terminal': (body) => (launched.push(body), {}),
    '/api/sessions': () => [{ sessionId: '11111111-1111-1111-1111-111111111111', cwd: '/tmp/demo', title: 'Demo <b>session</b>', lastAt: '2026-12-01T00:00:00Z', prs: ['gdncomm/x#1'], archived: false }, { sessionId: '22222222-2222-2222-2222-222222222222', cwd: '/tmp/old', title: 'Old one', lastAt: '2026-11-01T00:00:00Z', prs: [], archived: true }],
    '/api/jira': (body) => [{ key: 'TRF-1', url: 'https://x/browse/TRF-1', summary: '<img src=x onerror=alert(1)>', status: 'Open', category: 'new', type: 'Task', priority: 'High', points: 3, sprint: 'SP1', assignee: 'me', fixVersions: [], updated: '2026-12-01T00:00:00Z', labels: ['seo'], components: body.scope === 'sprints' ? ['crawler'] : [], estimate: 7200, spent: 3600, remaining: 0, sprints: [{ id: 1, name: 'SP1', state: 'active' }] }],
  },
})
await new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(undefined)))
const base = `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (server.address()).port}`
const browser = await chromium.launch()
try {
  const context = await browser.newContext()
  const fixture = loadFixture()
  await context.route('https://api.github.com/graphql', async (route) => {
    const body = JSON.parse(route.request().postData() ?? '{}')
    const data = String(body.query).includes('query Sprint')
      ? { viewer: fixture.data.viewer, search: { issueCount: 0, pageInfo: { hasNextPage: false, endCursor: null }, nodes: [] } }
      : fixture.data
    await route.fulfill({ contentType: 'application/json', body: JSON.stringify({ data }) })
  })
  const page = await context.newPage()
  /** @type {string[]} */
  const errors = []
  page.on('pageerror', (e) => errors.push(String(e)))
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()))

  await page.goto(`${base}/?k=verify-once`)
  await page.waitForSelector('#settings-dialog[open]')
  check('first run opens Settings', true)
  check('Settings has the review command field', await page.isVisible('text=Review command'))
  await page.fill('#token', 'ghp_fixture')
  await page.click('#settings button[type=submit]')
  await page.waitForSelector('article.pr')
  check('PR cards render', (await page.locator('article.pr').count()) > 0)
  await page.waitForSelector('#settings-dialog:not([open])', { state: 'attached' })
  check('summary tiles show', (await page.locator('.tile').count()) === 4)
  if (process.env.SHOT_DIR) {
    await page.setViewportSize({ width: 1440, height: 900 })
    await page.screenshot({ path: path.join(process.env.SHOT_DIR, 'cards.png') })
    await page.emulateMedia({ colorScheme: 'dark' })
    await page.waitForTimeout(500)
    await page.screenshot({ path: path.join(process.env.SHOT_DIR, 'cards-dark.png') })
    await page.emulateMedia({ colorScheme: 'light' })
  }
  const card = page.locator('article.pr').first()
  await card.locator('text=Code review').click()
  await page.waitForTimeout(300)
  check('Code review sends repo and number', launched.length === 1 && /^[^/]+\/[^/]+$/.test(launched[0].repo) && launched[0].number > 0, JSON.stringify(launched))
  check('no comment button on someone else\'s PR', (await card.locator('text=Check comments').count()) === 0)
  await page.click('#tab-mine')
  await page.locator('article.pr').first().locator('text=Check comments').click()
  await page.waitForTimeout(300)
  check('Check comments sends the comments action', launched.at(-1)?.action === 'comments', JSON.stringify(launched))
  await page.click('#tab-toReview')
  await page.click('.side a[data-nav=orgsignals]')
  await page.waitForSelector('#tab-signals[aria-selected=true]', { state: 'attached' })
  check('OrgSignals tab opens', (await page.getAttribute('#tab-signals', 'aria-selected')) === 'true' || (await page.locator('.sprint, [data-category]').count()) > 0)
  if (process.env.SHOT_DIR) await page.screenshot({ path: path.join(process.env.SHOT_DIR, 'dashboard.png') })

  await page.click('.side a[data-nav=settings]')
  await page.waitForSelector('#settings-dialog[open]')
  check('menu opens Settings', (await page.locator('#settings-dialog[open]').count()) === 1)
  check('Settings is a page, not a pop-up', !(await page.evaluate(() => document.getElementById('settings-dialog')?.matches(':modal'))) && !(await page.locator('article.pr').first().isVisible()))
  if (process.env.SHOT_DIR) await page.screenshot({ path: path.join(process.env.SHOT_DIR, 'settings.png') })
  await page.click('.side a[data-nav=pr]')
  await page.waitForSelector('article.pr')
  check('menu returns to PRs', await page.locator('article.pr').first().isVisible())
  const jira = page
  await page.click('.side a[data-nav=jira]')
  await jira.waitForSelector('.issue')
  check('Jira board renders', (await jira.locator('.column').count()) === 1 && (await jira.locator('.issue').count()) === 1)
  if (process.env.SHOT_DIR) await jira.screenshot({ path: path.join(process.env.SHOT_DIR, 'board.png') })
  await jira.locator('.issue >> text=Assess').click()
  await jira.waitForTimeout(300)
  check('Assess sends the ticket key', launched.at(-1)?.action === 'assess' && launched.at(-1)?.key === 'TRF-1', JSON.stringify(launched.at(-1)))
  await jira.click('[data-view=dashboard]')
  await jira.waitForSelector('.chart')
  check('dashboard charts the sprint', (await jira.locator('.chart').count()) === 4 && (await jira.locator('text=crawler').count()) === 1)
  if (process.env.SHOT_DIR) await jira.screenshot({ path: path.join(process.env.SHOT_DIR, 'stats.png') })
  await jira.click('[data-view=list]')
  check('Jira rows render', (await jira.locator('#rows tr').count()) === 1)
  check('ticket text is not parsed as HTML', (await jira.locator('#rows img, #board img').count()) === 0)
  if (process.env.SHOT_DIR) await jira.screenshot({ path: path.join(process.env.SHOT_DIR, 'jira.png') })
  await page.click('.side a[data-nav=sessions]')
  await page.waitForSelector('#rows tr')
  check('Claude Sessions lists sessions, as text', (await page.locator('#rows tr').count()) === 2 && (await page.locator('#rows b').count()) === 0)
  check('archived sessions are folded away', (await page.locator('text=Old one').count()) === 0)
  await page.click('text=Archived (1)')
  check('the group opens', (await page.locator('text=Old one').count()) === 1)
  if (process.env.SHOT_DIR) await page.screenshot({ path: path.join(process.env.SHOT_DIR, 'sessions.png') })
  check('no console errors', errors.length === 0, errors.join(' | '))
} finally {
  await browser.close()
  server.close()
  rmSync(dir, { recursive: true, force: true })
}
process.exit(failures ? 1 : 0)
