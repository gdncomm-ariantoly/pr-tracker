/**
 * The web app's stand-in for chrome.storage.local: one private JSON file,
 * written atomically, one write at a time.
 */
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import path from 'node:path'

/** @param {string} file */
export function createStore(file) {
  /** @type {Promise<unknown>} */
  let queue = Promise.resolve()

  /** @returns {Promise<Record<string, unknown>>} */
  async function read() {
    try {
      const data = JSON.parse(await readFile(file, 'utf8'))
      return data && typeof data === 'object' ? data : {}
    } catch {
      return {} // first run, or a corrupt file
    }
  }

  return {
    /** @param {string | string[]} keys */
    async get(keys) {
      await queue
      const data = await read()
      return Object.fromEntries([keys].flat().filter((k) => k in data).map((k) => [k, data[k]]))
    },
    /** @param {Record<string, unknown>} items */
    set(items) {
      const write = queue.then(async () => {
        await mkdir(path.dirname(file), { recursive: true, mode: 0o700 })
        const temp = `${file}.tmp`
        await writeFile(temp, JSON.stringify({ ...(await read()), ...items }), { mode: 0o600 })
        await rename(temp, file)
      })
      queue = write.catch(() => {})
      return write
    },
  }
}
