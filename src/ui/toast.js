const DEFAULT_DURATION = 2000
const LEAVE_DURATION = 180

let stack = null

export function toast (level, message, duration = DEFAULT_DURATION) {
  const element = document.createElement('div')
  element.className = 'toast toast--' + level
  element.textContent = message
  container().appendChild(element)

  setTimeout(() => {
    element.classList.add('toast--leaving')
    setTimeout(() => element.remove(), LEAVE_DURATION)
  }, duration)
}

function container () {
  if (!stack?.isConnected) {
    stack = document.createElement('div')
    stack.className = 'toast-stack'
    document.body.appendChild(stack)
  }
  return stack
}
