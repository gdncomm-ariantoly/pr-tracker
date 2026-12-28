# PR Tracker Local Web App Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** `npm run web` serves the PR Tracker dashboard on this Mac, with "Review with Claude" per PR and a Jira page.

**Architecture:** A dependency-free Node server serves the existing `pages/` and `lib/`, injecting a browser shim for the few `chrome.*` calls. The server does what a page cannot: storage file, native helper, Jenkins proxy, Jira, launching Terminal.

**Tech Stack:** Node (built-ins only), ES modules with JSDoc types, `node --test`, Playwright for the browser check.

**Spec:** `docs/superpowers/specs/2026-12-28-local-web-app-design.md`

## Global Constraints

- New code in `web/`; no runtime dependencies, no build step, macOS only.
- Listen on `127.0.0.1:4777` only.
- Data in `~/.pr-tracker-web/data.json`, mode `0600`.
- Keychain service: `com.gdncomm.pr-tracker-web`, set through `PR_TRACKER_KEYCHAIN_SERVICE`.
- Jira credentials come from `JIRA_URL`, `JIRA_USER`, `JIRA_TOKEN` and never reach the page.
- The extension keeps working: `npm test`, `npm run typecheck`, `npm run verify` stay green.
- Local commits only. Never push (origin is not in the `gdncomm` organisation).
- Add `web/**/*.js` and `web/**/*.mjs` to `jsconfig.json` `include`.

## Review Focus

- Another website or a rebound DNS name calling the server: 403 (Task 1).
- A repo name or command containing quotes, spaces or `;`: rejected or passed as one literal argument (Task 3).
- Two tabs open: one refresh timer and one notification per event (Task 2).
- Corrupt or missing data file, concurrent writes: empty start, no lost keys (Task 1).
- Jira variables unset or token rejected: named error on the Jira page, dashboard unaffected (Task 4).

---

### Task 1: Server, guard, storage

**Files:** Create `web/server.mjs`, `web/store.mjs`; Test `tests/web-server.test.js`; Modify `package.json` (`"web": "node web/server.mjs"`), `jsconfig.json`.

**Interfaces — Produces:**
- `createStore(file: string): { get(keys: string|string[]): Promise<object>, set(items: object): Promise<void> }` (atomic write via rename, writes serialised)
- `createApp({ dataFile, port, token, routes?: Record<string, (body: any) => Promise<unknown>> }): http.Server`
- `POST /api/storage/get {keys}`, `POST /api/storage/set {items}`; API header `x-app-token`
- Static: `pages/`, `lib/`, `web/`, `icons/`, `platform.js`, `native/` excluded; `/` redirects to `/pages/app.html`
- HTML responses get `<meta name="app-token" content="…">`; `app.html` also gets `<script type="module">` tags for `/web/chrome-shim.js` (before `app.js`), `/web/background.js`, `/web/review-buttons.js`, and a `Jira` header link to `/web/jira.html`

- [ ] **Step 1: Failing tests** (start `createApp` on port 0, temp data file)
  - `rejects a foreign Host`, `rejects a foreign Origin`, `rejects an API call without the token` → 403
  - `never serves outside the allowed folders`: `/native/host.mjs`, `/pages/../package.json`, `/pages/%2e%2e/CLAUDE.md` → 404
  - `storage round-trips and keeps other keys under concurrent sets`: 20 parallel sets, all 20 keys present
  - `starts empty on a corrupt data file`; `data file mode is 0600`
  - `injects the shim before app.js`: index of `chrome-shim.js` < index of `src="app.js"`
- [ ] **Step 2:** `node --test tests/web-server.test.js` → FAIL (module not found)
- [ ] **Step 3:** Implement. Main program: random 32-byte token, `EADDRINUSE` prints "port 4777 is in use", opens the URL with `open`.
- [ ] **Step 4:** tests PASS
- [ ] **Step 5:** commit `feat(web): local server with storage`

### Task 2: Dashboard running in the browser

**Files:** Create `web/chrome-shim.js`, `web/background.js`, `web/proxy.mjs`; Modify `web/server.mjs`; Test `tests/web-shim.test.js`.

**Interfaces**
- Consumes: Task 1 API; `handle(request)` from `native/host.mjs`; `diffSnapshots`, `addEvents`, `refresh`.
- Produces:
  - `POST /api/helper` → `handle(body)`; server sets `PR_TRACKER_KEYCHAIN_SERVICE` first
  - `POST /api/jenkins {url, headers}` → `{status, body}`; only `https://jenkins-build-ci-2.gdn-app.com/`, GET, no redirects to other hosts
  - `createChrome({ post, channel }): chrome` in the shim: `storage.local.get/set`, `storage.onChanged` (`{key: {oldValue, newValue}}`, also across tabs via `BroadcastChannel`), `permissions.contains/request` → `true`, `runtime.id`, `runtime.getURL`, `runtime.sendNativeMessage`, `notifications.create/getAll/clear`
  - `window.fetch` wrapper sending `*.gdn-app.com` requests through `/api/jenkins`

