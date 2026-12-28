# PR Tracker local web app: design

## Intent
Run PR Tracker as a local web page that can start a Claude Code review the user can
see and continue (an extension-started summary is headless and unsaved), and that
lists the user's open Jira tickets.

## Goals
- Everything the extension dashboard does today: My PRs, To review, comment statuses,
  Jenkins, OrgSignals tab, updates panel, notifications, Claude summaries, session chips.
- "Review with Claude" on every PR card.
- Jira page: all open tickets assigned to the user.

## Non-goals
- Hosting anywhere but this Mac; multiple users.
- Editing Jira tickets or posting to GitHub from the app.
- The toolbar popup and badge.

## Anti-goals
- Breaking or forking the extension: it keeps working from the same repo.
- Another website being able to drive the local server.

## Constraints
- Lives in `web/` of this repo and reuses `lib/` and `pages/`. Only two small shared
  changes, both covered by tests: fetch `headRefName` (for Jira links), and count
  `/growth-review:code-review` as a review in `native/scan.mjs`.
- Node, no runtime dependencies, no build step. macOS only.
- Never push anywhere outside the `gdncomm` GitHub organisation (origin is a personal
  account, so nothing is pushed).

## Approaches
| Approach | Trade-off |
|---|---|
| A. Extend the extension | Least work; stays inside Chrome |
| **B. Local web app (chosen by the user)** | No extension limits; must be left running |
| C. Hosted or static page | Cannot start anything on the Mac: rejected |

## Design

### Server (`web/server.mjs`, `npm run web`)
- Listens on 127.0.0.1:4777 only and opens the browser.
- Serves `pages/`, `lib/`, `platform.js`, `web/`.
- APIs:
  - storage get/set: JSON file `~/.pr-tracker-web/data.json`, mode 0600
  - helper: calls `handle()` from `native/host.mjs` (sessions, summaries, Keychain)
  - proxy for Jenkins (browser CORS), restricted to the known `*.gdn-app.com` hosts
  - Jira search
  - start review
- Security: rejects any request whose Host or Origin is not the app's own; API calls
  need a random token generated at start and embedded in the served page.

### Reusing the dashboard (`web/chrome-shim.js`)
Loaded before `pages/app.js`; implements only the `chrome.*` calls the app uses
(storage, permissions, notifications, runtime messaging) on top of the server and
the browser Notification API. GitHub is called directly from the page, as today.

Consequence: refresh and notifications run while the tab is open. A refresh timer in
the shim replaces the service worker's alarm, reusing `diffSnapshots` and `addEvents`.

Tokens: in the data file or the macOS Keychain, under the web app's own Keychain
service (`PR_TRACKER_KEYCHAIN_SERVICE`), so it never touches the extension's tokens.
They are entered once in the web app's Settings. The page on
localhost reads them to call GitHub, as the extension does.

### Review with Claude
Two buttons per PR card, added by a web-only script (the extension UI is unchanged):
- **Review in Terminal**: opens Terminal running
  `claude "/growth-review:code-review <pr url>"`, a normal saved session
  (`claude --resume`; `/desktop` moves it to the desktop app).
- **Open in Claude app**: `claude://code/new?folder=…&q=…`. The app asks to confirm
  the folder and pre-fills the prompt; the user sends it.

Folder: the local clone under `~/Repository` whose origin matches the PR repo, else
`~/.pr-tracker-web/reviews`. The command is a setting. The server accepts only a
`gdncomm/<repo>` name and a number, and builds the URL itself.

PR chips for existing sessions keep working, so a review started here shows on its card.

### Jira page
- Own page, linked from the header.
- JQL: `assignee = currentUser() AND statusCategory != Done ORDER BY updated DESC`.
- Columns: key (link), summary, status, type, priority, story points, sprint,
  assignee, fix version, linked PRs, last updated. Sortable, with a text filter.
- Story points and sprint field ids are looked up from `/rest/api/3/field`.
- Linked PRs: PRs in the current snapshot whose title or branch contains the key.
- Credentials: `JIRA_URL`, `JIRA_USER`, `JIRA_TOKEN` from the server's environment;
  never sent to the page.

## Errors
Missing Jira variables, a Jira or Jenkins failure, or a failed Terminal launch show a
message on the page naming the cause; the rest keeps working.

## Testing
`node --test` for request guarding, review input validation, command quoting, Jira
mapping and the storage shim; then a manual pass in a real browser.

## Left to the builder
File split inside `web/`, styling of the Jira table.
