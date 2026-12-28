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
    '/api/jira': () => [{ key: 'TRF-1', url: 'https://x/browse/TRF-1', summary: '<img src=x onerror=alert(1)>', status: 'Open', type: 'Task', priority: 'High', points: 3, sprint: 'SP1', assignee: 'me', fixVersions: [], updated: '2026-12-01T00:00:00Z' }],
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
  if (await page.locator('#settings-dialog[open]').count()) await page.keyboard.press('Escape')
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
  await card.locator('text=Review in Terminal').click()
  await page.waitForTimeout(300)
  check('Review in Terminal sends repo and number', launched.length === 1 && /^[^/]+\/[^/]+$/.test(launched[0].repo) && launched[0].number > 0, JSON.stringify(launched))
  check('card has Open in Claude app', (await card.locator('text=Open in Claude app').count()) === 1)
  await page.click('#tab-signals')
  check('OrgSignals tab opens', (await page.getAttribute('#tab-signals', 'aria-selected')) === 'true' || (await page.locator('.sprint, [data-category]').count()) > 0)
  if (process.env.SHOT_DIR) await page.screenshot({ path: path.join(process.env.SHOT_DIR, 'dashboard.png') })

  const [jira] = await Promise.all([context.waitForEvent('page'), page.click('a[href="/web/jira.html"]')])
  jira.on('pageerror', (e) => errors.push(String(e)))
  jira.on('console', (m) => m.type() === 'error' && errors.push(m.text()))
  await jira.waitForSelector('#rows tr')
  check('Jira rows render', (await jira.locator('#rows tr').count()) === 1)
  check('ticket text is not parsed as HTML', (await jira.locator('#rows img').count()) === 0)
  if (process.env.SHOT_DIR) await jira.screenshot({ path: path.join(process.env.SHOT_DIR, 'jira.png') })
  check('no console errors', errors.length === 0, errors.join(' | '))
} finally {
  await browser.close()
  server.close()
  rmSync(dir, { recursive: true, force: true })
}
process.exit(failures ? 1 : 0)
