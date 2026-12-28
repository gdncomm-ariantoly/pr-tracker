/** Paints the summary tiles from the stored snapshot, and keeps them current. */
import { applyOverrides } from '../lib/overrides.js'
import { loadOverrides, loadSnapshot } from '../lib/store.js'
import { summarize } from './summary.js'

const chrome = /** @type {any} */ (globalThis).chrome
const tiles = document.createElement('section')
tiles.className = 'tiles'
tiles.setAttribute('aria-label', 'What needs you')
document.querySelector('.tabs')?.before(tiles)

async function paint() {
  const snapshot = await loadSnapshot()
  tiles.replaceChildren(
    ...summarize(snapshot && applyOverrides(snapshot, await loadOverrides())).map((tile) => {
      const button = document.createElement('button')
      button.type = 'button'
      button.className = `tile ${tile.count ? tile.tone : 'zero'}`
      const number = document.createElement('strong')
      number.textContent = String(tile.count)
      const label = document.createElement('span')
      label.textContent = tile.label
      button.append(number, label)
      button.addEventListener('click', () => document.getElementById(`tab-${tile.tab}`)?.click())
      return button
    }),
  )
}

chrome.storage.onChanged.addListener((/** @type {any} */ changes) => {
  if (changes.snapshot || changes.overrides) void paint()
})
void paint()
