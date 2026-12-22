const CACHE = 'jsoneditor-v7'

const ASSETS = [
  './',
  './index.html',
  './app.webmanifest',
  './assets/icon.svg',
  './assets/icon.png',
  './src/main.js',
  './src/app.css',
  './src/data/documents.js',
  './src/editor/editor.js',
  './src/editor/font-size.js',
  './src/editor/repair.js',
  './src/editor/toolbar.js',
  './src/platform/clipboard.js',
  './src/platform/idb.js',
  './src/platform/pwa.js',
  './src/ui/dropdown.js',
  './src/ui/toast.js',
  './vendor/jsoneditor.min.js',
  './vendor/jsoneditor.min.css',
  './vendor/worker-json.js',
  './vendor/img/jsoneditor-icons.svg'
]

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE)
      .then((cache) => cache.addAll(ASSETS))
      .then(() => self.skipWaiting())
  )
})

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((key) => key !== CACHE).map((key) => caches.delete(key))))
      .then(() => self.clients.claim())
  )
})

self.addEventListener('fetch', (event) => {
  if (event.request.method !== 'GET') return

  // ignoreSearch: 入口带着 ?clipboard 之类的参数，不忽略 query 会缓存未命中
  event.respondWith(
    caches.match(event.request, { ignoreSearch: true })
      .then((cached) => cached || fetch(event.request).then((response) => {
        if (response.ok && new URL(event.request.url).origin === location.origin) {
          const copy = response.clone()
          caches.open(CACHE).then((cache) => cache.put(event.request, copy))
        }
        return response
      }))
  )
})
