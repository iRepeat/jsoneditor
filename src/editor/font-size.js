const KEY = 'jsoneditor:font-size'
const DEFAULT = 15
const MIN = 12
const STEP = 2

export function getFontSize () {
  const size = parseInt(localStorage.getItem(KEY), 10)
  return Number.isFinite(size) && size >= MIN ? size : DEFAULT
}

export function zoom (direction) {
  const size = Math.max(MIN, getFontSize() + direction * STEP)
  localStorage.setItem(KEY, String(size))
  return size
}

/** 只有 code 模式存在 .ace_editor，其它模式静默跳过 */
export function applyFontSize (container) {
  const ace = container.querySelector('.ace_editor')
  if (ace) ace.style.fontSize = getFontSize() + 'px'
}
