export function registerServiceWorker () {
  if (!/^https?:$/.test(location.protocol) || !('serviceWorker' in navigator)) return
  addEventListener('load', () => {
    navigator.serviceWorker.register('./sw.js').catch(() => {})
  })
}
