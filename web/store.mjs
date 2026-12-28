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
    let text
    try {
      text = await readFile(file, 'utf8')
    } catch (error) {
      if (/** @type {NodeJS.ErrnoException} */ (error).code === 'ENOENT') return {} // first run
      throw error // never overwrite what we could not read
    }
    try {
      const data = JSON.parse(text)
      if (data && typeof data === 'object') return data
    } catch {
      // handled below
    }
    await rename(file, `${file}.corrupt`) // start empty, keep the bytes
    return {}
  }

  return {
    /** @param {string | string[]} keys */
    async get(keys) {
      await queue
      const data = await read()
      return Object.fromEntries([keys].flat().filter((k) => k in data).map((k) => [k, data[k]]))
    },
    /** Answers with the values it replaced. @param {Record<string, unknown>} items */
    set(items) {
      const write = queue.then(async () => {
        await mkdir(path.dirname(file), { recursive: true, mode: 0o700 })
        const temp = `${file}.tmp`
        const data = await read()
        const old = Object.fromEntries(Object.keys(items).filter((k) => k in data).map((k) => [k, data[k]]))
        await writeFile(temp, JSON.stringify({ ...data, ...items }), { mode: 0o600 })
        await rename(temp, file)
        return old
      })
      queue = write.catch(() => {})
      return write
    },
  }
}
