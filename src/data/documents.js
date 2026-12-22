import * as idb from '../platform/idb.js'

const DRAFT_KEY = 'draft'
const HISTORY_KEY = 'history'
const HISTORY_MAX = 20
const SAVE_DEBOUNCE = 300

let timer = null

export function saveDraft (read) {
  clearTimeout(timer)
  timer = setTimeout(() => {
    let value
    try {
      value = read()
    } catch (e) {
      return
    }
    idb.set(DRAFT_KEY, value).catch(() => {})
  }, SAVE_DEBOUNCE)
}

export function readDraft () {
  return idb.get(DRAFT_KEY).catch(() => undefined)
}

export function readHistory () {
  return idb.get(HISTORY_KEY)
    .then((items) => (Array.isArray(items) ? items : []))
    .catch(() => [])
}

export async function pushHistory (value) {
  const items = await readHistory()
  items.unshift({ timestamp: Date.now(), value })
  return idb.set(HISTORY_KEY, items.slice(0, HISTORY_MAX))
}

export async function removeHistory (timestamp) {
  const items = await readHistory()
  const idx = items.findIndex((item) => item.timestamp === timestamp)
  if (idx === -1) return items
  items.splice(idx, 1)
  await idb.set(HISTORY_KEY, items)
  return items
}
