/**
 * Loads the extension unpacked into a real Chromium and drives it.
 *
 * Copy this into the project (usually `tools/verify-extension.mjs`), point
 * EXTENSIONS at the directories, and replace `verify()` with the checks that
 * matter. Everything above that line is the part that is the same every time.
 *
 *   npm install -D @playwright/test && npx playwright install chromium
 *   node tools/verify-extension.mjs [--headed]
 *   SHOT=card.png node tools/verify-extension.mjs   # also save a screenshot of one PR's comments
 */

import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { chromium } from '@playwright/test'

import { sprintAt, sprintsOfYear, windowFor } from '../lib/sprint.js'
import { loadFixture } from './fixture.mjs'

const ROOT = path.dirname(fileURLToPath(new URL('.', import.meta.url)))

/** Directories to load, by the `name` in each manifest. */
const EXTENSIONS = {
  'My Dashboard': process.env.EXTENSION_DIR ?? ROOT,
}

const HEADED = process.argv.includes('--headed')

let checks = 0
let failures = 0

/**
 * @param {string} label
 * @param {boolean} condition
 * @param {string} [detail]
 */
function check(label, condition, detail = '') {
  checks += 1
  if (condition) console.log(`  ✔ ${label}`)
  else {
    failures += 1
    console.log(`  ✘ ${label}${detail ? ` — ${detail}` : ''}`)
  }
}

/**
 * An unpacked extension's id is only knowable at runtime. It is the host of the
 * service worker's URL — but with more than one extension loaded, worker order
 * is not stable, so each candidate is confirmed by reading its manifest.
 *
 * @param {import('@playwright/test').BrowserContext} context
 * @param {string} name
 * @returns {Promise<string>}
 */
async function extensionId(context, name) {
  const deadline = Date.now() + 15_000
  while (Date.now() < deadline) {
    for (const worker of context.serviceWorkers()) {
      const id = new URL(worker.url()).host
      const page = await context.newPage()
      try {
        const response = await page.goto(`chrome-extension://${id}/manifest.json`)
        if (JSON.parse((await response?.text()) ?? '{}').name === name) return id
      } finally {
        await page.close()
      }
    }
    await new Promise((resolve) => setTimeout(resolve, 250))
  }
  throw new Error(`no service worker registered for extension "${name}" — check the card at chrome://extensions`)
}

/**
 * Opens a page and fails the run on any console error or uncaught exception —
 * which is how a CSP rejection and a bad import path both announce themselves.
 *
 * @param {import('@playwright/test').BrowserContext} context
 * @param {string} url
 */
async function openPage(context, url) {
  const page = await context.newPage()
  /** @type {string[]} */
  const errors = []
  page.on('pageerror', (error) => errors.push(String(error)))
  page.on('console', (message) => {
    if (message.type() === 'error') errors.push(message.text())
  })
  await page.goto(url)
  return { page, errors }
}

// ---------------------------------------------------------------------------
// Replace everything below with the checks for this extension.
// ---------------------------------------------------------------------------

/**
 * The GitHub API is replayed from a captured response (FIXTURE, default the
 * sanitised sample in tests/fixtures) so the run needs no token. Capture a real
 * one with:  gh api graphql --input <(node tools/print-query.mjs) > /tmp/d.json
 */
const FIXTURE = process.env.FIXTURE ?? path.join(ROOT, 'tests/fixtures/dashboard.json')

/**
 * @param {import('@playwright/test').BrowserContext} context
 * @param {string} id
 */
