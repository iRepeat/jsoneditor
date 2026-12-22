import { readDraft } from './data/documents.js'
import { createEditor, showText } from './editor/editor.js'
import * as clipboard from './platform/clipboard.js'
import { registerServiceWorker } from './platform/pwa.js'
import { toast } from './ui/toast.js'

const HINT_TIMEOUT = 8000

// 无参数 = 上次的内容，?none = 空编辑器，?clipboard = 读剪贴板并格式化
const mode = decodeURIComponent(location.search.slice(1)).trim()

// 剪贴板先发起，让它和编辑器初始化的开销重叠
const clipboardText = mode === 'clipboard' ? clipboard.read() : null

const container = document.getElementById('jsoneditor')
const editor = createEditor(container)
window.editor = editor // 方便在 DevTools 里直接操作

registerServiceWorker()
load()

async function load () {
  if (mode === 'none') {
    editor.setText('')
    return
  }

  if (mode === 'clipboard') {
    let text
    try {
      text = await clipboardText
    } catch (e) {
      editor.setText('')
      waitForPaste()
      return
    }
    show(text)
    return
  }

  const draft = await readDraft()
  if (draft === undefined || draft === null) editor.setText('')
  else if (typeof draft === 'string') editor.setText(draft)
  else editor.set(draft)
}

function show (text) {
  if (!showText(editor, text)) toast('warn', '不是合法的 JSON')
}

function waitForPaste () {
  const hint = document.createElement('div')
  hint.className = 'paste-hint'
  hint.textContent = '无法自动读取剪贴板，按 Ctrl+V 粘贴'
  document.body.appendChild(hint)

  const cancel = clipboard.onNextPaste((text) => {
    hint.remove()
    show(text)
  })

  setTimeout(() => {
    hint.remove()
    cancel()
  }, HINT_TIMEOUT)
}
