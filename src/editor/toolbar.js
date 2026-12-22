import { readHistory, pushHistory, removeHistory } from '../data/documents.js'
import { showDropdown } from '../ui/dropdown.js'
import { toast } from '../ui/toast.js'
import { applyFontSize, zoom } from './font-size.js'

const MARKER = 'data-jsonedit-toolbar'

export function installToolbar (container, editor) {
  const menu = container.querySelector('.jsoneditor-menu')
  if (!menu || menu.querySelector('[' + MARKER + ']')) return

  const history = appendButton(menu, '历史 ▾', '最近 20 次手动保存', '25px', '0px')
  history.onclick = async () => {
    history.blur()
    const items = await readHistory()
    if (!items.length) {
      toast('warn', '暂无历史记录')
      return
    }
    showDropdown(history, items.map((item) => {
      const time = relativeTime(item.timestamp)
      const { preview, fullPreview } = summarizeHistory(item.value)
      return {
        text: time,
        subtext: preview,
        title: `${formatClock(item.timestamp)} (${time})\n${fullPreview}`,
        select: () => {
          if (typeof item.value === 'string') editor.setText(item.value)
          else editor.set(item.value)
        },
        remove: async () => {
          await removeHistory(item.timestamp)
        }
      }
    }))
  }

  const save = appendButton(menu, '保存', '保存当前内容到历史记录', '0px')
  save.onclick = async () => {
    save.blur()
    const text = editor.getText()
    if (!text.trim() || text.trim() === '{}') {
      toast('warn', '无数据')
      return
    }
    await pushHistory(text)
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

function formatClock (timestamp) {
  const d = new Date(timestamp)
  const pad = (n) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`
}

function summarizeHistory (value) {
  const raw = typeof value === 'string' ? value : JSON.stringify(value)
  const compact = raw.replace(/\s+/g, ' ').trim()
  const fullPreview = compact.length > 200 ? compact.slice(0, 200) + '…' : compact

  let parsed = value
  if (typeof value === 'string') {
    try {
      parsed = JSON.parse(value)
    } catch {
      return { preview: truncate(compact, 42), fullPreview }
    }
  }

  if (Array.isArray(parsed)) {
    const head = parsed.length > 0 ? truncate(JSON.stringify(parsed[0]), 32) : ''
    return {
      preview: head ? `[${parsed.length}] ${head}` : '[]',
      fullPreview
    }
  }

  if (parsed !== null && typeof parsed === 'object') {
    const keys = Object.keys(parsed)
    if (keys.length === 0) return { preview: '{}', fullPreview }
    const pairs = keys.slice(0, 4).map((k) => `${k}: ${formatShortVal(parsed[k])}`)
    const more = keys.length > 4 ? ', …' : ''
    return {
      preview: truncate(`{${pairs.join(', ')}${more}}`, 42),
      fullPreview
    }
  }

  return { preview: truncate(compact, 42), fullPreview }
}

function formatShortVal (val) {
  if (val === null) return 'null'
  if (typeof val === 'string') return `"${truncate(val.replace(/\s+/g, ' '), 12)}"`
  if (typeof val === 'number' || typeof val === 'boolean') return String(val)
  if (Array.isArray(val)) return `[${val.length}]`
  return '{…}'
}

function truncate (str, max) {
  return str.length > max ? str.slice(0, max) + '…' : str
}
