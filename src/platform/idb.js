const DB_NAME = 'jsoneditor'
const STORE = 'kv'

let dbPromise = null

function open () {
  if (dbPromise) return dbPromise
  dbPromise = new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, 1)
    request.onupgradeneeded = () => request.result.createObjectStore(STORE)
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error)
  })
  return dbPromise
}

function transact (mode, run) {
  return open().then((db) => new Promise((resolve, reject) => {
    const tx = db.transaction(STORE, mode)
    const request = run(tx.objectStore(STORE))
    tx.oncomplete = () => resolve(request.result)
    tx.onabort = tx.onerror = () => reject(tx.error)
  }))
}

export function get (key) {
  return transact('readonly', (store) => store.get(key))
}

export function set (key, value) {
  return transact('readwrite', (store) => store.put(value, key))
}
