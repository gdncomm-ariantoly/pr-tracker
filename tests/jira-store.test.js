import assert from 'node:assert/strict'
import { beforeEach, test } from 'node:test'
import { clearJira, loadJira, placeJiraToken, saveJira } from '../pages/jira-store.js'

/** @type {Record<string, any>} */
let data
/** @type {Map<string, string>} */
let keychain

const vault = {
  set: async (/** @type {string} */ name, /** @type {string} */ value) => void keychain.set(name, value),
  get: async (/** @type {string} */ name) => keychain.get(name) ?? '',
  delete: async (/** @type {string} */ name) => void keychain.delete(name),
}

beforeEach(() => {
  data = {}
  keychain = new Map()
  Object.assign(globalThis, {
    chrome: {
      storage: {
        local: {
          get: async (/** @type {string} */ key) => (key in data ? { [key]: data[key] } : {}),
          set: async (/** @type {object} */ values) => void Object.assign(data, values),
          remove: async (/** @type {string} */ key) => void delete data[key],
        },
      },
    },
  })
})

const site = { url: 'https://a.atlassian.net', user: 'u@x', token: 't1' }

test('an empty token keeps the saved one for the same address', async () => {
  await saveJira(site)
  await saveJira({ ...site, token: '' })
  assert.equal((await loadJira()).token, 't1')
})

test('a new address needs the token again, so it is never sent elsewhere', async () => {
  await saveJira(site)
  await assert.rejects(saveJira({ ...site, url: 'https://b.atlassian.net', token: '' }), /token/)
  assert.equal((await loadJira()).url, site.url)
})

test('the Keychain switch moves the Jira token both ways', async () => {
  await saveJira(site)
  await placeJiraToken(true, vault)
  assert.equal((await loadJira()).token, '@keychain')
  assert.equal(keychain.get('jira'), 't1')
  await placeJiraToken(false, vault)
  assert.equal((await loadJira()).token, 't1')
  assert.equal(keychain.has('jira'), false)
})

test('removing Jira forgets the token in both places', async () => {
  await saveJira(site)
  await placeJiraToken(true, vault)
  await clearJira(vault)
  assert.deepEqual(await loadJira(), { url: '', user: '', token: '' })
  assert.equal(keychain.has('jira'), false)
})
