/**
 * 强力 JSON 修复器（零外部依赖，纯字符串/状态机 + 启发式修复）
 *
 * 在 jsoneditor 内置 jsonrepair 基础上补齐常见工程痛点：
 * - 单层/多层 JSON 字符串转义（含内部受损时依然能反转义）、无外层引号的转义 JSON、双双引号 CSV 转义
 * - URL 编码 / Base64 编码的 JSON、Markdown 代码块、日志前缀/后缀、JSONP 包装、赋值语句
 * - 嵌套 JSON 字符串字段按需/智能展开（仅在文本本身已合法且无可修问题时作为二次增强，或对顶层字符串自动剥壳）
 * - JS/Python/Go 风格对象字面量：注释、尾逗号、缺逗号、缺冒号、单引号/反引号/弯引号、未加引号的 key/值、
 *   True/False/None/undefined/NaN/Infinity、十六进制/前导零/缺零小数、字符串拼接、省略号、多余垃圾 token
 * - 截断的 JSON（未闭合的字符串 / 数组 / 对象）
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
 * @returns {{ text: string, changed: boolean, actions: string[] }}
 */
export function repairJSON (input, { indent = 2 } = {}) {
  const raw = typeof input === 'string' ? input : String(input ?? '')
  if (!raw.trim()) return { text: raw, changed: false, actions: [] }

  const actions = []
  let text = raw

  // 0. 去掉 BOM / 零宽字符
  const cleanedBom = text.replace(/^\uFEFF/, '').replace(/[\u200B-\u200D\uFEFF]/g, '')
  if (cleanedBom !== text) {
    text = cleanedBom
    actions.push('清理不可见字符')
  }

  // 1. 剥离外层非 JSON 包装（Markdown 代码块 / 变量赋值 / 编码 / 转义字符串 / 日志前后缀）
  const unwrapped = unwrapLayers(text, actions)
  text = unwrapped

  // 2. 尝试直接解析
  let parsed = tryParse(text)

  // 3. 若直接解析失败，进行容错语法修复
  if (!parsed.ok) {
    // 若文本明显是“前后日志/中文说明 + 正文 JSON 对象/数组”，优先提取正文，避免日志前缀被当成裸值合并进数组
    const prefExtracted = shouldExtractBeforeSyntaxRepair(text) ? extractAndRepair(text, actions) : null
    if (prefExtracted) {
      parsed = tryParse(prefExtracted)
      text = prefExtracted
    } else {
      const repaired = repairSyntax(text, actions)
      parsed = tryParse(repaired)
      if (parsed.ok) {
        text = repaired
      } else {
        const extracted = extractAndRepair(text, actions)
        if (extracted) {
          parsed = tryParse(extracted)
          text = extracted
        } else {
          throw parsed.error
        }
      }
    }
  }

  // 4. 若解析结果本身还是字符串且看起来像 JSON，说明经过修补后才合法的转义串（例如转义串末尾缺引号），继续剥壳修复
  let guard = 0
  while (parsed.ok && typeof parsed.value === 'string' && guard++ < 5) {
    const inner = parsed.value
    if (!looksLikeJsonContainer(inner)) break
    const innerActions = []
    const next = unwrapLayers(inner, innerActions)
    let nextParsed = tryParse(next)
    if (!nextParsed.ok) {
      const nextRepaired = repairSyntax(next, innerActions)
      nextParsed = tryParse(nextRepaired)
      if (!nextParsed.ok) break
    }
    parsed = nextParsed
    actions.push('反转义', ...innerActions)
  }

  // 5. 若原始内容本来就是合法 JSON 且尚未发生任何变化：尝试递归展开内部被 JSON 字符串化的字段（如 {"data": "{\"a\":1}"}）
  if (actions.length === 0 && parsed.ok && isContainer(parsed.value)) {
    const expandedCount = expandEmbeddedJsonStrings(parsed.value)
    if (expandedCount > 0) {
      actions.push(`展开 ${expandedCount} 处嵌套转义 JSON`)
    }
  }

  const formatted = JSON.stringify(parsed.value, null, indent)
  const uniqueActions = [...new Set(actions)]
  const changed = formatted !== raw
  if (changed && uniqueActions.length === 0) uniqueActions.push('格式化')

  const remainingEmbedded = isContainer(parsed.value) ? countEmbeddedJsonStrings(parsed.value) : 0
  return { text: formatted, changed, actions: uniqueActions, remainingEmbedded }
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
  // 也可能是多层转义，如 \"{\\\"a\\\":1}\" 或 {\\\"a\\\":1}
  if (/^["']?\s*\\?["']?\s*[{\[]/.test(t)) return true
  if (t.includes('\\"') && (t.includes('{') || t.includes('['))) return true
  return false
}

/**
 * 迭代剥离多层外包装：
 * - Markdown ```json ... ``` 代码块
 * - JS 变量赋值 / return / export default / JSONP
 * - URL 编码（%7B...%7D）
 * - Base64 编码的 JSON
 * - 外层双引号 / 单引号 / 反引号包裹的转义字符串（含内部有坏语法、甚至缺尾引号的情况）
 * - 无外层引号但带转义的 JSON（{\"a\": 1}）
 * - CSV 风格双双引号转义（""a"": 1）
 */
function unwrapLayers (input, actions) {
  let text = input
  for (let round = 0; round < 8; round++) {
    const before = text
    const trimmed = text.trim()

    // 1) Markdown 代码块
    const fence = trimmed.match(/^```(?:json5?|jsonc|javascript|js|txt)?\s*\r?\n([\s\S]*?)\r?\n?```$/i)
    if (fence) {
      text = fence[1]
      actions.push('去除 Markdown 代码块')
      continue
    }

    // 2) 前导赋值 / export / return 语句（如 const data = {...};）
    const assign = trimmed.match(/^(?:(?:export\s+default|return|var|let|const)\s+)?(?:[A-Za-z_$][\w$.]*\s*=\s*)([\s\S]+?);?$/)
    if (assign && /^[\s"'`{\[]/.test(assign[1])) {
      text = assign[1]
      actions.push('去除赋值语句')
      continue
    }

    // 3) JSONP: callback({...});
    const jsonp = trimmed.match(/^[A-Za-z_$][\w$.]*\s*\(\s*([\s\S]*?)\s*\)\s*;?$/)
    if (jsonp && /^[\s"'`{\[]/.test(jsonp[1])) {
      text = jsonp[1]
      actions.push('去除 JSONP 包装')
      continue
    }

    // 4) URL 编码的 JSON（%7B...%7D 或 %5B...%5D 或 %22...%22）
    if (/^%(?:7[bB]|5[bB]|22)/.test(trimmed)) {
      try {
        const decoded = decodeURIComponent(trimmed.replace(/\+/g, '%20'))
        if (decoded !== trimmed && looksLikeJsonContainer(decoded)) {
          text = decoded
          actions.push('URL 解码')
          continue
        }
      } catch {}
    }

    // 5) Base64 编码的 JSON（eyJ... 对应 {"，W3s... / Wz... 对应 [{ / [）
    if (/^[A-Za-z0-9+/_-]{12,}={0,2}$/.test(trimmed) && /^(?:eyJ|W[3z]|In[st])/.test(trimmed)) {
      const decoded = tryDecodeBase64(trimmed)
      if (decoded && looksLikeJsonContainer(decoded)) {
        text = decoded
        actions.push('Base64 解码')
        continue
      }
    }

    // 6) 带引号包裹的转义 JSON 字符串："{ \"a\": 1 }" / '{\n "a": 1 }' / 缺尾引号的 "{\"a\":1}"
    const unquoted = tryUnescapeQuotedString(trimmed)
    if (unquoted !== null) {
      text = unquoted
      actions.push('反转义字符串')
      continue
    }

    // 7) 无外层引号但内部是转义 JSON：{\"a\": 1} 或 {\n  \"a\": 1\n}
    const bareUnescaped = tryUnescapeBareJson(trimmed)
    if (bareUnescaped !== null) {
      text = bareUnescaped
      actions.push('去除多余转义')
      continue
    }

    // 8) CSV 双双引号转义："{""a"": 1}" 或 {""a"": 1}
    const csvUnescaped = tryUnescapeCsvQuotes(trimmed)
    if (csvUnescaped !== null) {
      text = csvUnescaped
      actions.push('反转义双引号')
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

/**
 * 如果文本被一对（或残缺的）引号包裹，且解开后像 JSON 结构，则返回反转义后的内容
 */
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

  // 先尝试标准的 JSON.parse（最准确、支持合法双引号转义串，即使内部是受损 JSON！）
  if (open === '"' && close === '"') {
    const parsed = tryParse(trimmed)
    if (parsed.ok && typeof parsed.value === 'string' && looksLikeJsonContainer(parsed.value)) {
      return parsed.value
    }
  }

  // 标准 JSON.parse 失败（比如串内有真实换行、非法转义、单引号包裹、或末尾缺引号）
  // 判断是否真的是一整段字符串，而不是多个并列值（如 "a": 1, "b": 2）
  if (!isWholeQuotedBlob(trimmed, open, hasMatchingClose)) return null

  const body = hasMatchingClose ? trimmed.slice(1, -1) : trimmed.slice(1)
  const unescaped = unescapeStringBody(body, isSingle ? "'" : '"')
  if (looksLikeJsonContainer(unescaped)) return unescaped
  return null
}

/**
 * 确认开头的引号确实包裹到末尾（而不是 `"key": value` 这种只包了开头一个词的情况）
 */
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
    if (ch === closeQuote) {
      // 在文本中间就提前闭合了引号，说明不是一整段转义字符串
      // 例外：CSV 风格的 "" 转义，留给 tryUnescapeCsvQuotes 处理
      return false
    }
  }
  return true
}

/**
 * 宽容地反转义字符串内容（支持标准 \n \t \" \\ \uXXXX 以及单引号 \'，保留无法识别的转义原字符）
 */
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

/**
 * 处理没有外层引号但本身已被转义的 JSON，例如日志中直接拷出的：
 * {\"status\": 0, \"msg\": \"ok\"} 或 {\n  \"a\": 1\n}
 */
function tryUnescapeBareJson (trimmed) {
  // 合法 JSON 不需要处理（注意避免误伤正常 JSON 里字符串值内部的 \"）
  if (tryParse(trimmed).ok) return null
  if (!/^[\[{]/.test(trimmed)) return null

  // 关键特征：开头的 { 或 [ 后面（允许空白或字面量 \n \r \t）紧跟着 \"
  if (!/^[\[{](?:\s|\\[nrt])*\\"/.test(trimmed)) return null

  return unescapeStringBody(trimmed, '"')
}

/**
 * 处理 CSV / Excel 导出的双双引号转义："{""a"": ""b""}" 或 {""a"": ""b""}
 */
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

/**
 * 递归展开 JSON 对象/数组中嵌套的 JSON 字符串值（如 {"payload": "{\"x\":1}"}）
 * 仅展开能直接解析为对象或数组的字符串，避免误伤普通文本或数字字符串。
 */
function expandEmbeddedJsonStrings (node) {
  let count = 0
  if (Array.isArray(node)) {
    for (let i = 0; i < node.length; i++) {
      const val = node[i]
      if (typeof val === 'string') {
        const expanded = tryExpandStringField(val)
        if (expanded !== null) {
          node[i] = expanded
          count += 1 + expandEmbeddedJsonStrings(expanded)
        }
      } else if (isContainer(val)) {
        count += expandEmbeddedJsonStrings(val)
      }
    }
  } else if (isContainer(node)) {
    for (const key of Object.keys(node)) {
      const val = node[key]
      if (typeof val === 'string') {
        const expanded = tryExpandStringField(val)
        if (expanded !== null) {
          node[key] = expanded
          count += 1 + expandEmbeddedJsonStrings(expanded)
        }
      } else if (isContainer(val)) {
        count += expandEmbeddedJsonStrings(val)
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
  // 也兼容嵌套字符串里的轻度受损 JSON（如尾逗号、单引号、缺少引号等），但要求像真正 JSON（含冒号或逗号）避免误伤模板语法 "{name}"
  if (/[:,"']/.test(t)) {
    try {
      const subActions = []
      const repaired = repairSyntax(t, subActions)
      const reparsed = tryParse(repaired)
      if (reparsed.ok && isContainer(reparsed.value)) return reparsed.value
    } catch {}
  }
  return null
}

/**
 * 容错 JSON 语法修复器（递归下降解析 + 自动补全/纠错）
 *
 * 重点解决：
 * - 单引号 / 反引号 / 中文弯引号
 * - 未加引号的 key 与值（支持中文、连字符等）
 * - 注释（//、/* *\/、# Python 风格注释）
 * - 多余逗号 / 缺少逗号 / 缺少冒号 / 分号代替逗号 / 等号代替冒号
 * - Python / JS 字面量：True / False / None / undefined / NaN / Infinity / -Infinity
 * - 数字修复：前导 +、前导零、.5、1.、0xFF 十六进制、数字下划线 1_000
 * - 截断的 JSON（自动补齐缺失的引号、值、] 和 }）
 * - 数组中混入的孤立裸词（如用户样例里的 `ddfdf`）：
 *   若数组内紧邻对象元素之间出现孤立垃圾标识符，既可安全补成合法字符串，也绝不卡死解析；
 *   对于对象里孤立的垃圾行（后面直接跟下一个合法 key 或 }，没有冒号和值），直接剔除而不是把后面的 key 吃掉！
 * - 多段拼接 JSON / NDJSON（每行一个 JSON）自动包成数组
 */
function repairSyntax (text, actions) {
  let pos = 0
  let out = ''
  const len = text.length
  const flags = new Set()

  const mark = (label) => flags.add(label)

  if (!parseValue()) {
    throw new SyntaxError('无法识别有效的 JSON 内容')
  }

  // 支持 NDJSON / 逗号分隔的多个顶层值，自动合并为数组
  // 仅当下一个顶层值同样是容器（{ / [），或原本明确用逗号分隔时才合并，避免把末尾日志杂文拼成数组元素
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
    pos++
    mark('清理多余结尾符号')
    skipWhitespaceAndComments()
  }

  // 若前面已经完整解析出一个对象/数组，但末尾还拖着无法解析的日志尾巴（如 ` (耗时 12ms)`），直接忽略尾巴
  if (pos < len && (out.trimStart().startsWith('{') || out.trimStart().startsWith('['))) {
    mark('清理尾部杂文')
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

    // 跳过开头的冗余逗号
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

      // 跳过冗余逗号/分号（含中文全角逗号 ， 和分号 ；）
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

      // 再次检查尾逗号（如 {"a": 1,}）
      skipEllipsis()
      if (pos >= len || text[pos] === '}') {
        out = stripTrailingComma(out)
        mark('移除多余逗号')
        break
      }

      // 跳过多余逗号（如 {"a": 1,, "b": 2}）
      if (text[pos] === ',') {
        pos++
        mark('移除多余逗号')
        first = true
        continue
      }

      // 孤立噪点探测：对象里单独一行未加引号的裸词（后面没有 : / =，直接换行跟下一个 key 或 }），直接丢弃
      if (trySkipStrayObjectNoise()) {
        out = stripTrailingComma(out)
        first = out.trimEnd().endsWith('{')
        continue
      }

      const keyCheckpointOut = out.length
      const hasKey = parseString() || parseUnquotedKey()
      if (!hasKey) {
        if (pos >= len || text[pos] === '}' || text[pos] === ']') {
          out = stripTrailingComma(out)
          break
        }
        // 跳过单个无法识别的坏字符避免死循环
        pos++
        out = out.slice(0, keyCheckpointOut)
        out = stripTrailingComma(out)
        first = out.trimEnd().endsWith('{')
        mark('清理异常字符')
        continue
      }

      skipWhitespaceAndComments()

      // 冒号（兼容中文全角冒号 ： 和 =）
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
        } else {
          out = out.slice(0, keyCheckpointOut)
          out = stripTrailingComma(out)
        }
      }
    }

    if (text[pos] === '}') {
      out += '}'
      pos++
    } else {
      out = insertBeforeTrailingWhitespace(out, '}')
      mark('补全闭合括号')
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

      // 智能处理：数组里如果元素全都是对象/数组，但某一行孤零零混入了一个未加引号的乱码词（如用户样例里的 ddfdf 后紧跟换行和 {），
      // 优先把它当误触噪点剔除，而不是把整个对象数组污染进一个无意义的字符串
      if (trySkipStrayArrayNoise(out)) {
        out = stripTrailingComma(out)
        first = out.trimEnd().endsWith('[')
        continue
      }

      const ok = parseValue()
      if (!ok) {
        out = stripTrailingComma(out)
        if (pos < len && text[pos] !== ']') {
          pos++
          mark('清理异常字符')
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
    }
    return true
  }

  /**
   * 探测并跳过对象成员位置的孤立噪点行，例如：
   * {
   *   "a": 1,
   *   ddfdf
   *   "b": 2
   * }
   * 特征：未加引号的裸 token 后只隔空白就换行，且紧接着是新的带引号 key 或 }，中间没有 : / =。
   */
  function trySkipStrayObjectNoise () {
    const ch = text[pos]
    if (!ch || isQuote(ch) || ch === '{' || ch === '[' || ch === '}' || ch === ']') return false

    let i = pos
    while (i < len && !/[\r\n:,=}\[\]{}"'`]/.test(text[i])) i++
    const token = text.slice(pos, i).trim()
    if (!token) return false

    // 只在后面直接换行（无冒号无等号），且下一行以引号或闭合括号开头时才认定为噪点
    let j = i
    while (j < len && (text[j] === ' ' || text[j] === '\t')) j++
    if (text[j] !== '\n' && text[j] !== '\r') return false
    while (j < len && /\s/.test(text[j])) j++
    if (j >= len || isQuote(text[j]) || text[j] === '}') {
      pos = i
      mark('清理异常文本')
      return true
    }
    return false
  }

  /**
   * 探测并跳过对象数组中的孤立噪点行，例如：
   * "questions": [
   *   ddfdf
   *   {
   *     "questionId": "5"
   *   }
   * ]
   * 特征：未加引号、不是布尔/null/数字的裸词，后面没有逗号而是直接换行，且紧接着是 `{` 或 `[`。
   */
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
      pos = i
      mark('清理异常文本')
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
        // 文本结束仍未遇到闭合引号
        const lastNonWs = prevNonWhitespace(pos - 1)
        if (!stopAtDelimiter && isDelimiter(text[lastNonWs])) {
          pos = startPos
          out = out.slice(0, startOut)
          return parseString(true)
        }
        str = insertBeforeTrailingWhitespace(str, '"')
        out += str
        mark('补全缺失引号')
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

        // 若闭合引号前一个是分隔符，说明原本漏了闭合引号
        if (isDelimiter(text[prevNonWhitespace(endPos - 1)])) {
          pos = startPos
          out = out.slice(0, startOut)
          return parseString(true)
        }

        // 否则这个引号属于字符串内部未转义的引号，把它转义并继续读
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
            // 非法 \u 转义，当普通字符保留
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
          // JS 续行符 \ + 换行
          pos += next === '\r' && text[pos + 2] === '\n' ? 3 : 2
          mark('合并续行字符串')
        } else {
          // 其他非法转义（如 \'、\a、Windows 路径 \U），保留字面含义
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

  /** 支持 JS 字符串拼接："hello " + "world" */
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
        // 去掉新拼上字符串的开头双引号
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

    // 十六进制 0xFF
    if (text[pos] === '0' && (text[pos + 1] === 'x' || text[pos + 1] === 'X')) {
      let i = pos + 2
      while (i < len && /[0-9a-fA-F_]/.test(text[i])) i++
      if (i > pos + 2 && isNumberBoundary(i)) {
        const num = parseInt(text.slice(pos + 2, i).replace(/_/g, ''), 16)
        out += String(num)
        pos = i
        mark('转换十六进制数字')
        return true
      }
    }

    // 前导正号 +123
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

    // 缺前导零的小数 .5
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

    // JSON 不允许前导零（如 0123），转为字符串以保留原信息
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
      ['true', 'true', null],
      ['false', 'false', null],
      ['null', 'null', null],
      ['True', 'true', '修正布尔/空值'],
      ['False', 'false', '修正布尔/空值'],
      ['None', 'null', '修正布尔/空值'],
      ['undefined', 'null', '修正布尔/空值'],
      ['NaN', 'null', '修正非标准数值'],
      ['Infinity', 'null', '修正非标准数值'],
      ['-Infinity', 'null', '修正非标准数值'],
      ['+Infinity', 'null', '修正非标准数值']
    ]
    for (const [word, replacement, label] of keywords) {
      if (text.startsWith(word, pos) && isWordBoundary(pos + word.length)) {
        out += replacement
        pos += word.length
        if (label) mark(label)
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

    // 兼容内嵌函数包装：ObjectId("...") / NumberLong("123") / ISODate("...") / new Date("...")
    const ctorMatch = text.slice(pos).match(/^(?:new\s+)?[A-Za-z_$][\w$.]*\s*\(/)
    if (ctorMatch) {
      pos += ctorMatch[0].length
      const ok = parseValue()
      skipWhitespaceAndComments()
      if (text[pos] === ')') pos++
      if (text[pos] === ';') pos++
      mark('解包构造表达式')
      return ok
    }

    while (pos < len && !isUnquotedDelimiter(text[pos]) && !isQuote(text[pos])) {
      // 保留 URL 中的 // 和 :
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
      // 空白（含全角空格、不间断空格）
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
      // /* ... */
      if (text[pos] === '/' && text[pos + 1] === '*') {
        pos += 2
        while (pos < len && !(text[pos] === '*' && text[pos + 1] === '/')) pos++
        pos = Math.min(len, pos + 2)
        mark('移除注释')
        moved = true
        continue
      }
      // // ...
      if (text[pos] === '/' && text[pos + 1] === '/') {
        pos += 2
        while (pos < len && text[pos] !== '\n') pos++
        mark('移除注释')
        moved = true
        continue
      }
      // # ... (Python / YAML 注释)
      if (text[pos] === '#') {
        pos++
        while (pos < len && text[pos] !== '\n') pos++
        mark('移除注释')
        moved = true
        continue
      }
      if (!moved) break
    }
  }

  function skipEllipsis () {
    skipWhitespaceAndComments()
    if (text.startsWith('...', pos)) {
      pos += 3
      skipWhitespaceAndComments()
      if (text[pos] === ',') pos++
      mark('移除省略号')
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

/**
 * 判断输入是否更像“带日志前缀/说明文字的 JSON”，以便先提取正文再修语法。
 * 典型特征：
 * - 不以 `{` / `[` / 注释开头，但后面包含 `{` 或 `[`
 * - 或者以日志时间戳 `[2026-...]` / `[INFO]` 开头，后面紧跟普通文字再出现 `{`
 */
function shouldExtractBeforeSyntaxRepair (text) {
  const t = text.trimStart()
  if (!t) return false
  if (t.startsWith('{') || t.startsWith('//') || t.startsWith('/*') || t.startsWith('#')) return false
  if (t.startsWith('[')) {
    // 区分真正的 JSON 数组 vs 日志级别前缀 [2026-12-22 10:00:00] INFO ... {"a":1}
    if (/^\[[^\[\]{}\n]{1,40}\]\s+\S/.test(t) && /[{[]/.test(t.slice(t.indexOf(']') + 1))) {
      return true
    }
    return false
  }
  return /[{\[]/.test(t)
}

/**
 * 兜底：文本前后混有日志/提示文字时，定位合适的 { 或 [ 提取并修复
 */
function extractAndRepair (text, actions) {
  const candidates = []
  const t = text.trimStart()
  const leadOffset = text.length - t.length

  // 若是日志前缀 [2026-...] INFO {...}，跳过日志方括号直接从其后的 { / [ 搜索
  let searchFrom = 0
  const logPrefix = t.match(/^\[[^\[\]{}\n]{1,40}\]\s+/)
  if (logPrefix) searchFrom = leadOffset + logPrefix[0].length

  const firstObj = text.indexOf('{', searchFrom)
  const firstArr = text.indexOf('[', searchFrom)
  if (firstObj !== -1) candidates.push([firstObj, text.lastIndexOf('}')])
  if (firstArr !== -1) candidates.push([firstArr, text.lastIndexOf(']')])
  candidates.sort((a, b) => a[0] - b[0])

  for (const [start, end] of candidates) {
    // 若最后一次出现的闭合括号之后仍有未闭合的同类开括号（典型于截断 JSON），不要在中间截断，直接取到文末
    const openChar = text[start]
    const lastOpen = text.lastIndexOf(openChar)
    const slice = end > start && lastOpen <= end ? text.slice(start, end + 1) : text.slice(start)
    if (slice.trim() === text.trim()) continue
    try {
      const subActions = []
      const unwrapped = unwrapLayers(slice, subActions)
      if (tryParse(unwrapped).ok) {
        actions.push('提取正文 JSON', ...subActions)
        return unwrapped
      }
      const repaired = repairSyntax(unwrapped, subActions)
      if (tryParse(repaired).ok) {
        actions.push('提取正文 JSON', ...subActions)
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
