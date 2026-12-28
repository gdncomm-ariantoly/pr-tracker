/** Settings for the Claude buttons and Jira. Each saves itself, apart from the main Save. */
import { wireJiraForm } from './jira-form.js'

const input = (/** @type {string} */ id) => /** @type {HTMLInputElement} */ (document.getElementById(id))

async function start() {
  const { reviewCommand, claudeTarget } = /** @type {any} */ (await chrome.storage.local.get(['reviewCommand', 'claudeTarget']))
  input('review-command').value = reviewCommand ?? ''
  input('claude-target').value = claudeTarget ?? 'terminal'
  input('review-command').addEventListener('change', () => void chrome.storage.local.set({ reviewCommand: input('review-command').value.trim() }))
  input('claude-target').addEventListener('change', () => void chrome.storage.local.set({ claudeTarget: input('claude-target').value }))

  await wireJiraForm()
}

void start()
