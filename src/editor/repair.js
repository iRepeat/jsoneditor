/**
 * 强力 JSON 修复器（零外部依赖，纯字符串/状态机 + 启发式修复）
 *
 * 两档策略，避免“未经确认就删改用户内容”：
 * - conservative（默认，首次点击）：只做无损解码与常规语法修复（反转义、去代码块/JSONP/URL/Base64、
 *   修引号/注释/逗号/冒号/Python&JS字面量/数字格式/补全括号），不静默删除正文里的异常文本，也不展开嵌套 JSON 字符串。
 *   若安全修复已能产出合法 JSON，但检测到可疑噪点或外层日志/杂文或嵌套转义，返回 `nextSuggestion` 提示用户“再点一次可执行进一步清理”。
 *   若常规修复本身就解析失败、必须删除/提取才能救活，则会进入清理修复并把每一处删改记录在 `edits` 中供用户查看与撤回。
 * - aggressive（二次点击，或兜底）：允许提取正文、清理孤立噪点/异常字符、展开嵌套 JSON 字符串，并把全部删改/改动记录在 `edits` 中。
 */

const ESCAPE_CHAR = {
  '"': '"',
  '\\': '\\',
  '/': '/',
  b: '\b',
  f: '\f',
  n: '\n',
  r: '\r',
  t: '\t'
}

const CONTROL_ESCAPE = {
  '\b': '\\b',
  '\f': '\\f',
  '\n': '\\n',
  '\r': '\\r',
  '\t': '\\t'
}

const DOUBLE_QUOTES = new Set(['"', '\u201c', '\u201d', '\u300c', '\u300d', '\uff02'])
const SINGLE_QUOTES = new Set(["'", '\u2018', '\u2019', '`', '\u00b4', '\uff07'])
const SPECIAL_WHITESPACE = /^[\u00a0\u1680\u2000-\u200a\u202f\u205f\u3000\ufeff]$/

/**
 * 修复入口
 * @param {string} input 原始文本
 * @param {object} [options]
 * @param {number} [options.indent=2] 输出缩进空格数
 * @param {'safe'|'aggressive'} [options.mode='safe']
 *   - 'safe'：先仅做无损解壳与纯语法修复，不静默删除正文字符；仅当不删/不提取就完全无法解析时，才允许破坏性恢复，并详记 edits
 *   - 'aggressive'：允许清理异常噪点、提取正文、展开嵌套转义字符串，并详记 edits
 * @returns {{
 *   text: string,
 *   changed: boolean,
 *   actions: string[],
 *   edits: Array<{ kind: 'delete'|'replace'|'unwrap'|'extract'|'insert', label: string, line?: number, before?: string, after?: string }>,
 *   destructive: boolean,
 *   remainingEmbedded: number
 * }}
 */
export function repairJSON (input, { indent = 2, mode = 'safe' } = {}) {
  const raw = typeof input === 'string' ? input : String(input ?? '')
  if (!raw.trim()) {
    return { text: raw, changed: false, actions: [], edits: [], destructive: false, remainingEmbedded: 0 }
  }

  const actions = []
  const edits = []
  let text = raw

  // 0. 去掉 BOM / 零宽字符
  const cleanedBom = text.replace(/^\uFEFF/, '').replace(/[\u200B-\u200D\uFEFF]/g, '')
  if (cleanedBom !== text) {
    const removedCount = text.length - cleanedBom.length
    text = cleanedBom
    actions.push('清理不可见字符')
    edits.push({ kind: 'delete', label: '清理不可见字符', before: `${removedCount} 个零宽/BOM 字符` })
  }

  // 1. 剥离外层非 JSON 包装（Markdown 代码块 / 变量赋值 / 编码 / 转义字符串）
  text = unwrapLayers(text, actions, edits)

  // 2. 尝试直接解析
  let parsed = tryParse(text)

  // 3. 若直接解析失败，进行容错语法修复
  if (!parsed.ok) {
    // 3a. 先尝试：若明显是“日志前缀 + 正文 JSON”，提取正文（记录被裁掉的前后缀到 edits）
    const prefExtracted = shouldExtractBeforeSyntaxRepair(text) ? extractAndRepair(text, actions, edits, mode) : null
    if (prefExtracted) {
      parsed = tryParse(prefExtracted)
      text = prefExtracted
    } else {
      // 3b. 按当前 mode 跑语法修复
      const repaired = repairSyntax(text, actions, edits, { allowDeleteNoise: mode === 'aggressive' })
      parsed = tryParse(repaired)
      if (parsed.ok) {
        text = repaired
      } else if (mode === 'safe') {
        // safe 模式失败，自动升级成允许删噪点再试一次，并把删掉的内容如实记在 edits 里
        const fallbackActions = []
        const fallbackEdits = []
        const aggressiveRepaired = repairSyntax(text, fallbackActions, fallbackEdits, { allowDeleteNoise: true })
        parsed = tryParse(aggressiveRepaired)
        if (parsed.ok) {
          actions.push(...fallbackActions)
          edits.push(...fallbackEdits)
          text = aggressiveRepaired
        } else {
          const extracted = extractAndRepair(text, actions, edits, 'aggressive')
          if (extracted) {
            parsed = tryParse(extracted)
            text = extracted
          } else {
            throw parsed.error
          }
        }
      } else {
        const extracted = extractAndRepair(text, actions, edits, 'aggressive')
        if (extracted) {
          parsed = tryParse(extracted)
          text = extracted
        } else {
          throw parsed.error
        }
      }
    }
  }

  // 4. 若解析结果本身还是字符串且看起来像 JSON（例如转义串原本缺尾引号，补全后才解开），继续剥壳修复
  let guard = 0
  while (parsed.ok && typeof parsed.value === 'string' && guard++ < 5) {
    const inner = parsed.value
    if (!looksLikeJsonContainer(inner)) break
    const innerActions = []
    const innerEdits = []
    const next = unwrapLayers(inner, innerActions, innerEdits)
    let nextParsed = tryParse(next)
    if (!nextParsed.ok) {
      const nextRepaired = repairSyntax(next, innerActions, innerEdits, { allowDeleteNoise: mode === 'aggressive' })
      nextParsed = tryParse(nextRepaired)
      if (!nextParsed.ok && mode === 'safe') {
        const fbActions = []
        const fbEdits = []
        const fb = repairSyntax(next, fbActions, fbEdits, { allowDeleteNoise: true })
        nextParsed = tryParse(fb)
        if (nextParsed.ok) {
          innerActions.push(...fbActions)
          innerEdits.push(...fbEdits)
        }
      }
      if (!nextParsed.ok) break
    }
    parsed = nextParsed
    actions.push('反转义', ...innerActions)
    edits.push(...innerEdits)
  }

  // 5. 若原始内容本来就是合法 JSON 且尚未发生任何变化：尝试递归展开内部被 JSON 字符串化的字段（如 {"data": "{\"a\":1}"}）
  if (actions.length === 0 && parsed.ok && isContainer(parsed.value)) {
    const expandedCount = expandEmbeddedJsonStrings(parsed.value, edits)
    if (expandedCount > 0) {
      actions.push(`展开 ${expandedCount} 处嵌套转义 JSON`)
    }
  }

  const formatted = JSON.stringify(parsed.value, null, indent)
  const uniqueActions = [...new Set(actions)]
  const changed = formatted !== raw
  if (changed && uniqueActions.length === 0) uniqueActions.push('格式化')

  const remainingEmbedded = isContainer(parsed.value) ? countEmbeddedJsonStrings(parsed.value) : 0
  const destructive = edits.some((e) => e.kind === 'delete' || e.kind === 'extract' || e.kind === 'replace')

  return {
    text: formatted,
    changed,
    actions: uniqueActions,
    edits,
    destructive,
    remainingEmbedded
  }
}

