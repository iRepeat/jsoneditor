/* global JSONEditor */
import { saveDraft } from '../data/documents.js'
import { closeDropdown } from '../ui/dropdown.js'
import { toast } from '../ui/toast.js'
import { applyFontSize } from './font-size.js'
import { repairJSON, unwrapOnly } from './repair.js'
import { installToolbar } from './toolbar.js'

const MODES = ['code', 'form', 'text', 'tree', 'view', 'preview']
const ERROR_DURATION = 5000
const REPAIR_TITLE = '智能修复 JSON：优先无损反转义与语法修复；若存在需删改的异常字符，会先展示或二次点击确认，并支持查看改动详情与撤销'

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
 * 接管 jsoneditor 原生修复按钮与 editor.repair()，在不增加额外按钮的情况下提供更透明、可控的修复体验：
 * 1. 先尝试无损解壳（反转义/去代码块/解码）；若解壳后本身合法直接格式化。
 * 2. 若解壳后仍有语法错误，分两步：
 *    - 首次点击（从转义态进来且需要删改正文字符才能修通时）：先落盘无损反转义后的源码，
 *      让 Ace 红波浪线标出问题位置，并提示“已反转义，发现语法错误；再次点击将自动清理修复”。
 *    - 再次点击（或本身就是未转义源码）：执行完整修复，并把每一处删改/替换列在 toast 的「详情」里 + 提供「撤销」按钮。
 */
function enhanceRepair (container, editor) {
  const runRepair = () => {
    const raw = editor.getText()
    if (!raw.trim()) {
      toast('warn', '无内容可修复')
      return
    }

    const indent = editor.indentation || 2
    const undoAction = {
      label: '撤销',
      onClick: () => {
        applyRepairedText(editor, raw)
        toast('good', '已还原修复前的内容', 1500)
      }
    }

    // 第一步：若外层只是转义/包裹，但解壳后内部不是合法 JSON，先检查是否需要删改正文
    const unwrapped = unwrapOnly(raw)
    if (unwrapped.changed && !isValidJson(unwrapped.text)) {
      let probe = null
      try {
        probe = repairJSON(unwrapped.text, { indent, mode: 'aggressive' })
      } catch {}

      // 若后续修复会删除/改写正文内容，首次点击停在“已无损反转义”这一步，把控制权交给用户
      if (!probe || probe.destructive) {
        applyRepairedText(editor, unwrapped.text)
        const unwrapLabel = unwrapped.actions.join('、') || '反转义'
        const previewLines = probe ? formatEditDetails(probe.edits) : []
        toast('warn', `已${unwrapLabel}，内部仍有语法错误（再点一次自动修复）`, {
          duration: 5000,
          details: previewLines.map((line) => '待修复：' + line),
          actions: [undoAction]
        })
        return
      }
    }

    // 第二步：执行修复（若是普通未转义源码或无损可修，直接修复）
    try {
      const result = repairJSON(raw, { indent, mode: 'aggressive' })
      if (!result.changed) {
        toast('good', '已是合法 JSON')
        return
      }

      applyRepairedText(editor, result.text)

      const summary = result.actions.slice(0, 3).join('、')
      const hint = result.remainingEmbedded > 0
        ? `（再点一次可展开 ${result.remainingEmbedded} 处嵌套转义）`
        : ''
      const details = formatEditDetails(result.edits)

      if (result.destructive) {
        toast('warn', `已修复（含内容删改）：${summary}${hint}`, {
          duration: 6000,
          details,
          actions: [undoAction]
        })
      } else {
        toast('good', `已修复：${summary}${hint}`, {
          duration: result.remainingEmbedded > 0 ? 3500 : 2400,
          details: details.length > 0 ? details : undefined,
          actions: details.length > 0 ? [undoAction] : undefined
        })
      }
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

function isValidJson (text) {
  try {
    JSON.parse(text)
    return true
  } catch {
    return false
  }
}

function formatEditDetails (edits) {
  if (!Array.isArray(edits) || edits.length === 0) return []
  return edits.map((e) => {
    const loc = e.line ? `第 ${e.line} 行 ` : ''
    if (e.before !== undefined && e.after !== undefined) {
      return `${loc}${e.label}：${e.before} → ${e.after}`
    }
    if (e.before !== undefined) {
      return `${loc}${e.label}：${e.before}`
    }
    if (e.after !== undefined) {
      return `${loc}${e.label}：${e.after}`
    }
    return `${loc}${e.label}`
  })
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