async function verify(context, id) {
  console.log('\nPR Tracker')
  const { readFileSync } = await import('node:fs')
  const fixture = loadFixture(FIXTURE)
  /** @type {string[]} */
  const authHeaders = []
  let mode = 'ok'
  /** @type {string[]} */
  const watchedQueries = []
  /** @type {string[]} */
  const singleQueries = []
  /** @type {Record<string, unknown>} */
  let singleOverride = {}
  let singleState = 'OPEN'
  /** The sprint searches (OrgSignals tab): search string prefix → PRs. Empty until the OrgSignals checks. */
  /** @type {Record<string, any[]>} */
  let sprintPRs = {}
  await context.route('https://api.github.com/graphql', async (route) => {
    authHeaders.push(route.request().headers().authorization ?? '')
    const body = JSON.parse(route.request().postData() ?? '{}')
    if (String(body.query).includes('query Sprint')) {
      const q = String(body.variables?.q ?? '')
      const key = q.includes('reviewed-by:') ? 'reviewed' : q.includes('created:') ? 'created' : q.includes('merged:') ? 'merged' : 'open'
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ data: { viewer: fixture.data.viewer, search: { issueCount: 0, pageInfo: { hasNextPage: false, endCursor: null }, nodes: sprintPRs[key] ?? [] } } }) })
    }
    if (mode === 'jenkins-hidden') {
      // What a fine-grained token gets: no build data on any PR, plus an error on it.
      const strip = (/** @type {any} */ search) => ({ ...search, nodes: search.nodes.map((/** @type {any} */ n) => ({ ...n, head: { nodes: [{ commit: { statusCheckRollup: null } }] } })) })
      const d = fixture.data
      const errors = d.mine.nodes.map((/** @type {any} */ _, /** @type {number} */ i) => ({ type: 'FORBIDDEN', message: 'Resource not accessible by personal access token', path: ['mine', 'nodes', i, 'head', 'nodes', 0, 'commit', 'statusCheckRollup'] }))
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ data: { ...d, mine: strip(d.mine), requested: strip(d.requested), reviewed: strip(d.reviewed) }, errors }) })
    } else if (mode === 'saml-partial') {
      const empty = { ...fixture.data, mine: { issueCount: 0, nodes: [] }, requested: { issueCount: 0, nodes: [] }, reviewed: { issueCount: 0, nodes: [] } }
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ data: empty, errors: [{ type: 'FORBIDDEN', message: 'Resource protected by organization SAML enforcement.' }] }) })
    } else if (mode === 'sso') {
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ errors: [{ message: 'Resource protected by organization SAML enforcement.' }] }) })
    } else {
      // Watched repos: GitHub would return their open PRs under the `watched` alias.
      const vars = JSON.parse(route.request().postData() ?? '{}').variables ?? {}
      // A card's own Refresh asks for one PR by node id.
      if ('id' in vars) {
        const node = [...fixture.data.mine.nodes, ...fixture.data.requested.nodes, ...fixture.data.reviewed.nodes].find((/** @type {any} */ n) => n.id === vars.id)
        singleQueries.push(vars.id)
        return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ data: { viewer: fixture.data.viewer, rateLimit: fixture.data.rateLimit, node: node && { ...node, ...singleOverride, state: singleState } } }) })
      }
      // One request per list now; the watched list is its own request.
      const watched = 'watched' in vars ? { watched: { issueCount: 1, nodes: [{ ...fixture.data.mine.nodes[0], id: 'WATCHED1', number: 900, title: 'Someone else\'s change', author: { login: 'dave', __typename: 'User' } }] } } : {}
      if ('watched' in vars) watchedQueries.push(vars.watched)
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ...fixture, data: { ...fixture.data, ...watched } }) })
    }
  })

  const { page, errors } = await openPage(context, `chrome-extension://${id}/pages/app.html`)
  await page.waitForSelector('#empty:not([hidden])', { state: 'attached' })
  await page.waitForSelector('#settings-dialog[open]')
  check('page loads with no console errors', errors.length === 0, errors[0])
  check('first run opens Settings (no token yet)', await page.isVisible('#settings'))
  const modal = () => page.evaluate(() => /** @type {HTMLDialogElement} */ (document.getElementById('settings-dialog')).matches(':modal'))
  check('Settings is a page, not a pop-up', !(await modal()) && !(await page.isVisible('#refresh')))
  await page.click('.side a[data-nav=pr]')
  await page.waitForSelector('#refresh', { state: 'visible' })
  check('PR in the menu leaves it', await page.isVisible('#refresh'))
  await page.click('.side a[data-nav=settings]')
  await page.waitForSelector('#settings-dialog[open]')
  check('it takes the page flow, not a floating box', await page.evaluate(() => getComputedStyle(/** @type {Element} */ (document.getElementById('settings-dialog'))).position === 'static'))
  check('Settings in the menu opens it again', await page.isVisible('#jira-url'))
  check('Settings has no Jenkins job link field', (await page.locator('#jenkins').count()) === 0)
  check('no request made without a token', authHeaders.length === 0)

  await page.fill('#token', 'test-token')
  await page.click('#settings button[type=submit]')
  // attached, not visible: every PR may be inside the collapsed Stale group
  await page.waitForSelector('article.pr', { state: 'attached' })
  check('token is sent as Bearer', authHeaders[0] === 'Bearer test-token', authHeaders[0])
  check('settings form closes after save', !(await page.isVisible('#settings')))
  check('token field is cleared after save', (await page.inputValue('#token')) === '')
  // Relative times age while the page sits open: backdate every stamp by 5 min, as if
  // time had passed, and bring the tab back to the front.
  const aged = await page.evaluate(() => {
    for (const el of document.querySelectorAll('[data-ago]')) {
      const e = /** @type {HTMLElement} */ (el)
      e.dataset.ago = new Date(Date.parse(e.dataset.ago ?? '') - 5 * 60_000).toISOString()
    }
    document.dispatchEvent(new Event('visibilitychange'))
    return { fetched: document.getElementById('fetched')?.textContent, stamped: document.querySelectorAll('[data-ago]').length }
  })
  check('"updated …" keeps counting without a click', aged.fetched === 'updated 5m ago', JSON.stringify(aged))
  check('card and comment times are kept current too', aged.stamped > 3, `${aged.stamped} stamped`)

  const data = fixture.data
  const nMine = data.mine.nodes.length
  const reviewIds = new Set([...data.requested.nodes, ...data.reviewed.nodes].map((/** @type {any} */ n) => n.id))
  check('To-review count matches', (await page.textContent('#n-toReview')) === String(reviewIds.size))
  check('My-PRs count matches', (await page.textContent('#n-mine')) === String(nMine))
  check('To-review tab renders its PRs', (await page.locator('article.pr').count()) === reviewIds.size)

  await page.click('#tab-mine')
  check('My PRs tab renders its PRs', (await page.locator('article.pr').count()) === nMine)

  // Jenkins: a chip per PR that has a build, linking to it, without toggling the card.
  const expectedBuilds = await page.evaluate(async () => {
    const { snapshot } = await chrome.storage.local.get('snapshot')
    return /** @type {any} */ (snapshot).mine.filter((/** @type {any} */ p) => p.build).length
  })
  const statusChips = page.locator('.chip.build:not(.b-unknown)')
  check('a Jenkins chip on every PR with a build', (await statusChips.count()) === expectedBuilds, `${await statusChips.count()} vs ${expectedBuilds}`)
  check('no guessed CI Jenkins link while builds are visible', (await page.locator('.chip.b-unknown:not([href*="/search/?q="])').count()) === 0)
  if (expectedBuilds) {
    const firstBuild = page.locator('a.chip.build').first()
    check('the chip links to Jenkins', /jenkins/i.test((await firstBuild.getAttribute('href')) ?? ''))
    const card = page.locator('article.pr').filter({ has: firstBuild }).first().locator('details')
    const openBefore = await card.evaluate((d) => /** @type {HTMLDetailsElement} */ (d).open)
    const [popup] = await Promise.all([context.waitForEvent('page'), firstBuild.click()])
    await popup.close()
    check('clicking the chip opens Jenkins without toggling the card', (await card.evaluate((d) => /** @type {HTMLDetailsElement} */ (d).open)) === openBefore)
  }

  // Deployment repos: a link to their own Jenkins's search, whatever GitHub shows.
  const deployCount = await page.evaluate(async () => {
    const { deployJenkinsLink } = await import('../lib/store.js')
    const { snapshot } = await chrome.storage.local.get('snapshot')
    return /** @type {any[]} */ (/** @type {any} */ (snapshot).mine).filter((p) => !p.build && deployJenkinsLink(p)).length
  })
  const deployChips = page.locator('a.chip.b-unknown[href*="/search/?q="]')
  check('deployment PRs link to their Jenkins (prod-deploy / prod-infra / np-deploy)', (await deployChips.count()) === deployCount, `${await deployChips.count()} vs ${deployCount}`)

  // Grouping: one section per service, stale PRs in a collapsed group at the end.
  const expectedGroups = await page.evaluate(async () => {
    const { groupPRs } = await import('../lib/group.js')
    const { snapshot } = await chrome.storage.local.get('snapshot')
    const g = groupPRs(/** @type {any} */ (snapshot).mine)
    return { services: g.services.map((x) => x.name), stale: g.stale.length }
  })
  const shownGroups = await page.locator('section.group').evaluateAll((els) => els.map((e) => /** @type {HTMLElement} */ (e).dataset.group))
  check('PRs are grouped by service, most urgent first', JSON.stringify(shownGroups) === JSON.stringify(expectedGroups.services), `${shownGroups} vs ${expectedGroups.services}`)
  const shownOrder = await page.locator('section.group article.pr').evaluateAll((els) => els.map((e) => /** @type {HTMLElement} */ (e).dataset.id))
  const expectedOrder = await page.evaluate(async () => {
    const { groupPRs } = await import('../lib/group.js')
    const { snapshot } = await chrome.storage.local.get('snapshot')
    return groupPRs(/** @type {any[]} */ (/** @type {any} */ (snapshot).mine)).services.flatMap((g) => g.prs.map((/** @type {any} */ p) => p.id))
  })
  check('PRs with unfixed comments come first, then commented, newest first', JSON.stringify(shownOrder) === JSON.stringify(expectedOrder))
  const staleBox = page.locator('details.group.stale')
  if (expectedGroups.stale) {
    check('stale PRs sit in a Stale group', (await staleBox.locator('article.pr').count()) === expectedGroups.stale)
    check('Stale group starts collapsed', !(await staleBox.evaluate((d) => /** @type {HTMLDetailsElement} */ (d).open)))
    check('Stale group is last', await page.locator('main > :last-child').evaluate((e) => e.classList.contains('stale')))
    await staleBox.locator(':scope > summary').click() // open it so the checks below can reach every card
  } else {
    check('no Stale group when nothing is stale', (await staleBox.count()) === 0)
  }
  const noHuman = await page.locator('article.pr .tally .chip', { hasText: 'No human comments' }).count()
  check('PRs without human comments are labelled', noHuman > 0)
  // Approvals, for every My PR: the row says exactly what the snapshot says.
  const expectedApprovals = await page.evaluate(async () => {
    const { shortLogin } = await import('../lib/notify.js')
    const { snapshot } = await chrome.storage.local.get('snapshot')
    return /** @type {any[]} */ (/** @type {any} */ (snapshot).mine).map((p) => {
      const n = (/** @type {string[]} */ l) => l.map((x) => (x.startsWith('@') ? `${x.slice(1)} (team)` : shortLogin(x, p.repo))).join(', ')
      const a = p.approvals
      const parts = [a.approvedBy.length ? `Approved by ${n(a.approvedBy)}` : '', a.changesBy.length ? `Changes requested by ${n(a.changesBy)}` : '', a.waitingOn.length ? `Waiting on ${n(a.waitingOn)}` : '']
      const any = parts.some(Boolean)
      return { id: p.id, text: any ? parts.filter(Boolean).join('') : p.isDraft ? '' : 'No reviewer requested yet' }
    })
  })
  const shownApprovals = await page.locator('article.pr').evaluateAll((els) => els.map((e) => ({ id: /** @type {HTMLElement} */ (e).dataset.id, text: e.querySelector('.approvals')?.textContent ?? '' })))
  const approvalMismatch = expectedApprovals.filter((x) => shownApprovals.find((y) => y.id === x.id)?.text !== x.text)
  check('My PRs say who approved, who wants changes and whose review is pending', approvalMismatch.length === 0, JSON.stringify(approvalMismatch[0]))
  if (!process.env.FIXTURE) {
    const row = page.locator('article.pr', { hasText: '#101 ' }).locator('.approvals')
    check('bots are left out, teams and hidden teams are named', ((await row.textContent()) ?? '') === 'Approved by erinChanges requested by carolWaiting on dave, Backend Leads (team), a team', (await row.textContent()) ?? '')
  }

  // Expand the first PR with findings and check one finding's anatomy.
  const withFindings = page.locator('article.pr').filter({ has: page.locator('.findings li') }).first()
  await withFindings.locator('summary').click()
  // Layout: an open PR must not push the list into the Updates panel.
  await page.setViewportSize({ width: Number(process.env.VW ?? 1300), height: 900 })
  await page.locator('article.pr details:not([open]) > summary').evaluateAll((els) => els.forEach((e) => /** @type {HTMLElement} */ (e).click()))
  const gap = await page.evaluate(() => {
    const inbox = /** @type {HTMLElement} */ (document.querySelector('.inbox')).getBoundingClientRect()
    const content = /** @type {HTMLElement} */ (document.querySelector('.content')).getBoundingClientRect()
    let right = content.right
    let culprit = ''
    for (const e of document.querySelectorAll('.content *')) {
      // content scrolled inside a code block or table is clipped, not overflowing
      if (e.parentElement?.closest('pre, table')) continue
      const r = e.getBoundingClientRect()
      if (r.width && r.right > right) { right = r.right; culprit = `${e.tagName}.${e.className}` }
    }
    return { gap: Math.round(inbox.left - right), culprit, inboxWidth: Math.round(inbox.width) }
  })
  if (process.env.SHOT_LAYOUT) await page.screenshot({ path: process.env.SHOT_LAYOUT })
  check('open PRs keep their gap to the Updates panel', gap.gap >= 16 && gap.inboxWidth >= 300, JSON.stringify(gap))
  const first = withFindings.locator('.finding').first()
  check('finding shows a status', ((await first.locator('.status').textContent()) ?? '').length > 0)
  check('finding shows its author', ((await first.locator('.who').textContent()) ?? '').length > 0)
  check('finding shows evidence', ((await first.locator('.evidence-text').textContent()) ?? '').length > 0)
  check('finding shows an avatar', (await first.locator('.f-head .avatar').count()) === 1)
  check('comments sit under a group heading', ((await withFindings.locator('.f-group').first().textContent()) ?? '').includes('·'))
  check('finding links to GitHub', ((await first.locator('a.when').getAttribute('href')) ?? '').startsWith('https://github.com/'))
  if (process.env.SHOT) await withFindings.screenshot({ path: process.env.SHOT })
  check('bot comments are not listed', (await page.locator('.finding .who', { hasText: 'productivity-tools-services' }).count()) === 0)

  // Fixed comments start folded to one line; clicking the header opens them.
  const fixedItem = page.locator('.finding.fixed').first()
  if (await fixedItem.count()) {
    check('fixed comments start folded', (await fixedItem.getAttribute('class'))?.includes('folded') === true && (await fixedItem.locator('.body').isHidden()) && (await fixedItem.locator('.preview').isVisible()))
    check('unfixed comments stay open', (await page.locator('.finding:not(.fixed):not(.no-action).folded').count()) === 0)
    check('no-action comments start folded too', (await page.locator('.finding.no-action:not(.folded)').count()) === 0)
    const fixedId = await fixedItem.getAttribute('data-id')
    await fixedItem.locator('.f-head .who').click()
    check('clicking a folded comment opens it', await page.locator(`.finding[data-id="${fixedId}"] .body`).isVisible())
    await page.click('#tab-toReview')
    await page.click('#tab-mine')
    check('it stays open across a repaint', await page.locator(`.finding[data-id="${fixedId}"] .body`).isVisible())
    await page.locator(`.finding[data-id="${fixedId}"] .f-head .who`).click()
    check('and folds again on a second click', await page.locator(`.finding[data-id="${fixedId}"] .body`).isHidden())
  }

  // Comments render like GitHub (bodyHTML), and hostile HTML is neutralised.
  if (await page.locator('.markdown-body table').count()) {
    check('comments render GitHub formatting (code, tables)', (await page.locator('.markdown-body code').count()) > 0)
    const pwned = await page.evaluate(() => /** @type {any} */ (window).__pwned ?? null)
    check('no script, event handler or javascript: link survives', pwned === null && (await page.locator('.markdown-body script, .markdown-body [onerror], .markdown-body a[href^="javascript:"]').count()) === 0, String(pwned))
    const styled = await page.locator('.markdown-body span', { hasText: 'styled' }).first().getAttribute('class')
    check("a comment keeps GitHub's formatting classes only, never the page's own", styled === 'pl-k', String(styled))
    check('relative GitHub links point at github.com and open in a new tab', (await page.locator('.markdown-body a', { hasText: 'relative' }).first().getAttribute('href')) === 'https://github.com/gdncomm/api/pull/1')
  }
  if (await page.locator('.conversation li').count()) {
    check('thread replies show under the comment', ((await page.locator('.conversation li').first().textContent()) ?? '').length > 0)
  }

  // Manual "No action needed" on an unfixed comment: recount, survive reload, undo.
  const firstUnfixed = page.locator('article.pr').filter({ has: page.locator('.chip.c-pending') }).first()
  if (await firstUnfixed.count()) {
    // Pin by id: once its only unfixed comment is marked, a "has unfixed" locator would jump to another card.
    const unfixedCard = page.locator(`article.pr[data-id="${await firstUnfixed.getAttribute('data-id')}"]`)
    if (!(await unfixedCard.locator('details').evaluate((d) => /** @type {HTMLDetailsElement} */ (d).open))) await unfixedCard.locator('summary').click()
    const pendingBefore = await unfixedCard.locator('.finding[data-status=open], .finding[data-status=replied], .finding[data-status=commit-after]').count()
    const target = unfixedCard.locator('.finding').filter({ has: page.locator('button.mark', { hasText: 'No action needed' }) }).first()
    const id = await target.getAttribute('data-id')
    await target.locator('button.mark').click()
    const marked = page.locator(`.finding[data-id="${id}"]`)
    check('marking a comment switches it to No action needed', (await marked.locator('.status').textContent()) === 'No action needed')
    check('and folds it', (await marked.getAttribute('class'))?.includes('folded') === true)
    check('the PR stops counting it as unfixed', (await unfixedCard.locator('.finding[data-status=open], .finding[data-status=replied], .finding[data-status=commit-after]').count()) === pendingBefore - 1)
    const stored = await page.evaluate(() => chrome.storage.local.get('overrides'))
    check('the mark is saved', Object.keys(stored.overrides ?? {}).length === 1)
    await marked.locator('button.mark', { hasText: 'Undo' }).click()
    check('undo restores it', (await unfixedCard.locator('.finding[data-status=open], .finding[data-status=replied], .finding[data-status=commit-after]').count()) === pendingBefore)
  } else {
    check('fixture has an unfixed comment to mark', false)
  }

  // The [hidden] trap: filter must actually hide cards.
  await page.check('#only-pending')
  const pendingCards = await page.locator('article.pr').count()
  const expected = await page.evaluate(async () => {
    const { snapshot } = await chrome.storage.local.get('snapshot')
    return /** @type {any} */ (snapshot).mine.filter((/** @type {any} */ p) => p.counts.pending > 0).length
  })
  check('"only unfixed" filter hides the rest', pendingCards === expected, `${pendingCards} vs ${expected}`)

  await page.reload()
  await page.waitForSelector('#list')
  await page.waitForTimeout(300)
  check('tab + filter survive reload', (await page.getAttribute('#tab-mine', 'aria-selected')) === 'true' && (await page.isChecked('#only-pending')))
  check('snapshot survives reload without refetch', (await page.locator('article.pr').count()) === expected)

  const badge = await context.serviceWorkers()[0].evaluate(() => chrome.action.getBadgeText({}))
  const requested = data.requested.nodes.length
  check('badge shows review-requested count', badge === (requested ? String(requested) : ''), JSON.stringify(badge))

  // The toolbar pop-up: a compact list from the stored snapshot (opened here as a tab, 400 px wide like the real one).
  const manifest = await page.evaluate(() => chrome.runtime.getManifest())
  check('the toolbar button opens the mini pop-up', manifest.action?.default_popup === 'pages/popup.html')
  const { page: popup, errors: popupErrors } = await openPage(context, `chrome-extension://${id}/pages/popup.html`)
  await popup.setViewportSize({ width: 400, height: 580 })
  await popup.waitForSelector('#list .row, #empty:not([hidden])')
  const expectRows = await popup.evaluate(async () => {
    const { groupPRs } = await import('../lib/group.js')
    const snapshot = /** @type {any} */ ((await chrome.storage.local.get('snapshot')).snapshot)
    return Object.fromEntries(['toReview', 'mine'].map((tab) => [tab, groupPRs(snapshot[tab], Date.now(), snapshot.viewer).services.flatMap((g) => g.prs).map((/** @type {any} */ p) => p.id)]))
  })
  await popup.click('#tab-toReview')
  const popupIds = async () => popup.locator('#list .row').evaluateAll((rows) => rows.map((r) => /** @type {HTMLElement} */ (r).dataset.id))
  check('the pop-up lists To review in the full page\'s order, stale ones left out', JSON.stringify(await popupIds()) === JSON.stringify(expectRows.toReview) && (await popup.textContent('#n-toReview')) === String(reviewIds.size))
  check('each row opens the PR on GitHub in a new tab', (await popup.locator('#list a.row[href^="https://github.com/"][target="_blank"]').count()) === expectRows.toReview.length)
  await popup.click('#tab-mine')
  check('My PRs too', JSON.stringify(await popupIds()) === JSON.stringify(expectRows.mine))
  check('it fits the pop-up width', await popup.evaluate(() => document.documentElement.scrollWidth <= 400))
  const callsBefore = authHeaders.length
  await popup.click('#refresh')
  await popup.waitForFunction(() => document.getElementById('fetched')?.textContent === 'updated just now' && !(/** @type {HTMLButtonElement} */ (document.getElementById('refresh'))).disabled, null, { timeout: 15000 }).catch(() => {})
  check('↻ refreshes through the worker', authHeaders.length > callsBefore && ((await popup.textContent('#fetched')) ?? '') === 'updated just now')
  const appTabs = () => worker0.evaluate((url) => chrome.runtime.getContexts({ contextTypes: [chrome.runtime.ContextType.TAB], documentUrls: [url] }).then((t) => t.length), `chrome-extension://${id}/pages/app.html`)
  const worker0 = context.serviceWorkers()[0]
  const tabsBefore = await appTabs()
  const closed = popup.waitForEvent('close', { timeout: 5000 }).then(() => true, () => false)
  await popup.click('#open-full')
  const wasClosed = await closed
  const tabsAfter = await appTabs()
  check('"Open full page" brings up the dashboard tab already open, and closes the pop-up', wasClosed && tabsAfter === tabsBefore && tabsBefore === 1, JSON.stringify({ wasClosed, tabsBefore, tabsAfter }))
  check('the pop-up has no console errors', popupErrors.length === 0, popupErrors[0])

  // The real toolbar pop-up (not a tab): Chrome sizes it to the document, so it must keep one size.
  await worker0.evaluate(async () => {
    const { snapshot } = /** @type {any} */ (await chrome.storage.local.get('snapshot'))
    snapshot.toReview[0] = { ...snapshot.toReview[0], title: 'A very long pull request title that goes on and on well past the width of the pop-up window '.repeat(3) }
    await chrome.storage.local.set({ snapshot })
  })
  await page.bringToFront()
  // Headless Chromium can't open it; --headed can. The page reaches the open pop-up's window.
  const sizes = await page.evaluate(async () => {
    if ((await chrome.action.openPopup().then(() => 'ok', () => 'no')) !== 'ok') return null
    for (let i = 0; i < 50 && !chrome.extension.getViews({ type: 'popup' })[0]?.document.querySelector('#list .row'); i++) await new Promise((r) => setTimeout(r, 100))
    const w = chrome.extension.getViews({ type: 'popup' })[0]
    if (!w) return null
    const size = () => `${w.innerWidth}x${w.innerHeight} scroll ${w.document.documentElement.scrollWidth}x${w.document.documentElement.scrollHeight}`
    const tab = (/** @type {string} */ name) => /** @type {HTMLElement} */ (w.document.querySelector(`#tab-${name}`)).click()
    tab('toReview')
    await new Promise((r) => setTimeout(r, 300))
    const a = size()
    tab('mine')
    await new Promise((r) => setTimeout(r, 300))
    const b = size()
    w.close()
    return [a, b]
  })
  // Width 400 and nothing wider; Chrome may cap the height to the screen, so only sameness is checked there.
  const flat = (/** @type {string} */ v) => { const [w, , sw] = v.split(/x| scroll |x/).map(Number); return { w, sw } }
  if (sizes) check('the real pop-up keeps one size across tabs, long titles included', sizes[0] === sizes[1] && flat(sizes[0]).sw <= flat(sizes[0]).w && flat(sizes[0]).w <= 416, sizes.join(' / '))
  else console.log('  (skipped: headless Chromium does not open the toolbar pop-up; run with --headed)')

  // Updates → notifications. Serve a second response with one new human
  // comment on my first PR, and check the worker raised a notification for it.
  const worker = context.serviceWorkers()[0]
  const before = await worker.evaluate(() => chrome.notifications.getAll())
  const logo = await page.evaluate(() => { const img = /** @type {HTMLImageElement | null} */ (document.querySelector('.bar h1 img.logo')); return img ? img.complete && img.naturalWidth > 0 : false })
  check('the header shows the extension icon', logo)
  check('no notifications on the first fetch', Object.keys(before).length === 0, JSON.stringify(before))
  const updated = structuredClone(fixture)
  const target = updated.data.mine.nodes[0]
  target.reviewThreads.nodes.push({
    id: 'T-new', isResolved: false, isOutdated: false, path: 'src/New.java', line: 7, resolvedBy: null,
    comments: { nodes: [{ id: 'C-new', author: { login: 'new-reviewer', __typename: 'User' }, body: 'Please handle the empty list.', createdAt: '2099-01-01T00:00:00Z', url: `${target.url}#discussion_rNEW` }] },
  })
  const original = fixture.data
  fixture.data = updated.data
  await page.click('#refresh')
  await page.waitForFunction(() => document.querySelector('#refresh')?.textContent === 'Refresh')
  /** @type {Record<string, unknown>} */
  let shown = {}
  for (let i = 0; i < 20 && Object.keys(shown).length === 0; i++) {
    await page.waitForTimeout(150)
    shown = await worker.evaluate(() => chrome.notifications.getAll())
  }
  const ids = Object.keys(shown)
  check('a new comment raises exactly one notification', ids.length === 1, JSON.stringify(ids))
  check('notification opens the comment on GitHub', ids[0]?.startsWith(`${target.url}#discussion_rNEW|`), ids[0])

  // The Updates panel keeps the same event, unread, and clicking it marks it read.
  await page.setViewportSize({ width: 1400, height: 900 })
  const item = page.locator('#inbox-list li').first()
  await item.waitFor()
  check('Updates panel sits on the right and lists the new comment', (await page.isVisible('#inbox')) && ((await item.textContent()) ?? '').includes('New comment'))
  const side = await item.locator('.i-side').textContent()
  check('it says whether it is my PR or one to review', side === 'My PR', `${side}`) // target is from mine
  check('it is unread, with a count in the header', (await item.getAttribute('class'))?.includes('unread') === true && (await page.textContent('#unread')) === '1')
  await item.hover()
  await item.locator('.i-read').click()
  check('✓ marks one update read without opening it', !((await item.getAttribute('class')) ?? '').includes('unread') && (await page.isHidden('#unread')) && (await item.locator('.i-read').isHidden()))
  const storedRead = await page.evaluate(async () => /** @type {any[]} */ ((await chrome.storage.local.get('inbox')).inbox)[0].read)
  check('and it stays read', storedRead === true)
  const [tab] = await Promise.all([context.waitForEvent('page'), item.locator('a').click()])
  check('clicking it opens the comment', tab.url().includes('discussion_rNEW'))
  await tab.close()
  check('and marks it read', !((await item.getAttribute('class')) ?? '').includes('unread') && (await page.isHidden('#unread')))
  const inboxBefore = await page.locator('#inbox-list li').count()
  await item.hover()
  await item.locator('.i-remove').click()
  check('an update can be deleted on its own', (await page.locator('#inbox-list li').count()) === inboxBefore - 1)
  const stored = await page.evaluate(async () => /** @type {unknown[]} */ ((await chrome.storage.local.get('inbox')).inbox).length)
  check('and stays deleted', stored === inboxBefore - 1, `${stored}`)

  // A long unbroken title (real repo names) must wrap, not scroll the panel sideways.
  await page.evaluate(async () => {
    const { inbox } = /** @type {any} */ (await chrome.storage.local.get('inbox'))
    const long = { key: 'long', url: 'https://github.com/gdncomm/x/pull/1', title: 'gdncomm/nonprod-infra-gdn-bq-growth-with-a-very-long-repository-name#12 Terraform_variables_for_the_new_dataset', context: 'x', message: 'y', side: 'toReview', at: new Date().toISOString(), read: false }
    await chrome.storage.local.set({ inbox: [long, ...inbox] })
  })
  await page.locator('#inbox-list li[data-key="long"]').waitFor()
  await page.locator('#inbox-list li[data-key="long"]').hover()
  const sideways = await page.evaluate(() => {
    const list = /** @type {HTMLElement} */ (document.querySelector('#inbox-list'))
    const panel = /** @type {HTMLElement} */ (document.querySelector('.inbox'))
    return { list: list.scrollWidth - list.clientWidth, panel: panel.scrollWidth - panel.clientWidth }
  })
  check('the Updates panel never scrolls sideways', sideways.list <= 0 && sideways.panel <= 0, JSON.stringify(sideways))

  // A card's own ↻ fetches just that PR.
  await page.click('#tab-mine')
  const card101 = page.locator('article.pr', { hasText: '#101 ' })
  singleOverride = { title: 'Add caching to product lookup (rebased)' }
  const listCalls = authHeaders.length
  const wasOpen = await card101.locator('details').evaluate((d) => /** @type {HTMLDetailsElement} */ (d).open)
  await card101.locator('.pr-refresh').click()
  await page.waitForFunction(() => [...document.querySelectorAll('article.pr .title')].some((t) => t.textContent?.includes('(rebased)')), null, { timeout: 10000 }).catch(() => {})
  check('↻ on a card refreshes that PR only', singleQueries.length === 1 && authHeaders.length === listCalls + 1 && (await page.locator('article.pr .title', { hasText: '(rebased)' }).count()) === 1, `${singleQueries.length} single, ${authHeaders.length - listCalls} requests`)
  check('and stops spinning once done', (await page.locator('.pr-refresh.spinning').count()) === 0)
  // Nothing changed on GitHub: no storage event, yet the button must settle.
  await page.locator('article.pr', { hasText: '(rebased)' }).locator('.pr-refresh').click()
  await page.waitForTimeout(800)
  check('a refresh that finds no change still stops spinning', (await page.locator('.pr-refresh.spinning, .pr-refresh:disabled').count()) === 0)
  check('without toggling the card open or shut', (await page.locator('article.pr', { hasText: '(rebased)' }).locator('details').evaluate((d) => /** @type {HTMLDetailsElement} */ (d).open)) === wasOpen)
  // A new comment found by a card's ↻ reaches the Updates panel like any refresh.
  const base101 = fixture.data.mine.nodes.find((/** @type {any} */ n) => n.number === 101)
  const threads = structuredClone(base101.reviewThreads)
  threads.nodes.push({
    id: 'T-card', isResolved: false, isOutdated: false, path: 'src/Card.java', line: 3, resolvedBy: null,
    comments: { nodes: [{ id: 'C-card', author: { login: 'card-reviewer', __typename: 'User' }, body: 'Found by a card refresh.', bodyHTML: '<p>Found by a card refresh.</p>', createdAt: '2099-02-01T00:00:00Z', url: `${base101.url}#discussion_rCARD` }] },
  })
  singleOverride = { ...singleOverride, reviewThreads: threads }
  const inboxCount = await page.locator('#inbox-list li').count()
  await page.locator('article.pr', { hasText: '(rebased)' }).locator('.pr-refresh').click()
  await page.waitForFunction((n) => document.querySelectorAll('#inbox-list li').length > n, inboxCount, { timeout: 10000 }).catch(() => {})
  const top = page.locator('#inbox-list li').first()
  check("a card's ↻ puts what it finds in the Updates panel", ((await top.textContent()) ?? '').includes('card-reviewer') && ((await top.getAttribute('class')) ?? '').includes('unread'), (await top.textContent()) ?? '')
  singleState = 'MERGED'
  const mineCount = await page.locator('article.pr').count()
  await page.locator('article.pr', { hasText: '(rebased)' }).locator('.pr-refresh').click()
  await page.waitForFunction((n) => document.querySelectorAll('article.pr').length === n - 1, mineCount, { timeout: 10000 }).catch(() => {})
  check('a merged PR leaves the list, with a note', (await page.locator('article.pr').count()) === mineCount - 1 && ((await page.textContent('#warning')) ?? '').includes('was merged'), (await page.textContent('#warning')) ?? '')
  singleOverride = {}
  singleState = 'OPEN'

  // Clear all: one click arms it, a second deletes every update.
  const listed = await page.locator('#inbox-list li').count()
  await page.click('#inbox-clear')
  check('the first click on Clear all only asks', (await page.locator('#inbox-list li').count()) === listed && ((await page.textContent('#inbox-clear')) ?? '') === `Delete ${listed}?`, (await page.textContent('#inbox-clear')) ?? '')
  await page.click('#inbox-clear')
  await page.waitForFunction(() => document.querySelectorAll('#inbox-list li').length === 0, null, { timeout: 5000 }).catch(() => {})
  const storedInbox = await page.evaluate(async () => /** @type {unknown[]} */ ((await chrome.storage.local.get('inbox')).inbox).length)
  check('the second clears every update, for good', listed > 0 && (await page.locator('#inbox-list li').count()) === 0 && storedInbox === 0 && (await page.isVisible('#inbox-empty')) && (await page.isDisabled('#inbox-clear')), `${listed} listed, ${storedInbox} stored`)
  await page.setViewportSize({ width: 900, height: 900 })
  check('narrow window: panel hidden behind an Updates button', (await page.isHidden('#inbox')) && (await page.isVisible('#toggle-inbox')))
  await page.click('#toggle-inbox')
  check('the button opens it as a drawer', await page.isVisible('#inbox'))
  await page.click('#inbox-close')
  await page.setViewportSize({ width: 1280, height: 720 })

  // Turning notifications off in Settings silences the next update.
  await worker.evaluate(() => chrome.notifications.getAll().then((all) => Promise.all(Object.keys(all).map((id) => chrome.notifications.clear(id)))))
  await page.click('.side a[data-nav=settings]')
  await page.waitForSelector('#settings-dialog[open]')
  await page.uncheck('#notify')
  await page.click('#settings button[type=submit]')
  await page.waitForFunction(() => document.querySelector('#refresh')?.textContent === 'Refresh')
  fixture.data = original // the comment "disappears", then comes back
  await page.click('#refresh')
  await page.waitForFunction(() => document.querySelector('#refresh')?.textContent === 'Refresh')
  fixture.data = updated.data
  await page.click('#refresh')
  await page.waitForFunction(() => document.querySelector('#refresh')?.textContent === 'Refresh')
  await page.waitForTimeout(500)
  const silenced = await worker.evaluate(() => chrome.notifications.getAll())
  check('notifications can be switched off', Object.keys(silenced).length === 0, JSON.stringify(silenced))
  fixture.data = original
  await page.click('#refresh')
  await page.waitForFunction(() => document.querySelector('#refresh')?.textContent === 'Refresh')

  // Watched repos: their PRs join To review, labelled, without a review request.
  await page.click('.side a[data-nav=settings]')
  await page.waitForSelector('#settings-dialog[open]')
  await page.fill('#watched', 'api, https://github.com/acme/web')
  await page.click('#settings button[type=submit]')
  await page.waitForFunction(() => document.querySelector('#refresh')?.textContent === 'Refresh')
  await page.click('#tab-toReview')
  // The watched PR is a copy of a My PR, which may have no unfixed comments.
  if (await page.isChecked('#only-pending')) await page.uncheck('#only-pending')
  await page.waitForSelector('article.pr[data-id="WATCHED1"]', { state: 'attached' })
  check('watched repos are searched by full name', / repo:gdncomm\/api repo:acme\/web$/.test(watchedQueries.at(-1) ?? ''), watchedQueries.at(-1))
  check('a watched PR shows under To review, labelled', ((await page.locator('article.pr[data-id="WATCHED1"] .chip.c-watch').textContent()) ?? '') === 'Watched repo')
  const countWith = Number(await page.textContent('#n-toReview'))
  check('the Watched repos filter appears with its count', (await page.isVisible('#watched-filter')) && (await page.textContent('#n-watched')) === '1')
  await page.uncheck('#show-watched')
  check('unticking it hides watched PRs and drops them from the tab count', (await page.locator('article.pr[data-id="WATCHED1"]').count()) === 0 && Number(await page.textContent('#n-toReview')) === countWith - 1)
  await page.reload()
  await page.waitForSelector('#n-watched:not(:empty)', { state: 'attached' })
  // "Only unfixed" may be remembered from earlier checks; it would hide the PR on its own.
  const pendingOnly = await page.isChecked('#only-pending')
  if (pendingOnly) await page.uncheck('#only-pending')
  check('the filter is remembered', !(await page.isChecked('#show-watched')) && (await page.locator('article.pr[data-id="WATCHED1"]').count()) === 0)
  await page.check('#show-watched')
  check('ticking it brings them back', (await page.locator('article.pr[data-id="WATCHED1"]').count()) === 1)
  if (pendingOnly) await page.check('#only-pending')
  await page.click('#tab-mine')
  check('the filter only shows on To review', await page.isHidden('#watched-filter'))
  await page.click('#tab-toReview')
  await page.click('.side a[data-nav=settings]')
  await page.waitForSelector('#settings-dialog[open]')
  check('Settings shows the list back, gdncomm/ dropped', (await page.inputValue('#watched')) === 'api, acme/web')
  const watchedBeforeClear = watchedQueries.length
  await page.fill('#watched', '')
  await page.click('#settings button[type=submit]')
  await page.waitForFunction(() => document.querySelector('#refresh')?.textContent === 'Refresh')
  check('clearing the list stops the watched search', watchedQueries.length === watchedBeforeClear && (await page.locator('article.pr[data-id="WATCHED1"]').count()) === 0)
  await page.click('#tab-mine')

  // OrgSignals: a PR in a scored repo shows its metrics; deployment and other repos don't.
  const beforeSignals = fixture.data
  const scored = structuredClone(fixture.data)
  const sig = scored.mine.nodes[0]
  Object.assign(sig, { repository: { nameWithOwner: 'gdncomm/seo-backend' }, baseRefName: 'release/2026-10-14', additions: 900, deletions: 100, createdAt: new Date(Date.now() - 50 * 3600_000).toISOString() })
  sig.firstCommit = { nodes: [{ commit: { authoredDate: new Date(Date.now() - 51 * 3600_000).toISOString() } }] }
  const deploy = scored.mine.nodes[1]
  Object.assign(deploy, { repository: { nameWithOwner: 'gdncomm/seo-backend-deployment-prod' }, baseRefName: 'release/2026-10-14', additions: 5, deletions: 1 })
  const intoMaster = scored.requested.nodes[0]
  Object.assign(intoMaster, { repository: { nameWithOwner: 'gdncomm/seo-backend' }, baseRefName: 'master', additions: 5, deletions: 1 })
  fixture.data = scored
  // This sprint: two of my PRs (one merged, one into master: not scored) and one I reviewed.
  const from = /** @type {import('../lib/sprint.js').SprintWindow} */ (sprintAt(Date.now())).from
  const t = (/** @type {number} */ f) => new Date(from + f * (Date.now() - from)).toISOString()
  const me = fixture.data.viewer.login
  const sprintPR = (/** @type {number} */ n, /** @type {Record<string, unknown>} */ over) => ({
    number: n, title: `Sprint change ${n}`, url: `https://github.com/gdncomm/seo-backend/pull/${n}`, state: 'OPEN', createdAt: t(0.4), mergedAt: null,
    additions: 200, deletions: 40, baseRefName: 'release/2026-10-14', repository: { nameWithOwner: 'gdncomm/seo-backend' }, author: { login: me, __typename: 'User' },
    commits: { nodes: [{ commit: { authoredDate: t(0.3), committedDate: t(0.3) } }] },
    reviews: { nodes: [{ author: { login: 'ana', __typename: 'User' }, submittedAt: t(0.5), state: 'APPROVED' }] }, reviewThreads: { nodes: [] }, comments: { nodes: [] }, ...over,
  })
  const merged = sprintPR(501, { state: 'MERGED', mergedAt: t(0.6) })
  // And one in the sprint before (the mocked search answers the same for every window; the page filters).
  const thisSprint = /** @type {import('../lib/sprint.js').SprintWindow} */ (sprintAt(Date.now()))
  const prevKey = sprintsOfYear(thisSprint.year, Date.now()).map((x) => x.key).filter((k) => k !== thisSprint.key).pop()
  const prev = prevKey ? windowFor(prevKey, Date.now()) : null
  const earlier = prev && sprintPR(505, { additions: 50, state: 'MERGED', createdAt: new Date(prev.from + 2 * 86_400_000).toISOString(), mergedAt: new Date(prev.from + 3 * 86_400_000).toISOString(), commits: { nodes: [{ commit: { authoredDate: new Date(prev.from + 86_400_000).toISOString(), committedDate: new Date(prev.from + 86_400_000).toISOString() } }] } })
  sprintPRs = {
    created: [merged, sprintPR(502, {}), sprintPR(503, { baseRefName: 'master' }), ...(earlier ? [earlier] : [])],
    merged: [merged, ...(earlier ? [earlier] : [])],
    reviewed: [sprintPR(504, { author: { login: 'ana', __typename: 'User' }, reviews: { nodes: [{ author: { login: me, __typename: 'User' }, submittedAt: t(0.7), state: 'APPROVED' }] } })],
    open: [],
  }
  await page.click('#refresh')
  await page.waitForFunction(() => document.querySelector('#refresh')?.textContent === 'Refresh')
  const sigBtn = page.locator(`article.pr[data-id="${sig.id}"] .sig-open`)
  check('a scored PR has an OrgSignals button, coloured by its weakest tier', (await sigBtn.count()) === 1 && (await sigBtn.getAttribute('data-tier')) === 'NEEDS_FOCUS' && ((await sigBtn.getAttribute('class')) ?? '').includes('t-focus'))
  await sigBtn.evaluate((b) => /** @type {HTMLElement} */ (b).closest('details.stale')?.setAttribute('open', ''))
  const sigCard = page.locator(`article.pr[data-id="${sig.id}"] > details`)
  const sigOpenBefore = await sigCard.evaluate((d) => /** @type {HTMLDetailsElement} */ (d).open)
  await sigBtn.click()
  const sigModal = page.locator('#signals-dialog')
  check('clicking it opens the OrgSignals pop-up, without toggling the card', (await sigModal.evaluate((d) => d.matches(':modal'))) && (await sigCard.evaluate((d) => /** @type {HTMLDetailsElement} */ (d).open)) === sigOpenBefore)
  const sigRow = (/** @type {string} */ key) => sigModal.locator(`.sig-row[data-metric="${key}"]`)
  check('it names the PR', ((await page.textContent('#signals-pr')) ?? '').startsWith(`gdncomm/seo-backend#${sig.number} `))
  check('every metric has a row', (await sigModal.locator('.sig-row').count()) >= 6, `${await sigModal.locator('.sig-row').count()} rows`)
  check('PR size 1,000 lines is Needs focus, with the tier scale', ((await sigRow('pr_size').locator('.sig-val strong').textContent()) ?? '') === '1,000 lines' && ((await sigRow('pr_size').locator('.chip').textContent()) ?? '') === 'Needs focus' && ((await sigRow('pr_size').locator('.sig-scale').textContent()) ?? '').startsWith('Elite ≤ 250 lines'))
  check('coding time is first commit → opened', ((await sigRow('coding_time').locator('.sig-val strong').textContent()) ?? '') === '1h', (await sigRow('coding_time').locator('.sig-val strong').textContent()) ?? '')
  const sigBox = await sigModal.boundingBox()
  check('the pop-up fits the window', !!sigBox && sigBox.x >= 0 && sigBox.x + sigBox.width <= (page.viewportSize()?.width ?? 0))
  await page.keyboard.press('Escape')
  await page.waitForFunction(() => !(/** @type {HTMLDialogElement} */ (document.getElementById('signals-dialog'))).open, null, { timeout: 2000 }).catch(() => {})
  check('Esc closes it', !(await sigModal.evaluate((d) => /** @type {HTMLDialogElement} */ (d).open)))
  check('a deployment (prod) repo PR has no button', (await page.locator(`article.pr[data-id="${deploy.id}"] .sig-open`).count()) === 0)
  check('nor does a repo OrgSignals doesn\'t track', (await page.locator(`article.pr[data-id="${scored.mine.nodes[2]?.id ?? deploy.id}"] .sig-open`).count()) === 0)
  await page.click('#tab-toReview')
  check('nor does a tracked repo\'s PR into master', (await page.locator(`article.pr[data-id="${intoMaster.id}"]`).count()) === 1 && (await page.locator(`article.pr[data-id="${intoMaster.id}"] .sig-open`).count()) === 0)
  await page.click('#tab-mine')
  check('Stale cards keep their gap', await page.evaluate(() => {
    const cards = [...document.querySelectorAll('details.stale[open] > .pr')]
    return cards.length < 2 || cards[1].getBoundingClientRect().top - cards[0].getBoundingClientRect().bottom >= 6
  }))

  await page.click('.side a[data-nav=orgsignals]')
  const away = await openPage(context, `chrome-extension://${id}/pages/jira.html`)
  await away.page.click('.side a[data-nav=pr]')
  await away.page.waitForSelector('html[data-ready]', { timeout: 5000 }).catch(() => {})
  await away.page.waitForTimeout(300)
  check('PR in the menu shows PRs even after OrgSignals was open', (await away.page.getAttribute('#tab-signals', 'aria-selected')) === 'false')
  await away.page.close()

  await page.click('.side a[data-nav=orgsignals]')
  check('OrgSignals shows no summary tiles or Updates panel', (await page.isHidden('.tiles')) && (await page.isHidden('.inbox')))
  await page.click('.side a[data-nav=pr]')
  await page.waitForSelector('.inbox', { state: 'visible', timeout: 3000 }).catch(() => {})
  check('and PR brings both back', (await page.isVisible('.tiles')) && (await page.isVisible('.inbox')))

  // Coming from another page, OrgSignals must not pass through the PR list.
  const hop = await openPage(context, `chrome-extension://${id}/pages/jira.html`)
  await hop.page.addInitScript(() => {
    const watch = () => {
      for (const node of document.querySelectorAll('.tiles, article.pr')) {
        if (node.checkVisibility({ visibilityProperty: true })) sessionStorage.setItem('saw-pr', node.className)
      }
      requestAnimationFrame(watch)
    }
    new MutationObserver(watch).observe(document, { childList: true, subtree: true })
  })
  await hop.page.click('.side a[data-nav=pr]')
  await hop.page.waitForSelector('html[data-ready]')
  await hop.page.click('.side a[data-nav=jira]')
  await hop.page.waitForSelector('#jira-setup')
  await hop.page.evaluate(() => sessionStorage.removeItem('saw-pr'))
  await hop.page.click('.side a[data-nav=orgsignals]')
  await hop.page.waitForSelector('#sprint .sprint-cat')
  check('OrgSignals opens from another page without showing PRs first', (await hop.page.evaluate(() => sessionStorage.getItem('saw-pr'))) === null, (await hop.page.evaluate(() => sessionStorage.getItem('saw-pr'))) ?? '')
  await hop.page.close()

  // The Jira pages' styles must not reach the PR page.
  const leaked = await page.evaluate(() => {
    const name = document.querySelector('article.pr .who')
    const style = name && getComputedStyle(name)
    return style ? `${style.backgroundColor} ${style.width}` : 'no comment author found'
  })
  check('comment author names are plain text, not avatar circles', leaked.startsWith('rgba(0, 0, 0, 0)') && !leaked.endsWith(' 24px'), leaked)

  // Same for Settings: neither PR content nor the PR menu mark on the way.
  const trip = await openPage(context, `chrome-extension://${id}/pages/sessions.html`)
  await trip.page.addInitScript(() => {
    const watch = () => {
      if (!location.pathname.endsWith('/app.html')) return
      for (const node of document.querySelectorAll('.tiles, article.pr, .tabs, .side a[data-nav=pr][aria-current]')) {
        if (node.checkVisibility({ visibilityProperty: true })) sessionStorage.setItem('saw-pr-settings', node.outerHTML.slice(0, 80))
      }
    }
    new MutationObserver(watch).observe(document, { childList: true, subtree: true, attributes: true })
  })
  await trip.page.click('.side a[data-nav=settings]')
  await trip.page.waitForSelector('#settings-dialog[open]')
  const seen = await trip.page.evaluate(() => sessionStorage.getItem('saw-pr-settings'))
  check('Settings opens from another page without showing PR first', seen === null, seen ?? '')
  await trip.page.close()

  // Archiving on the sessions page, with a stand-in for the helper.
  const table = await openPage(context, `chrome-extension://${id}/pages/sessions.html`)
  await table.page.addInitScript(() => {
    const all = ['11111111-1111-1111-1111-111111111111', '22222222-2222-2222-2222-222222222222']
    Object.assign(chrome.permissions, { contains: async () => true })
    Object.assign(chrome.runtime, {
      sendNativeMessage: async (/** @type {string} */ _host, /** @type {any} */ request) => ({
        ok: true,
        sessions: all.filter((s) => !(request.hidden ?? []).includes(s)).map((s) => ({ sessionId: s, cwd: '/tmp/x', title: s.slice(0, 2), lastAt: '2026-12-01T00:00:00Z', prs: [] })),
      }),
    })
  })
  await table.page.reload()
  await table.page.waitForSelector('#rows tr')
  await table.page.locator('#rows tr', { hasText: '11' }).getByRole('button', { name: 'Archive' }).click()
  await table.page.waitForFunction(() => document.querySelectorAll('#rows tr').length === 1)
  await table.page.reload()
  await table.page.waitForSelector('#rows tr')
  check('an archived session stays out of the list after a reload', (await table.page.locator('#rows tr').count()) === 1)
  await table.page.click('#restore')
  await table.page.waitForFunction(() => document.querySelectorAll('#rows tr').length === 2)
  check('Restore archived brings it back', await table.page.isHidden('#restore'))
  await table.page.close()

  // My Dashboard: the menu, the Claude buttons and the other two pages.
  await page.click('#tab-toReview')
  check('every PR card has a Code review button', (await page.locator('article.pr >> text=Code review').count()) === (await page.locator('article.pr').count()))
  await page.locator('article.pr >> text=Code review').first().click({ force: true })
  await page.waitForSelector('#error:not([hidden])')
  check('without the helper the button says to connect it', ((await page.textContent('#error')) ?? '').includes('connect the Claude Code helper'))
  for (const [file, ready] of /** @type {const} */ ([['jira.html', '#jira-setup:not([hidden])'], ['sessions.html', '#error:not([hidden])']])) {
    const other = await openPage(context, `chrome-extension://${id}/pages/${file}`)
    await other.page.waitForSelector(ready)
    if (file === 'jira.html') check('an unconfigured Jira page offers the setup form right there', await other.page.isVisible('#jira-setup #jira-token'))
    check(`${file} loads with the menu and names what is missing`, (await other.page.locator('.side a').count()) === 5 && (file === 'jira.html' ? await other.page.isHidden('#error') : /Settings|helper/.test((await other.page.textContent('#error')) ?? '')) && other.errors.length === 0, other.errors[0])
    await other.page.close()
  }

  // The OrgSignals tab: the sprint scorecard.
  const sprintTab = page.locator('.side a[data-nav=orgsignals]')
  check('an OrgSignals menu item, showing the overall score', (await sprintTab.isVisible()) && /^OrgSignals \d+(\.\d)?$/.test((await sprintTab.textContent()) ?? ''), (await sprintTab.textContent()) ?? '')
  await sprintTab.click()
  const sprint = page.locator('#sprint')
  await page.waitForSelector('#sprint .sprint-cat')
  check('it lists the four categories', (await sprint.locator('.sprint-cat').count()) === 4)
  check('all 13 scored metrics, plus 3 inside cycle time', (await sprint.locator('.sprint-cat .sig-row').count()) === 13 && (await sprint.locator('.sprint-context .sig-row').count()) === 3)
  check('only PRs into release/* count', (await sprint.locator('.sprint-prs tr').count()) === 3 && (await sprint.locator('.sprint-prs a', { hasText: '#503' }).count()) === 0)
  check('PR size is the P75 of my PRs this sprint', ((await sprint.locator('.sig-row[data-metric="pr_size"] .sig-val strong').textContent()) ?? '') === '240 lines' && ((await sprint.locator('.sig-row[data-metric="pr_size"] .chip').textContent()) ?? '') === 'Elite')
  check('PRs reviewed counts the one I reviewed', ((await sprint.locator('.sig-row[data-metric="prs_reviewed"] .sig-scale').textContent()) ?? '').startsWith('1 counted'), (await sprint.locator('.sig-row[data-metric="prs_reviewed"] .sig-scale').textContent()) ?? '')
  check('the PR filter is hidden on this tab', await page.isHidden('#pending-filter'))
  check('a trend line for the year, with the current sprint on it', (await sprint.locator('.sprint-trend .trend-pt').count()) >= 1 && (await sprint.locator(`.trend-pt[data-key="${thisSprint.key}"]`).count()) === 1)
  if (prev && prevKey) {
    await page.selectOption('#sprint-pick', prevKey)
    await page.waitForFunction((name) => document.querySelector('#sprint h2')?.textContent?.startsWith(name) && !!document.querySelector('#sprint .sprint-overall'), prev.name, { timeout: 10000 }).catch(() => {})
    check('picking an earlier sprint fetches and scores it', ((await page.textContent('#sprint h2')) ?? '').startsWith(prev.name) && (await sprint.locator('.sprint-prs a', { hasText: '#505' }).count()) === 1 && (await sprint.locator('.sprint-prs a', { hasText: '#501' }).count()) === 0)
    check('it says the sprint is finished', ((await sprint.locator('.sprint-title > span').first().textContent()) ?? '').endsWith('finished'))
    check('and it joins the trend line', (await sprint.locator(`.trend-pt[data-key="${prevKey}"].trend-on`).count()) === 1)
    await sprint.locator(`.trend-pt[data-key="${thisSprint.key}"]`).click()
    check('a point on the trend line opens its sprint', (await page.inputValue('#sprint-pick')) === 'current' && ((await page.textContent('#sprint h2')) ?? '').startsWith(thisSprint.name))
  }
  const all = sprintsOfYear(thisSprint.year, Date.now()).length
  if (all > 2) {
    await sprint.locator('.sprint-load-year').click()
    await page.waitForFunction((n) => document.querySelectorAll('#sprint .trend-pt, #sprint .trend-none').length === n, all, { timeout: 15000 }).catch(() => {})
    const marks = await sprint.locator('.trend-pt, .trend-none').count()
    check('"Load all" scores every sprint of the year in one go', marks === all && (await sprint.locator('.sprint-load-year').count()) === 0, `${marks} of ${all}`)
    check('a sprint with no activity is a hollow mark, not a score of 0', (await sprint.locator('.trend-none').count()) === all - (earlier ? 2 : 1))
  }
  await page.selectOption('#sprint-pick', String(thisSprint.year))
  await page.waitForFunction((y) => document.querySelector('#sprint h2')?.textContent === `Whole ${y}`, thisSprint.year, { timeout: 15000 }).catch(() => {})
  check('the whole year is a choice too', ((await page.textContent('#sprint h2')) ?? '') === `Whole ${thisSprint.year}` && (await sprint.locator('.sprint-cat').count()) === 4 && (await sprint.locator('.sprint-prs tr').count()) === (earlier ? 4 : 3))
  if (earlier) {
    const firstPR = async () => ((await sprint.locator('.sprint-prs tr:nth-child(2) a').textContent()) ?? '')
    await sprint.locator('.sprint-prs').scrollIntoViewIfNeeded()
    const scrolled = await page.evaluate(() => window.scrollY)
    await sprint.locator('.sprint-prs th button[data-sort="size"]').click()
    check('sorting keeps the page where it was', scrolled > 0 && (await page.evaluate(() => window.scrollY)) === scrolled, `${scrolled} → ${await page.evaluate(() => window.scrollY)}`)
    const desc = (await firstPR()).endsWith('#501') || (await firstPR()).endsWith('#502')
    const descMark = await sprint.locator('.sprint-prs th:has(button[data-sort="size"])').getAttribute('aria-sort')
    await sprint.locator('.sprint-prs th button[data-sort="size"]').click()
    check('the PR table sorts by a column, largest first, then the other way', desc && descMark === 'descending' && (await firstPR()).endsWith('#505') && (await sprint.locator('.sprint-prs th:has(button[data-sort="size"])').getAttribute('aria-sort')) === 'ascending', await firstPR())
    await page.reload()
    check('the sort survives a reload', (await sprint.locator('.sprint-prs th:has(button[data-sort="size"])').getAttribute('aria-sort')) === 'ascending' && (await firstPR()).endsWith('#505'))
  }
  await page.selectOption('#sprint-pick', 'current')
  await page.setViewportSize({ width: 390, height: 800 })
  check('the scorecard fits a phone-width window', await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), String(await page.evaluate(() => document.documentElement.scrollWidth)))
  await page.setViewportSize({ width: 1280, height: 720 })
  await page.reload()
  await page.waitForSelector('#sprint .sprint-cat', { state: 'attached' })
  check('the tab survives a reload', (await page.getAttribute('#tab-signals', 'aria-selected')) === 'true' && (await page.locator('#sprint .sprint-cat').count()) === 4)
  await page.click('#tab-mine')
  await page.click('.side a[data-nav=settings]')
  await page.waitForSelector('#settings-dialog[open]')
  check('the switch is on by default', await page.isChecked('#signals'))
  await page.uncheck('#signals')
  await page.click('#settings button[type=submit]')
  await page.waitForFunction(() => document.querySelector('#refresh')?.textContent === 'Refresh')
  check('switching it off removes the button', (await sigBtn.count()) === 0)
  check('and the OrgSignals menu item', await page.isHidden('.side a[data-nav=orgsignals]'))
  await page.click('.side a[data-nav=settings]')
  await page.waitForSelector('#settings-dialog[open]')
  await page.check('#signals')
  await page.click('#settings button[type=submit]')
  await page.waitForFunction(() => document.querySelector('#refresh')?.textContent === 'Refresh')
  fixture.data = beforeSignals
  sprintPRs = {}
  await page.click('#refresh')
  await page.waitForFunction(() => document.querySelector('#refresh')?.textContent === 'Refresh')

  // Build status hidden from the token: fall back to a Jenkins job link, no standing banner.
  mode = 'jenkins-hidden'
  await page.click('#refresh')
  await page.waitForFunction(() => document.querySelector('#refresh')?.textContent === 'Refresh')
  const fallback = page.locator('a.chip.b-unknown[href^="https://jenkins-build-ci-2.gdn-app.com/"]')
  const ciPRs = await page.evaluate(async () => {
    const { NO_CI_REPO, skipsJenkins } = await import('../lib/store.js')
    const tab = document.querySelector('[role=tab][aria-selected=true]')?.getAttribute('data-tab') ?? 'mine'
    const { snapshot } = await chrome.storage.local.get('snapshot')
    const onlyPending = /** @type {HTMLInputElement} */ (document.getElementById('only-pending')).checked
    return /** @type {any[]} */ (/** @type {any} */ (snapshot)[tab])
      .filter((p) => !onlyPending || p.counts.pending > 0)
      .filter((p) => !NO_CI_REPO.test(p.repo.split('/').pop()) && !skipsJenkins(p)).length
  })
  const cucumberIds = await page.evaluate(async () => {
    const { snapshot } = await chrome.storage.local.get('snapshot')
    return [.../** @type {any} */ (snapshot).mine, .../** @type {any} */ (snapshot).toReview].filter((p) => /^cucumber-/i.test(p.repo.split('/').pop())).map((p) => p.id)
  })
  let cucumberChips = 0
  for (const id of cucumberIds) cucumberChips += await page.locator(`article.pr[data-id="${id}"] .chip.build`).count()
  check('cucumber-* automation PRs get no Jenkins chip or link', cucumberChips === 0, `${cucumberChips} on ${cucumberIds.length} PRs`)
  check('hidden build status falls back to a Jenkins job link on every CI PR (not prod/non-prod deploy repos)', (await fallback.count()) === ciPRs, `${await fallback.count()} vs ${ciPRs}`)
  check('without a Jenkins token the team folder is unknown, so it links to Jenkins search, not a guessed folder', /^https:\/\/jenkins-build-ci-2\.gdn-app\.com\/search\/\?q=[\w.-]+$/.test((await fallback.first().getAttribute('href')) ?? ''), (await fallback.first().getAttribute('href')) ?? '')
  check('no banner for a hidden build status when the link covers it', await page.isHidden('#warning'))
  check('suggests adding a Jenkins token', await page.isVisible('#jenkins-access'))
  mode = 'ok'
  await page.click('#refresh')
  await page.waitForFunction(() => document.querySelector('#refresh')?.textContent === 'Refresh')

  // SSO not authorised: GitHub returns 200 with empty lists *and* errors. The
  // user must see why the lists are empty.
  mode = 'saml-partial'
  await page.click('#refresh')
  await page.waitForSelector('#warning:not([hidden])')
  check('SSO partial error is shown as a warning, not an empty page', ((await page.textContent('#warning')) ?? '').includes('fine-grained'))
  mode = 'ok'
  await page.click('#refresh')
  await page.waitForSelector('#warning[hidden]', { state: 'attached' })
  check('warning clears once GitHub stops sending it', await page.isHidden('#warning'))
  await page.check('#only-pending')

  mode = 'sso'
  await page.click('#refresh')
  await page.waitForSelector('#error:not([hidden])')
  check('API error is shown', ((await page.textContent('#error')) ?? '').includes('SAML'))
  check('last good data kept on error', (await page.locator('article.pr').count()) === expected)

  check('no console errors across the run', errors.length === 0, errors[0])
  await page.close()
}

// ---------------------------------------------------------------------------

async function main() {
  const profile = mkdtempSync(path.join(tmpdir(), 'ext-verify-'))
  const dirs = Object.values(EXTENSIONS).join(',')

  const context = await chromium.launchPersistentContext(profile, {
    // Playwright's default `chromium_headless_shell` cannot load extensions at
    // all, and says nothing useful when asked to. `channel: 'chromium'` pins
    // the full browser, whose new headless mode can.
    channel: 'chromium',
    headless: !HEADED,
    args: [`--disable-extensions-except=${dirs}`, `--load-extension=${dirs}`],
  })

  try {
    for (const name of Object.keys(EXTENSIONS)) {
      const id = await extensionId(context, name)
      console.log(`Loaded ${name} (${id})`)
      await verify(context, id)
    }
  } finally {
    await context.close()
    rmSync(profile, { recursive: true, force: true })
  }

  console.log(`\n${checks - failures}/${checks} checks passed`)
  process.exit(failures === 0 ? 0 : 1)
}

await main()
