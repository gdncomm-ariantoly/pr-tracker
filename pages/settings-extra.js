/** Settings for the Claude buttons and Jira. Each saves itself, apart from the main Save. */
import { jiraOrigin, loadJira, saveJira } from './jira-store.js'

const input = (/** @type {string} */ id) => /** @type {HTMLInputElement} */ (document.getElementById(id))

async function start() {
  const { reviewCommand, claudeTarget } = /** @type {any} */ (await chrome.storage.local.get(['reviewCommand', 'claudeTarget']))
  input('review-command').value = reviewCommand ?? ''
  input('claude-target').value = claudeTarget ?? 'terminal'
  input('review-command').addEventListener('change', () => void chrome.storage.local.set({ reviewCommand: input('review-command').value.trim() }))
  input('claude-target').addEventListener('change', () => void chrome.storage.local.set({ claudeTarget: input('claude-target').value }))

  const jira = await loadJira()
  input('jira-url').value = jira.url
  input('jira-user').value = jira.user
  if (jira.token) input('jira-token').placeholder = 'Token saved — paste a new one to replace it'
  document.getElementById('jira-save')?.addEventListener('click', () => {
    const status = /** @type {HTMLElement} */ (document.getElementById('jira-status'))
    const url = input('jira-url').value.trim()
    const origin = jiraOrigin(url)
    if (!origin) return void (status.textContent = 'The Jira address must be https://<your-site>.atlassian.net')
    // Inside the click, before any await: Chrome only prompts for a user gesture.
    const asked = chrome.permissions.request({ origins: [`${origin}/*`] })
    void (async () => {
      if (!(await asked)) return void (status.textContent = 'Chrome was not allowed to reach Jira.')
      await saveJira({ url: origin, user: input('jira-user').value.trim(), token: input('jira-token').value.trim() })
      input('jira-token').value = ''
      input('jira-token').placeholder = 'Token saved — paste a new one to replace it'
      status.textContent = 'Saved.'
    })().catch((error) => (status.textContent = error instanceof Error ? error.message : String(error)))
  })
}

void start()