/**
 * 单独执行“仅反转义 / 解壳”检查，用于区分：
 * - 第一步只反转义后，内部还有语法错误（让用户先看到干净的未转义源码，还是直接修？）
 */
export function unwrapOnly (input) {
  const raw = typeof input === 'string' ? input : String(input ?? '')
  const actions = []
  const edits = []
  let text = raw.replace(/^\uFEFF/, '').replace(/[\u200B-\u200D\uFEFF]/g, '')
  text = unwrapLayers(text, actions, edits)
  return { text, changed: text !== raw, actions: [...new Set(actions)], edits }
}

function tryParse (text) {
  try {
    return { ok: true, value: JSON.parse(text) }
  } catch (error) {
    return { ok: false, error }
  }
}

/**
 * 统计容器内仍可展开的嵌套 JSON 字符串字段数量，用于在修复完成后提示“再次点击可展开”
 */
export function countEmbeddedJsonStrings (value) {
  let count = 0
  if (Array.isArray(value)) {
    for (const item of value) {
      if (typeof item === 'string' && tryExpandStringField(item) !== null) count++
      else if (isContainer(item)) count += countEmbeddedJsonStrings(item)
    }
  } else if (isContainer(value)) {
    for (const key of Object.keys(value)) {
      const val = value[key]
      if (typeof val === 'string' && tryExpandStringField(val) !== null) count++
      else if (isContainer(val)) count += countEmbeddedJsonStrings(val)
    }
  }
  return count
}

function isContainer (val) {
  return val !== null && typeof val === 'object'
}

