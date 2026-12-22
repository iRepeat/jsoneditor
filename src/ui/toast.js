const DEFAULT_DURATION = 2000
const LEAVE_DURATION = 180

let stack = null

/**
 * 显示一条通知；支持可选的交互细节（details 折叠项 + 操作按钮如“撤销”）
 * @param {'good'|'warn'|'bad'} level
 * @param {string} message
 * @param {number|object} [options] 传数字等价于 duration
 */
export function toast (level, message, options = DEFAULT_DURATION) {
  const opts = typeof options === 'number' ? { duration: options } : (options || {})
  const duration = opts.duration ?? DEFAULT_DURATION
  const details = opts.details || []
  const actions = opts.actions || []
  const interactive = details.length > 0 || actions.length > 0

  const element = document.createElement('div')
  element.className = 'toast toast--' + level + (interactive ? ' toast--interactive' : '')

  const header = document.createElement('div')
  header.className = 'toast__header'

  const text = document.createElement('span')
  text.className = 'toast__message'
  text.textContent = message
  header.appendChild(text)

  let detailsPanel = null
  if (details.length > 0) {
    const toggle = document.createElement('button')
    toggle.type = 'button'
    toggle.className = 'toast__btn'
    toggle.textContent = `详情(${details.length})`
    toggle.onclick = () => {
      if (!detailsPanel) return
      const expanded = detailsPanel.hidden
      detailsPanel.hidden = !expanded
      toggle.textContent = expanded ? '收起' : `详情(${details.length})`
      if (expanded) pauseTimer()
    }
    header.appendChild(toggle)
  }

  for (const act of actions) {
    const btn = document.createElement('button')
    btn.type = 'button'
    btn.className = 'toast__btn'
    btn.textContent = act.label
    btn.onclick = () => {
      act.onClick?.()
      dismiss()
    }
    header.appendChild(btn)
  }

  if (interactive) {
    const close = document.createElement('button')
    close.type = 'button'
    close.className = 'toast__close'
    close.title = '关闭'
    close.textContent = '×'
    close.onclick = dismiss
    header.appendChild(close)
  }

  element.appendChild(header)

  if (details.length > 0) {
    detailsPanel = document.createElement('ul')
    detailsPanel.className = 'toast__details'
    detailsPanel.hidden = !opts.openDetails
    for (const item of details) {
      const li = document.createElement('li')
      li.textContent = item
      detailsPanel.appendChild(li)
    }
    element.appendChild(detailsPanel)
  }

  container().appendChild(element)

  let timer = null
  let dismissed = false

  function schedule () {
    clearTimeout(timer)
    timer = setTimeout(dismiss, duration)
  }

  function pauseTimer () {
    clearTimeout(timer)
    timer = null
  }

  function dismiss () {
    if (dismissed) return
    dismissed = true
    clearTimeout(timer)
    element.classList.add('toast--leaving')
    setTimeout(() => element.remove(), LEAVE_DURATION)
  }

  if (interactive) {
    element.addEventListener('mouseenter', pauseTimer)
    element.addEventListener('mouseleave', () => {
      if (!detailsPanel || detailsPanel.hidden) schedule()
    })
  }

  schedule()
  return { dismiss }
}

function container () {
  if (!stack?.isConnected) {
    stack = document.createElement('div')
    stack.className = 'toast-stack'
    document.body.appendChild(stack)
  }
  return stack
}
