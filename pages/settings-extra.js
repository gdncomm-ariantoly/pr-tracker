/** Settings for the Claude buttons and Jira. Each saves itself, apart from the main Save. */
import { clearJira, jiraOrigin, loadJira, saveJira } from './jira-store.js'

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
  let saved = { url: jira.url, user: jira.user }
  const status = /** @type {HTMLElement} */ (document.getElementById('jira-status'))
  const fail = (/** @type {unknown} */ error) => (status.textContent = error instanceof Error ? error.message : String(error))
  const dirty = () => !!input('jira-token').value.trim() || input('jira-url').value.trim() !== saved.url || input('jira-user').value.trim() !== saved.user

  function save() {
    const origin = jiraOrigin(input('jira-url').value.trim())
    if (!origin) return void (status.textContent = 'The Jira address must be https://<your-site>.atlassian.net')
    const user = input('jira-user').value.trim()
    const token = input('jira-token').value.trim()
    // Inside the click, before any await: Chrome only prompts for a user gesture.
    const asked = chrome.permissions.request({ origins: [`${origin}/*`] })
    void (async () => {
      if (!(await asked)) return void (status.textContent = 'Chrome was not allowed to reach Jira.')
      await saveJira({ url: origin, user, token })
      saved = { url: origin, user }
      input('jira-url').value = origin
      input('jira-token').value = ''
      input('jira-token').placeholder = 'Token saved — paste a new one to replace it'
      status.textContent = 'Jira saved.'
    })().catch(fail)
  }

  document.getElementById('jira-save')?.addEventListener('click', save)
  // The page's own Save button saves Jira as well, so nothing typed is silently dropped.
  document.getElementById('settings')?.addEventListener('submit', () => void (dirty() && save()), { capture: true })
  for (const id of ['jira-url', 'jira-user', 'jira-token']) {
    input(id).addEventListener('keydown', (event) => {
      if (event.key !== 'Enter') return
      event.preventDefault()
      save()
    })
  }
  document.getElementById('jira-clear')?.addEventListener('click', () => {
    void clearJira().then(() => {
      saved = { url: '', user: '' }
      for (const id of ['jira-url', 'jira-user', 'jira-token']) input(id).value = ''
      input('jira-token').placeholder = 'Jira API token'
      status.textContent = 'Jira removed.'
    }, fail)
  })
}

void start()
