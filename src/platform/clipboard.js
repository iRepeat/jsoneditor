export function read () {
  if (!navigator.clipboard?.readText) {
    return Promise.reject(new Error('Clipboard API unavailable'))
  }
  return navigator.clipboard.readText()
}

/** 读不到剪贴板时（网页形态未授权 / 被拒 / 页面无焦点）的降级入口 */
export function onNextPaste (handler) {
  const listener = (event) => {
    const text = event.clipboardData?.getData('text')
    if (!text) return
    event.preventDefault()
    event.stopPropagation()
    document.removeEventListener('paste', listener, true)
    handler(text)
  }
  document.addEventListener('paste', listener, true)
  return () => document.removeEventListener('paste', listener, true)
}