- [ ] **Step 1: Failing tests:** `set emits onChanged with old and new values`; `get accepts a string or array`; `another tab's change reaches listeners`; `jenkins proxy refuses other hosts` (`https://evil.gdn-app.com.example/`, `http://…`) → 400
- [ ] **Step 2:** run → FAIL
- [ ] **Step 3:** Implement. `web/background.js` holds `navigator.locks.request('pr-tracker-refresh', …)` so one tab owns the timer; refresh every `settings.refreshMinutes` when a token exists; on snapshot change record inbox events and, if `settings.notify`, raise browser `Notification`s (more than 4 → one summary).
- [ ] **Step 4:** tests PASS
- [ ] **Step 5:** commit `feat(web): run the dashboard without the extension`

### Task 3: Review with Claude

**Files:** Create `web/review.mjs`, `web/review-buttons.js`; Modify `web/server.mjs`, `native/scan.mjs:29`; Test `tests/web-review.test.js`, `tests/native.test.js`.

**Interfaces — Produces:**
- `parseTarget({repo, number}): {repo, number, url}` — `repo` matches `^gdncomm/[A-Za-z0-9_.-]+$`, `number` positive integer, else throws
- `findClone(repo, root = ~/Repository): Promise<string|null>` — folders to depth 3 whose origin is that repo (https or ssh)
- `launchScript({cwd, claude, command, url}): string` — `command` default `/growth-review:code-review {url}`
- `POST /api/review/terminal {repo, number}` → writes a 0700 `.command` file under `~/.pr-tracker-web/reviews`, `open -a Terminal`
- `POST /api/review/link {repo, number}` → `{href: 'claude://code/new?folder=…&q=…'}`
- Storage key `reviewCommand`

- [ ] **Step 1: Failing tests:** `rejects other orgs and injected names` (`evil/x`, `gdncomm/x;rm -rf /`, number `"1; ls"`); `launch script passes a command with quotes as one argument` (run the script with a stub `claude` that prints `$#` and `$1`; expect `1` and the exact string); `finds a clone by https and ssh origin`; `link encodes folder and prompt`; `a /growth-review:code-review line counts as a review` in `native.test.js`
- [ ] **Step 2:** run → FAIL
- [ ] **Step 3:** Implement. `review-buttons.js` uses a `MutationObserver` to add **Review in Terminal** and **Open in Claude app** to every `[data-id]` PR card, taking repo and number from its `/pull/` link; adds the `reviewCommand` field to Settings; shows server errors in the page banner.
- [ ] **Step 4:** tests PASS
- [ ] **Step 5:** commit `feat(web): start a Claude review from a PR card`

### Task 4: Jira page

**Files:** Create `web/jira.mjs`, `web/jira.html`, `web/jira-page.js`, `web/jira.css`; Modify `lib/github.js:14` and `lib/analyze.js` (add `headRefName`), `web/server.mjs`; Test `tests/web-jira.test.js`, `tests/analyze.test.js`.

**Interfaces — Produces:**
- `fetchTickets({env, fetchImpl}): Promise<Ticket[]>`; `Ticket = {key, url, summary, status, type, priority, points: number|null, sprint, assignee, fixVersions: string[], updated}`; `POST /api/jira`
- JQL: `assignee = currentUser() AND statusCategory != Done ORDER BY updated DESC`, `/rest/api/3/search/jql`, all pages
- `linkedPRs(key, prs: {title, headRefName, url, repo, number}[])`

- [ ] **Step 1: Failing tests:** `maps fields, using the discovered story point and sprint ids` (fake fetch; names `Story Points` / `Story point estimate`, `Sprint`; active sprint preferred); `follows nextPageToken`; `names the missing variable`; `401 says the token was rejected`; `links by title or branch, case-insensitive, TRF-1 does not match TRF-12`; `analyzed PR carries headRefName`
- [ ] **Step 2:** run → FAIL
- [ ] **Step 3:** Implement. Page: sortable table with the spec's columns, text filter, refresh button, `textContent` only for Jira strings, `tokens.css` for light/dark. Linked PRs come from storage key `snapshot`.
- [ ] **Step 4:** tests PASS
- [ ] **Step 5:** commit `feat(web): Jira tickets page`

### Task 5: Docs and browser check

**Files:** Create `tools/verify-web.mjs`; Modify `README.md`, `CLAUDE.md`, `package.json` (`verify` runs it).

- [ ] **Step 1:** `verify-web.mjs`: real Chromium against the server with a temp data file, stubbed GitHub from `tools/fixture.mjs` and stubbed Jira; assert cards render, both review buttons exist, OrgSignals tab opens, Jira rows render, no console errors.
- [ ] **Step 2:** `npm test && npm run typecheck && npm run verify` → all pass
- [ ] **Step 3:** README section "Web app"; `CLAUDE.md` layout rows for `web/` and the new storage key.
- [ ] **Step 4:** commit `docs(web): local web app`
