/* global JSONEditor */
import { saveDraft } from '../data/documents.js'
import { closeDropdown } from '../ui/dropdown.js'
import { toast } from '../ui/toast.js'
import { applyFontSize } from './font-size.js'
import { repairJSON } from './repair.js'
import { installToolbar } from './toolbar.js'

const MODES = ['code', 'form', 'text', 'tree', 'view', 'preview']
const ERROR_DURATION = 5000
const REPAIR_TITLE = '智能修复 JSON：支持反转义、提取日志正文、修复引号/注释/逗号/截断；再次点击可展开嵌套转义 JSON'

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
      enhanceRepair(container, editor)
      installToolbar(container, editor)
      applyFontSize(container)
    }
  })

  enhanceRepair(container, editor)
  installToolbar(container, editor)
  applyFontSize(container)
  editor.focus()
  return editor
}

/**
 * 接管 jsoneditor 原生修复按钮与 editor.repair()，在不增加额外按钮的情况下提供更强的修复能力
 */
function enhanceRepair (container, editor) {
  const runRepair = () => {
    const raw = editor.getText()
    if (!raw.trim()) {
      toast('warn', '无内容可修复')
      return
    }
    try {
      const indent = editor.indentation || 2
      const { text, changed, actions, remainingEmbedded } = repairJSON(raw, { indent })
      if (!changed) {
        toast('good', '已是合法 JSON')
        return
      }
      applyRepairedText(editor, text)
      const summary = actions.slice(0, 3).join('、')
      const hint = remainingEmbedded > 0 ? `（再点一次可展开 ${remainingEmbedded} 处嵌套转义）` : ''
      toast('good', `已修复：${summary}${hint}`, remainingEmbedded > 0 ? 3200 : 2200)
    } catch (error) {
      toast('bad', '修复失败：' + (error?.message || String(error)), ERROR_DURATION)
    }
  }

  editor.repair = runRepair

  const repairBtn = container.querySelector('.jsoneditor-repair')
  if (repairBtn) {
    repairBtn.title = REPAIR_TITLE
    repairBtn.onclick = () => {
      repairBtn.blur()
      runRepair()
    }
  }
}

/** 写入修复结果，尽量保留 Ace 的撤销栈（Ctrl+Z 可还原），并同步草稿 */
function applyRepairedText (editor, text) {
  if (typeof editor.updateText === 'function') {
    editor.updateText(text)
  } else {
    editor.setText(text)
  }
  saveDraft(() => editor.getText())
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
