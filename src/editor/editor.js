/* global JSONEditor */
import { saveDraft } from '../data/documents.js'
import { closeDropdown } from '../ui/dropdown.js'
import { toast } from '../ui/toast.js'
import { applyFontSize } from './font-size.js'
import { installToolbar } from './toolbar.js'

const MODES = ['code', 'form', 'text', 'tree', 'view', 'preview']
const ERROR_DURATION = 5000

// ace 默认把 json worker 内嵌成 data: URL，会被扩展页的 CSP（script-src 'self'）拦掉，
// 结果是编辑区完全没有语法错误提示。换成打包进来的 worker 文件，两种形态行为一致。
JSONEditor.ace.config.set('loadWorkerFromBlob', false)
JSONEditor.ace.config.setModuleUrl('ace/mode/json_worker', new URL('../../vendor/worker-json.js', import.meta.url).href)

export function createEditor (container) {
  const editor = new JSONEditor(container, {
    mode: 'code',
    modes: MODES,
    onChange: () => saveDraft(() => editor.getText()),
    // 不给 onError 的话 jsoneditor 会退化成 window.alert
    onError: (error) => toast('bad', error?.message || String(error), ERROR_DURATION),
    // 切模式时 jsoneditor 会重建整个菜单栏，自定义按钮得跟着重装
    onModeChange: () => {
      closeDropdown()
      installToolbar(container, editor)
      applyFontSize(container)
    }
  })

  installToolbar(container, editor)
  applyFontSize(container)
  editor.focus()
  return editor
}

/** 合法 JSON 就格式化，不合法也把原文放进去让用户就地修。返回是否解析成功 */
export function showText (editor, text) {
  if (!text) {
    editor.setText('')
    return true
  }
  try {
    editor.set(JSON.parse(text))
    return true
  } catch (e) {
    editor.setText(text)
    return false
  }
}
