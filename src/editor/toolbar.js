import { readHistory, pushHistory } from '../data/documents.js'
import { showDropdown } from '../ui/dropdown.js'
import { toast } from '../ui/toast.js'
import { applyFontSize, zoom } from './font-size.js'

const MARKER = 'data-jsonedit-toolbar'

export function installToolbar (container, editor) {
  const menu = container.querySelector('.jsoneditor-menu')
  if (!menu || menu.querySelector('[' + MARKER + ']')) return

  const history = appendButton(menu, '历史 ▾', '最近 5 次手动保存', '25px', '0px')
  history.onclick = async () => {
    history.blur()
    const items = await readHistory()
    if (!items.length) {
      toast('warn', '暂无历史记录')
      return
    }
    showDropdown(history, items.map((item) => ({
      text: relativeTime(item.timestamp),
      select: () => editor.set(item.value)
    })))
  }

  const save = appendButton(menu, '保存', '保存当前内容到历史记录', '0px')
  save.onclick = async () => {
    save.blur()
    let value
    try {
      value = editor.get()
    } catch (e) {
      toast('warn', '格式异常')
      return
    }
    if (value === undefined || JSON.stringify(value) === '{}') {
      toast('warn', '无数据')
      return
    }
    await pushHistory(value)
    toast('good', '保存成功')
  }

  for (const [text, title, direction, marginLeft] of [
    ['T+', '放大字体', 1, '25px'],
    ['T-', '缩小字体', -1, '0px']
  ]) {
    const button = appendButton(menu, text, title, marginLeft, '0px')
    button.onclick = () => {
      zoom(direction)
      applyFontSize(container)
      button.blur()
    }
  }
}

function appendButton (menu, text, title, marginLeft, marginRight) {
  const button = document.createElement('button')
  button.type = 'button'
  button.className = 'jsoneditor-modes jsoneditor-separator'
  button.setAttribute(MARKER, '')
  button.textContent = text
  button.title = title
  button.style.marginLeft = marginLeft
  if (marginRight) button.style.marginRight = marginRight

  // 下拉靠 .jsoneditor-contextmenu-root 定位，需要一个 relative 的父容器
  const frame = document.createElement('div')
  frame.className = 'jsoneditor-modes'
  frame.style.position = 'relative'
  frame.appendChild(button)
  menu.appendChild(frame)
  return button
}

const UNITS = [
  ['年', 31536000], ['个月', 2592000], ['星期', 604800],
  ['天', 86400], ['小时', 3600], ['分钟', 60], ['秒', 1]
]

function relativeTime (timestamp) {
  const seconds = Math.round((Date.now() - timestamp) / 1000)
  const suffix = seconds >= 0 ? '前' : '后'
  const abs = Math.abs(seconds)
  for (const [unit, size] of UNITS) {
    const value = Math.floor(abs / size)
    if (value !== 0) return value + unit + suffix
  }
  return '刚刚'
}