function looksLikeJsonContainer (str) {
  if (typeof str !== 'string') return false
  const t = str.trim()
  if (t.length < 2) return false
  const first = t[0]
  if (first === '{' || first === '[') return true
  if (/^["']?\s*\\?["']?\s*[{\[]/.test(t)) return true
  if (t.includes('\\"') && (t.includes('{') || t.includes('['))) return true
  return false
}

function snippet (str, max = 48) {
  const oneLine = String(str).replace(/\r/g, '').replace(/\n/g, '↵').trim()
  return oneLine.length > max ? oneLine.slice(0, max) + '…' : oneLine
}

function lineNumberAt (text, index) {
  let line = 1
  const limit = Math.min(index, text.length)
  for (let i = 0; i < limit; i++) {
    if (text[i] === '\n') line++
  }
  return line
}

/**
 * 迭代剥离多层外包装
 */
function unwrapLayers (input, actions, edits) {
  let text = input
  for (let round = 0; round < 8; round++) {
    const before = text
    const trimmed = text.trim()

    // 1) Markdown 代码块
    const fence = trimmed.match(/^```(?:json5?|jsonc|javascript|js|txt)?\s*\r?\n([\s\S]*?)\r?\n?```$/i)
    if (fence) {
      text = fence[1]
      actions.push('去除 Markdown 代码块')
      edits.push({ kind: 'unwrap', label: '去除 Markdown 代码块' })
      continue
    }

    // 2) 前导赋值 / export / return 语句（如 const data = {...};）
    const assign = trimmed.match(/^((?:(?:export\s+default|return|var|let|const)\s+)?(?:[A-Za-z_$][\w$.]*\s*=\s*))([\s\S]+?)(;?)$/)
    if (assign && /^[\s"'`{\[]/.test(assign[2])) {
      text = assign[2]
      actions.push('去除赋值语句')
      edits.push({ kind: 'unwrap', label: '去除赋值包装', before: snippet(assign[1]) })
      continue
    }

    // 3) JSONP: callback({...});
    const jsonp = trimmed.match(/^([A-Za-z_$][\w$.]*)\s*\(\s*([\s\S]*?)\s*\)\s*;?$/)
    if (jsonp && /^[\s"'`{\[]/.test(jsonp[2])) {
      text = jsonp[2]
      actions.push('去除 JSONP 包装')
      edits.push({ kind: 'unwrap', label: '去除 JSONP 包装', before: `${jsonp[1]}(...)` })
      continue
    }

    // 4) URL 编码的 JSON
    if (/^%(?:7[bB]|5[bB]|22)/.test(trimmed)) {
      try {
        const decoded = decodeURIComponent(trimmed.replace(/\+/g, '%20'))
        if (decoded !== trimmed && looksLikeJsonContainer(decoded)) {
          text = decoded
          actions.push('URL 解码')
          edits.push({ kind: 'unwrap', label: 'URL 解码' })
          continue
        }
      } catch {}
    }

    // 5) Base64 编码的 JSON
    if (/^[A-Za-z0-9+/_-]{12,}={0,2}$/.test(trimmed) && /^(?:eyJ|W[3z]|In[st])/.test(trimmed)) {
      const decoded = tryDecodeBase64(trimmed)
      if (decoded && looksLikeJsonContainer(decoded)) {
        text = decoded
        actions.push('Base64 解码')
        edits.push({ kind: 'unwrap', label: 'Base64 解码' })
        continue
      }
    }

    // 6) 带引号包裹的转义 JSON 字符串
    const unquoted = tryUnescapeQuotedString(trimmed)
    if (unquoted !== null) {
      text = unquoted
      actions.push('反转义字符串')
      edits.push({ kind: 'unwrap', label: '反转义字符串' })
      continue
    }

    // 7) 无外层引号但内部是转义 JSON
    const bareUnescaped = tryUnescapeBareJson(trimmed)
    if (bareUnescaped !== null) {
      text = bareUnescaped
      actions.push('去除多余转义')
      edits.push({ kind: 'unwrap', label: '去除多余转义' })
      continue
    }

    // 8) CSV 双双引号转义
    const csvUnescaped = tryUnescapeCsvQuotes(trimmed)
    if (csvUnescaped !== null) {
      text = csvUnescaped
      actions.push('反转义双引号')
      edits.push({ kind: 'unwrap', label: '反转义双引号' })
      continue
    }

    if (text === before) break
  }
  return text
}

function tryDecodeBase64 (str) {
  try {
    const normalized = str.replace(/-/g, '+').replace(/_/g, '/')
    const pad = normalized.length % 4 === 0 ? '' : '='.repeat(4 - (normalized.length % 4))
    const bin = atob(normalized + pad)
    const bytes = Uint8Array.from(bin, (c) => c.charCodeAt(0))
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes)
  } catch {
    return null
  }
}

function tryUnescapeQuotedString (trimmed) {
  if (trimmed.length < 4) return null
  const open = trimmed[0]
  const isDouble = open === '"' || open === '\u201c'
  const isSingle = open === "'" || open === '`'
  if (!isDouble && !isSingle) return null

  const close = trimmed[trimmed.length - 1]
  const hasMatchingClose =
    (isDouble && (close === '"' || close === '\u201d')) ||
    (isSingle && close === open)

  if (open === '"' && close === '"') {
    const parsed = tryParse(trimmed)
    if (parsed.ok && typeof parsed.value === 'string' && looksLikeJsonContainer(parsed.value)) {
      return parsed.value
    }
  }

  if (!isWholeQuotedBlob(trimmed, open, hasMatchingClose)) return null

  const body = hasMatchingClose ? trimmed.slice(1, -1) : trimmed.slice(1)
  const unescaped = unescapeStringBody(body, isSingle ? "'" : '"')
  if (looksLikeJsonContainer(unescaped)) return unescaped
  return null
}

function isWholeQuotedBlob (str, openQuote, hasMatchingClose) {
  const closeQuote = openQuote === '\u201c' ? '\u201d' : openQuote
  const limit = hasMatchingClose ? str.length - 1 : str.length
  let escaped = false
  for (let i = 1; i < limit; i++) {
    const ch = str[i]
    if (escaped) {
      escaped = false
      continue
    }
    if (ch === '\\') {
      escaped = true
      continue
    }
    if (ch === closeQuote) return false
  }
  return true
}

function unescapeStringBody (body, quoteChar) {
  let out = ''
  for (let i = 0; i < body.length; i++) {
    const ch = body[i]
    if (ch !== '\\' || i + 1 >= body.length) {
      out += ch
      continue
    }
    const next = body[i + 1]
    if (next in ESCAPE_CHAR) {
      out += ESCAPE_CHAR[next]
      i++
    } else if (next === quoteChar || next === "'" || next === '`') {
      out += next
      i++
    } else if (next === 'u' && /^[0-9a-fA-F]{4}$/.test(body.slice(i + 2, i + 6))) {
      out += String.fromCharCode(parseInt(body.slice(i + 2, i + 6), 16))
      i += 5
    } else if (next === 'x' && /^[0-9a-fA-F]{2}$/.test(body.slice(i + 2, i + 4))) {
      out += String.fromCharCode(parseInt(body.slice(i + 2, i + 4), 16))
      i += 3
    } else {
      out += next
      i++
    }
  }
  return out
}

function tryUnescapeBareJson (trimmed) {
  if (tryParse(trimmed).ok) return null
  if (!/^[\[{]/.test(trimmed)) return null
  if (!/^[\[{](?:\s|\\[nrt])*\\"/.test(trimmed)) return null
  return unescapeStringBody(trimmed, '"')
}

function tryUnescapeCsvQuotes (trimmed) {
  if (tryParse(trimmed).ok) return null
  if (trimmed.startsWith('"') && trimmed.endsWith('"') && /^"\s*[\[{]\s*""/.test(trimmed)) {
    return trimmed.slice(1, -1).replace(/""/g, '"')
  }
  if (/^[\[{]\s*""/.test(trimmed)) {
    return trimmed.replace(/""/g, '"')
  }
  return null
}

function expandEmbeddedJsonStrings (node, edits, path = '$') {
  let count = 0
  if (Array.isArray(node)) {
    for (let i = 0; i < node.length; i++) {
      const val = node[i]
      const childPath = `${path}[${i}]`
      if (typeof val === 'string') {
        const expanded = tryExpandStringField(val)
        if (expanded !== null) {
          node[i] = expanded
          edits.push({ kind: 'unwrap', label: `展开字段 ${childPath}` })
          count += 1 + expandEmbeddedJsonStrings(expanded, edits, childPath)
        }
      } else if (isContainer(val)) {
        count += expandEmbeddedJsonStrings(val, edits, childPath)
      }
    }
  } else if (isContainer(node)) {
    for (const key of Object.keys(node)) {
      const val = node[key]
      const childPath = `${path}.${key}`
      if (typeof val === 'string') {
        const expanded = tryExpandStringField(val)
        if (expanded !== null) {
          node[key] = expanded
          edits.push({ kind: 'unwrap', label: `展开字段 ${childPath}` })
          count += 1 + expandEmbeddedJsonStrings(expanded, edits, childPath)
        }
      } else if (isContainer(val)) {
        count += expandEmbeddedJsonStrings(val, edits, childPath)
      }
    }
  }
  return count
}

function tryExpandStringField (str) {
  const t = str.trim()
  if (t.length < 2) return null
  if (!((t.startsWith('{') && t.endsWith('}')) || (t.startsWith('[') && t.endsWith(']')))) {
    return null
  }
  const parsed = tryParse(t)
  if (parsed.ok && isContainer(parsed.value)) return parsed.value
  if (/[:,"']/.test(t)) {
    try {
      const subActions = []
      const subEdits = []
      const repaired = repairSyntax(t, subActions, subEdits, { allowDeleteNoise: false })
      const reparsed = tryParse(repaired)
      if (reparsed.ok && isContainer(reparsed.value)) return reparsed.value
    } catch {}
  }
  return null
}

/**
 * 容错 JSON 语法修复器（递归下降解析 + 自动补全/纠错 + 详记删改日志）
 */
function repairSyntax (text, actions, edits, { allowDeleteNoise = true } = {}) {
  let pos = 0
  let out = ''
  const len = text.length
  const flags = new Set()

  const mark = (label) => flags.add(label)
  const recordEdit = (kind, label, atPos, before, after) => {
    edits.push({
      kind,
      label,
      line: atPos !== undefined ? lineNumberAt(text, atPos) : undefined,
      before: before !== undefined ? snippet(before) : undefined,
      after: after !== undefined ? snippet(after) : undefined
    })
  }

  if (!parseValue()) {
    throw new SyntaxError('无法识别有效的 JSON 内容')
  }

  // 支持 NDJSON / 逗号分隔的多个顶层值，自动合并为数组
  const hadTrailingComma = consumeChar(',')
  skipWhitespaceAndComments()

  const nextStartsContainer = pos < len && (text[pos] === '{' || text[pos] === '[')
  if (pos < len && (nextStartsContainer || (hadTrailingComma && isStartOfValue(text[pos])))) {
    if (!hadTrailingComma) out = insertBeforeTrailingWhitespace(out, ',')
    let more = true
    while (more) {
      more = parseValue()
      if (more) {
        skipWhitespaceAndComments()
        if (pos < len && (text[pos] === '{' || text[pos] === '[')) {
          out = insertBeforeTrailingWhitespace(out, ',')
        } else if (text[pos] === ',') {
          out += ','
          pos++
          skipWhitespaceAndComments()
        } else {
          break
        }
      }
    }
    out = stripTrailingComma(out)
    out = '[\n' + out + '\n]'
    mark('合并多段 JSON 为数组')
  } else if (hadTrailingComma) {
    out = stripTrailingComma(out)
    mark('移除多余逗号')
  }

  // 忽略尾部多余的闭合括号 / 分号
  while (pos < len && (text[pos] === '}' || text[pos] === ']' || text[pos] === ';')) {
    const ch = text[pos]
    const at = pos
    pos++
    mark('清理多余结尾符号')
    recordEdit('delete', '删除多余结尾符号', at, ch)
    skipWhitespaceAndComments()
  }

  // 若前面已经完整解析出一个对象/数组，但末尾还拖着无法解析的日志尾巴（如 ` (耗时 12ms)`）
  if (pos < len && (out.trimStart().startsWith('{') || out.trimStart().startsWith('['))) {
    const tail = text.slice(pos).trim()
    if (tail) {
      mark('清理尾部杂文')
      recordEdit('delete', '删除尾部杂文', pos, tail)
    }
  }

  for (const label of flags) actions.push(label)
  return out

  // ---- 解析核心 ----

  function parseValue () {
    skipWhitespaceAndComments()
    const ok =
      parseObject() ||
      parseArray() ||
      parseString() ||
      parseNumber() ||
      parseKeyword() ||
      parseRegex() ||
      parseUnquotedValue()
    skipWhitespaceAndComments()
    return ok
  }

  function parseObject () {
    if (text[pos] !== '{') return false
    out += '{'
    pos++
    skipWhitespaceAndComments()

    while (text[pos] === ',') {
      pos++
      mark('移除多余逗号')
      skipWhitespaceAndComments()
    }

    let first = true
    while (pos < len && text[pos] !== '}') {
      skipWhitespaceAndComments()
      skipEllipsis()
      if (pos >= len || text[pos] === '}') break

      if (!first) {
        if (text[pos] === ',') {
          out += ','
          pos++
          skipWhitespaceAndComments()
        } else if (text[pos] === ';' || text[pos] === '\uff0c' || text[pos] === '\uff1b') {
          out += ','
          pos++
          mark('修正分隔符')
          skipWhitespaceAndComments()
        } else {
          out = insertBeforeTrailingWhitespace(out, ',')
          mark('补全缺失逗号')
        }
      } else {
        first = false
      }

      skipEllipsis()
      if (pos >= len || text[pos] === '}') {
        out = stripTrailingComma(out)
        mark('移除多余逗号')
        break
      }

      if (text[pos] === ',') {
        pos++
        mark('移除多余逗号')
        first = true
        continue
      }

      // 孤立噪点探测：对象里单独一行未加引号的裸词（后面没有 : / =，直接换行跟下一个 key 或 }）
      if (allowDeleteNoise && trySkipStrayObjectNoise()) {
        out = stripTrailingComma(out)
        first = out.trimEnd().endsWith('{')
        continue
      }

      const keyStartPos = pos
      const keyCheckpointOut = out.length
      const hasKey = parseString() || parseUnquotedKey()
      if (!hasKey) {
        if (pos >= len || text[pos] === '}' || text[pos] === ']') {
          out = stripTrailingComma(out)
          break
        }
        const badChar = text[pos]
        const at = pos
        pos++
        out = out.slice(0, keyCheckpointOut)
        out = stripTrailingComma(out)
        first = out.trimEnd().endsWith('{')
        mark('清理异常字符')
        recordEdit('delete', '删除异常字符', at, badChar)
        continue
      }

      skipWhitespaceAndComments()

      let hasColon = false
      if (text[pos] === ':') {
        out += ':'
        pos++
        hasColon = true
      } else if (text[pos] === '\uff1a' || text[pos] === '=') {
        out += ':'
        pos++
        hasColon = true
        mark('修正键值分隔符')
      } else if (pos >= len || text[pos] === '}' || text[pos] === ',') {
        out += ': null'
        mark('补全缺失值')
        recordEdit('insert', '补全缺失值', pos, text.slice(keyStartPos, pos).trim(), ': null')
        continue
      } else if (isStartOfValue(text[pos])) {
        out = insertBeforeTrailingWhitespace(out, ':')
        mark('补全缺失冒号')
        hasColon = true
      }

      const hasValue = parseValue()
      if (!hasValue) {
        if (hasColon || pos >= len) {
          out += 'null'
          mark('补全缺失值')
          recordEdit('insert', '补全缺失值', pos, undefined, 'null')
        } else {
          const dropped = text.slice(keyStartPos, pos).trim()
          out = out.slice(0, keyCheckpointOut)
          out = stripTrailingComma(out)
          if (dropped) recordEdit('delete', '删除残缺字段', keyStartPos, dropped)
        }
      }
    }

    if (text[pos] === '}') {
      out += '}'
      pos++
    } else {
      out = insertBeforeTrailingWhitespace(out, '}')
      mark('补全闭合括号')
      recordEdit('insert', '补全闭合 }', pos, undefined, '}')
    }
    return true
  }

  function parseArray () {
    if (text[pos] !== '[') return false
    out += '['
    pos++
    skipWhitespaceAndComments()

    while (text[pos] === ',') {
      pos++
      mark('移除多余逗号')
      skipWhitespaceAndComments()
    }

    let first = true
    while (pos < len && text[pos] !== ']') {
      skipWhitespaceAndComments()
      skipEllipsis()
      if (pos >= len || text[pos] === ']') break

      if (!first) {
        if (text[pos] === ',') {
          out += ','
          pos++
          skipWhitespaceAndComments()
        } else if (text[pos] === ';' || text[pos] === '\uff0c' || text[pos] === '\uff1b') {
          out += ','
          pos++
          mark('修正分隔符')
          skipWhitespaceAndComments()
        } else {
          out = insertBeforeTrailingWhitespace(out, ',')
          mark('补全缺失逗号')
        }
      } else {
        first = false
      }

      skipEllipsis()
      if (pos >= len || text[pos] === ']') {
        out = stripTrailingComma(out)
        mark('移除多余逗号')
        break
      }

      if (text[pos] === ',') {
        pos++
        mark('移除多余逗号')
        first = true
        continue
      }

      // 对象数组里混入的孤立误触词（如 ddfdf 后紧跟换行和 {）
      if (allowDeleteNoise && trySkipStrayArrayNoise()) {
        out = stripTrailingComma(out)
        first = out.trimEnd().endsWith('[')
        continue
      }

      const ok = parseValue()
      if (!ok) {
        out = stripTrailingComma(out)
        if (pos < len && text[pos] !== ']') {
          const badChar = text[pos]
          const at = pos
          pos++
          mark('清理异常字符')
          recordEdit('delete', '删除异常字符', at, badChar)
          first = out.trimEnd().endsWith('[')
          continue
        }
        break
      }
    }

    if (text[pos] === ']') {
      out += ']'
      pos++
    } else {
      out = insertBeforeTrailingWhitespace(out, ']')
      mark('补全闭合括号')
      recordEdit('insert', '补全闭合 ]', pos, undefined, ']')
    }
    return true
  }

  function trySkipStrayObjectNoise () {
    const ch = text[pos]
    if (!ch || isQuote(ch) || ch === '{' || ch === '[' || ch === '}' || ch === ']') return false

    let i = pos
    while (i < len && !/[\r\n:,=}\[\]{}"'`]/.test(text[i])) i++
    const token = text.slice(pos, i).trim()
    if (!token) return false

    let j = i
    while (j < len && (text[j] === ' ' || text[j] === '\t')) j++
    if (text[j] !== '\n' && text[j] !== '\r') return false
    while (j < len && /\s/.test(text[j])) j++
    if (j >= len || isQuote(text[j]) || text[j] === '}') {
      const at = pos
      pos = i
      mark('删除异常文本')
      recordEdit('delete', '删除孤立异常文本', at, token)
      return true
    }
    return false
  }

  function trySkipStrayArrayNoise () {
    const ch = text[pos]
    if (!ch || isQuote(ch) || ch === '{' || ch === '[' || ch === '}' || ch === ']') return false
    if (/^[-+\d.]/.test(ch)) return false

    let i = pos
    while (i < len && !/[\r\n,}\[\]{}"'`]/.test(text[i])) i++
    const token = text.slice(pos, i).trim()
    if (!token || /^(?:true|false|null|True|False|None|undefined|NaN|Infinity)$/i.test(token)) {
      return false
    }

    let j = i
    while (j < len && (text[j] === ' ' || text[j] === '\t')) j++
    if (text[j] !== '\n' && text[j] !== '\r') return false
    while (j < len && /\s/.test(text[j])) j++
    if (text[j] === '{' || text[j] === '[') {
      const at = pos
      pos = i
      mark('删除异常文本')
      recordEdit('delete', '删除孤立异常文本', at, token)
      return true
    }
    return false
  }

  function parseString (stopAtDelimiter = false) {
    let skipEscapeChars = false
    if (text[pos] === '\\' && isQuote(text[pos + 1])) {
      pos++
      skipEscapeChars = true
      mark('修正字符串转义')
    }

    const open = text[pos]
    if (!isQuote(open)) return false

    const isMatchingEnd = DOUBLE_QUOTES.has(open)
      ? (c) => (open === '"' ? c === '"' : DOUBLE_QUOTES.has(c))
      : (c) => (open === "'" ? c === "'" : SINGLE_QUOTES.has(c))

    if (open !== '"') mark('修正引号')

    const startPos = pos
    const startOut = out.length
    let str = '"'
    pos++

    while (true) {
      if (pos >= len) {
        const lastNonWs = prevNonWhitespace(pos - 1)
        if (!stopAtDelimiter && isDelimiter(text[lastNonWs])) {
          pos = startPos
          out = out.slice(0, startOut)
          return parseString(true)
        }
        str = insertBeforeTrailingWhitespace(str, '"')
        out += str
        mark('补全缺失引号')
        recordEdit('insert', '补全闭合引号', startPos, undefined, '"')
        return true
      }

      const ch = text[pos]

      if (isMatchingEnd(ch)) {
        const endPos = pos
        const beforeCloseLen = str.length
        str += '"'
        pos++
        out += str
        skipWhitespaceAndComments()

        const next = text[pos]
        if (
          stopAtDelimiter ||
          pos >= len ||
          isDelimiter(next) ||
          isQuote(next) ||
          isDigit(next)
        ) {
          parseConcatenatedStrings()
          return true
        }

        if (isDelimiter(text[prevNonWhitespace(endPos - 1)])) {
          pos = startPos
          out = out.slice(0, startOut)
          return parseString(true)
        }

        out = out.slice(0, startOut)
        pos = endPos + 1
        str = str.slice(0, beforeCloseLen) + '\\' + str.slice(beforeCloseLen)
        mark('转义内部引号')
        continue
      }

      if (stopAtDelimiter && isUnquotedDelimiter(ch)) {
        str = insertBeforeTrailingWhitespace(str, '"')
        out += str
        mark('补全缺失引号')
        recordEdit('insert', '补全闭合引号', startPos, undefined, '"')
        parseConcatenatedStrings()
        return true
      }

      if (ch === '\\') {
        const next = text[pos + 1]
        if (next === undefined) {
          pos++
          mark('修正字符串转义')
          continue
        }
        if (next in ESCAPE_CHAR) {
          str += '\\' + next
          pos += 2
        } else if (next === 'u') {
          const hex = text.slice(pos + 2, pos + 6)
          if (/^[0-9a-fA-F]{4}$/.test(hex)) {
            str += '\\u' + hex
            pos += 6
          } else {
            str += '\\\\u'
            pos += 2
            mark('修正非法转义')
          }
        } else if (next === 'x' && /^[0-9a-fA-F]{2}$/.test(text.slice(pos + 2, pos + 4))) {
          const hex = text.slice(pos + 2, pos + 4)
          str += '\\u00' + hex
          pos += 4
          mark('修正十六进制转义')
        } else if (next === '\n' || next === '\r') {
          pos += next === '\r' && text[pos + 2] === '\n' ? 3 : 2
          mark('合并续行字符串')
        } else {
          str += next === "'" ? "'" : '\\\\' + next
          pos += 2
          mark('修正非法转义')
        }
      } else {
        const code = ch.charCodeAt(0)
        if (ch === '"') {
          str += '\\"'
        } else if (ch in CONTROL_ESCAPE) {
          str += CONTROL_ESCAPE[ch]
          mark('转义控制字符')
        } else if (code < 0x20) {
          str += '\\u' + code.toString(16).padStart(4, '0')
          mark('转义控制字符')
        } else {
          str += ch
        }
        pos++
      }

      if (skipEscapeChars && text[pos] === '\\') pos++
    }
  }

  function parseConcatenatedStrings () {
    skipWhitespaceAndComments()
    while (text[pos] === '+') {
      pos++
      skipWhitespaceAndComments()
      const idx = out.lastIndexOf('"')
      if (idx === -1) break
      out = out.slice(0, idx)
      const tailStart = out.length
      if (parseString()) {
        out = out.slice(0, tailStart) + out.slice(tailStart + 1)
        mark('合并拼接字符串')
      } else {
        out += '"'
        break
      }
      skipWhitespaceAndComments()
    }
  }

  function parseNumber () {
    const start = pos

    if (text[pos] === '0' && (text[pos + 1] === 'x' || text[pos + 1] === 'X')) {
      let i = pos + 2
      while (i < len && /[0-9a-fA-F_]/.test(text[i])) i++
      if (i > pos + 2 && isNumberBoundary(i)) {
        const rawHex = text.slice(pos, i)
        const num = parseInt(text.slice(pos + 2, i).replace(/_/g, ''), 16)
        out += String(num)
        pos = i
        mark('转换十六进制数字')
        recordEdit('replace', '转换十六进制数字', start, rawHex, String(num))
        return true
      }
    }

    let hasLeadingPlus = false
    if (text[pos] === '+') {
      hasLeadingPlus = true
      pos++
    } else if (text[pos] === '-') {
      pos++
      if (isNumberBoundary(pos)) {
        out += text.slice(start, pos) + '0'
        mark('补全残缺数字')
        return true
      }
    }

    let leadingDot = false
    if (text[pos] === '.' && isDigit(text[pos + 1])) {
      leadingDot = true
    } else if (!isDigit(text[pos])) {
      pos = start
      return false
    }

    while (pos < len && (isDigit(text[pos]) || text[pos] === '_')) pos++

    if (text[pos] === '.') {
      pos++
      if (isNumberBoundary(pos)) {
        const rawNum = text.slice(start, pos).replace(/_/g, '').replace(/^\+/, '')
        out += (leadingDot ? '0' : '') + rawNum + '0'
        mark('补全残缺数字')
        return true
      }
      if (!isDigit(text[pos])) {
        pos = start
        return false
      }
      while (pos < len && (isDigit(text[pos]) || text[pos] === '_')) pos++
    }

    if (text[pos] === 'e' || text[pos] === 'E') {
      pos++
      if (text[pos] === '+' || text[pos] === '-') pos++
      if (isNumberBoundary(pos)) {
        const rawNum = text.slice(start, pos).replace(/_/g, '').replace(/^\+/, '')
        out += rawNum + '0'
        mark('补全残缺数字')
        return true
      }
      if (!isDigit(text[pos])) {
        pos = start
        return false
      }
      while (pos < len && (isDigit(text[pos]) || text[pos] === '_')) pos++
    }

    if (!isNumberBoundary(pos)) {
      pos = start
      return false
    }

    let numStr = text.slice(start, pos)
    if (numStr.includes('_')) {
      numStr = numStr.replace(/_/g, '')
      mark('修正数字格式')
    }
    if (hasLeadingPlus) {
      numStr = numStr.slice(1)
      mark('修正数字格式')
    }
    if (leadingDot) {
      numStr = numStr.startsWith('-') ? '-0' + numStr.slice(1) : '0' + numStr
      mark('修正数字格式')
    }

    if (/^-?0\d/.test(numStr)) {
      out += JSON.stringify(numStr)
      mark('转换前导零数字')
    } else {
      out += numStr
    }
    return true
  }

  function parseKeyword () {
    const keywords = [
      ['true', 'true', null, false],
      ['false', 'false', null, false],
      ['null', 'null', null, false],
      ['True', 'true', '修正布尔/空值', false],
      ['False', 'false', '修正布尔/空值', false],
      ['None', 'null', '修正布尔/空值', false],
      ['undefined', 'null', '修正布尔/空值', true],
      ['NaN', 'null', '修正非标准数值', true],
      ['Infinity', 'null', '修正非标准数值', true],
      ['-Infinity', 'null', '修正非标准数值', true],
      ['+Infinity', 'null', '修正非标准数值', true]
    ]
    for (const [word, replacement, label, track] of keywords) {
      if (text.startsWith(word, pos) && isWordBoundary(pos + word.length)) {
        const at = pos
        out += replacement
        pos += word.length
        if (label) mark(label)
        if (track) recordEdit('replace', label, at, word, replacement)
        return true
      }
    }
    return false
  }

  function parseRegex () {
    if (text[pos] !== '/') return false
    const start = pos
    pos++
    while (pos < len && (text[pos] !== '/' || text[pos - 1] === '\\')) pos++
    if (pos < len) pos++
    while (pos < len && /[gimsuy]/.test(text[pos])) pos++
    out += JSON.stringify(text.slice(start, pos))
    mark('转换正则表达式为字符串')
    return true
  }

  function parseUnquotedKey () {
    const start = pos
    while (pos < len && !/[:,=\uff1a\[\]{}\r\n"'`]/.test(text[pos])) pos++
    let end = pos
    while (end > start && isWhitespace(text[end - 1])) end--
    if (end <= start) {
      pos = start
      return false
    }
    out += JSON.stringify(text.slice(start, end))
    mark('补全键名引号')
    return true
  }

  function parseUnquotedValue () {
    const start = pos

    const ctorMatch = text.slice(pos).match(/^(?:new\s+)?[A-Za-z_$][\w$.]*\s*\(/)
    if (ctorMatch) {
      const at = pos
      pos += ctorMatch[0].length
      const ok = parseValue()
      skipWhitespaceAndComments()
      if (text[pos] === ')') pos++
      if (text[pos] === ';') pos++
      mark('解包构造表达式')
      recordEdit('unwrap', '解包构造表达式', at, ctorMatch[0] + '...)')
      return ok
    }

    while (pos < len && !isUnquotedDelimiter(text[pos]) && !isQuote(text[pos])) {
      if (text[pos] === '/' && (text[pos + 1] === '/' || text[pos + 1] === '*')) {
        if (pos > start && text[pos - 1] === ':') {
          pos += 2
          continue
        }
        break
      }
      pos++
    }
    let end = pos
    while (end > start && isWhitespace(text[end - 1])) end--
    if (end <= start) {
      pos = start
      return false
    }
    const raw = text.slice(start, end)
    out += JSON.stringify(raw)
    mark('补全值引号')
    return true
  }

  function skipWhitespaceAndComments () {
    while (pos < len) {
      let moved = false
      while (pos < len) {
        const ch = text[pos]
        if (isWhitespace(ch)) {
          out += ch
          pos++
          moved = true
        } else if (SPECIAL_WHITESPACE.test(ch)) {
          out += ' '
          pos++
          moved = true
          mark('规范化空白字符')
        } else {
          break
        }
      }
      if (text[pos] === '/' && text[pos + 1] === '*') {
        const at = pos
        pos += 2
        while (pos < len && !(text[pos] === '*' && text[pos + 1] === '/')) pos++
        pos = Math.min(len, pos + 2)
        mark('移除注释')
        recordEdit('delete', '移除块注释', at, text.slice(at, pos))
        moved = true
        continue
      }
      if (text[pos] === '/' && text[pos + 1] === '/') {
        const at = pos
        pos += 2
        while (pos < len && text[pos] !== '\n') pos++
        mark('移除注释')
        recordEdit('delete', '移除行注释', at, text.slice(at, pos))
        moved = true
        continue
      }
      if (text[pos] === '#') {
        const at = pos
        pos++
        while (pos < len && text[pos] !== '\n') pos++
        mark('移除注释')
        recordEdit('delete', '移除 # 注释', at, text.slice(at, pos))
        moved = true
        continue
      }
      if (!moved) break
    }
  }

  function skipEllipsis () {
    skipWhitespaceAndComments()
    if (text.startsWith('...', pos)) {
      const at = pos
      pos += 3
      skipWhitespaceAndComments()
      if (text[pos] === ',') pos++
      mark('移除省略号')
      recordEdit('delete', '移除省略号', at, '...')
    }
  }

  function consumeChar (ch) {
    if (text[pos] === ch) {
      out += ch
      pos++
      return true
    }
    return false
  }

  function isNumberBoundary (idx) {
    return idx >= len || isDelimiter(text[idx]) || isWhitespace(text[idx]) || SPECIAL_WHITESPACE.test(text[idx])
  }

  function isWordBoundary (idx) {
    return idx >= len || !/[A-Za-z0-9_$]/.test(text[idx])
  }

  function prevNonWhitespace (idx) {
    while (idx > 0 && isWhitespace(text[idx])) idx--
    return idx
  }
}

function shouldExtractBeforeSyntaxRepair (text) {
  const t = text.trimStart()
  if (!t) return false
  if (t.startsWith('{') || t.startsWith('//') || t.startsWith('/*') || t.startsWith('#')) return false
  if (t.startsWith('[')) {
    if (/^\[[^\[\]{}\n]{1,40}\]\s+\S/.test(t) && /[{[]/.test(t.slice(t.indexOf(']') + 1))) {
      return true
    }
    return false
  }
  return /[{\[]/.test(t)
}

function extractAndRepair (text, actions, edits, mode) {
  const candidates = []
  const t = text.trimStart()
  const leadOffset = text.length - t.length

  let searchFrom = 0
  const logPrefix = t.match(/^\[[^\[\]{}\n]{1,40}\]\s+/)
  if (logPrefix) searchFrom = leadOffset + logPrefix[0].length

  const firstObj = text.indexOf('{', searchFrom)
  const firstArr = text.indexOf('[', searchFrom)
  if (firstObj !== -1) candidates.push([firstObj, text.lastIndexOf('}')])
  if (firstArr !== -1) candidates.push([firstArr, text.lastIndexOf(']')])
  candidates.sort((a, b) => a[0] - b[0])

  for (const [start, end] of candidates) {
    const openChar = text[start]
    const lastOpen = text.lastIndexOf(openChar)
    const sliceEnd = end > start && lastOpen <= end ? end + 1 : text.length
    const slice = text.slice(start, sliceEnd)
    if (slice.trim() === text.trim()) continue
    try {
      const subActions = []
      const subEdits = []
      const unwrapped = unwrapLayers(slice, subActions, subEdits)
      const recordPrefixSuffix = () => {
        const lead = text.slice(0, start).trim()
        const trail = text.slice(sliceEnd).trim()
        if (lead) edits.push({ kind: 'extract', label: '裁掉前置文本', line: 1, before: snippet(lead) })
        if (trail) edits.push({ kind: 'extract', label: '裁掉后置文本', line: lineNumberAt(text, sliceEnd), before: snippet(trail) })
      }
      if (tryParse(unwrapped).ok) {
        actions.push('提取正文 JSON', ...subActions)
        recordPrefixSuffix()
        edits.push(...subEdits)
        return unwrapped
      }
      const repaired = repairSyntax(unwrapped, subActions, subEdits, { allowDeleteNoise: mode === 'aggressive' })
      if (tryParse(repaired).ok) {
        actions.push('提取正文 JSON', ...subActions)
        recordPrefixSuffix()
        edits.push(...subEdits)
        return repaired
      }
    } catch {}
  }
  return null
}

function isWhitespace (ch) {
  return ch === ' ' || ch === '\n' || ch === '\t' || ch === '\r'
}

function isQuote (ch) {
  return DOUBLE_QUOTES.has(ch) || SINGLE_QUOTES.has(ch)
}

function isDigit (ch) {
  return ch >= '0' && ch <= '9'
}

function isDelimiter (ch) {
  return ch !== undefined && /^[,:\[\]/{}()\n+;=\uff1a\uff0c\uff1b]$/.test(ch)
}

function isUnquotedDelimiter (ch) {
  return ch !== undefined && /^[,;\[\]{}\n+\uff0c\uff1b]$/.test(ch)
}

function isStartOfValue (ch) {
  return ch !== undefined && (/^[\[{\w-+.]$/.test(ch) || isQuote(ch))
}

function stripTrailingComma (str) {
  const idx = str.lastIndexOf(',')
  if (idx === -1) return str
  if (str.slice(idx + 1).trim() !== '') return str
  return str.slice(0, idx) + str.slice(idx + 1)
}

function insertBeforeTrailingWhitespace (str, insertion) {
  let i = str.length
  while (i > 0 && isWhitespace(str[i - 1])) i--
  return str.slice(0, i) + insertion + str.slice(i)
}
