/**
 * 本插件配置文件的 YAML 子集：解析与序列化。
 *
 * 为什么自己写而不 import 'yaml'：插件以 link 方式装进 profile 时，解析基准是
 * 插件自己的目录，那里没有 yaml 依赖；profile 的 node_modules 也可能不可用。
 * 配置文件形状固定（一层映射 + 字符串列表），为它引入装不上的依赖会让插件在
 * 别人机器上加载失败。
 *
 * 覆盖范围就是本插件配置的形状：顶层 `键: 值`、`键:` 后跟 `- 项` 块序列、
 * 以及 `[a, b]` 流式序列。有意不支持嵌套、锚点、多文档——那些出现在这里
 * 说明配置已超出字段表，应当报错而不是猜。
 *
 * @module dsh-skill-policy/yaml
 */

/** 解析失败时抛出，带行号，便于人直接改文件。 */
export class YamlError extends Error {
  /**
   * @param {string} message - 可直接呈现的说明。
   * @param {number} line - 1 起的行号。
   */
  constructor(message, line) {
    super(message + '（第 ' + line + ' 行）')
    this.name = 'YamlError'
    this.line = line
  }
}

/**
 * 去掉行尾注释，但不动引号里的 #。
 * @param {string} text - 单行原文（不含换行）。
 * @returns {string} 去掉注释并裁掉两端空白的文本。
 */
function stripComment(text) {
  let quote = ''
  for (let index = 0; index < text.length; index++) {
    const char = text[index]
    if (quote !== '') {
      if (char === '\\' && quote === '"') { index++; continue }
      if (char === quote) quote = ''
      continue
    }
    if (char === '"' || char === "'") { quote = char; continue }
    if (char === '#' && (index === 0 || /\s/.test(text[index - 1]))) return text.slice(0, index).trimEnd()
  }
  return text.trimEnd()
}

/**
 * 解析一个标量。
 * @param {string} raw - 去掉注释后的原文。
 * @param {number} line - 行号，用于报错。
 * @returns {string|number|boolean|null} 解析结果。
 */
function parseScalar(raw, line) {
  const text = raw.trim()
  if (text === '') return ''
  if (text.startsWith('"')) {
    if (!text.endsWith('"') || text.length === 1) throw new YamlError('双引号没有闭合', line)
    const inner = text.slice(1, -1)
    let out = ''
    for (let index = 0; index < inner.length; index++) {
      const char = inner[index]
      if (char !== '\\') { out += char; continue }
      const next = inner[index + 1]
      if (next === 'n') out += '\n'
      else if (next === 't') out += '\t'
      else if (next === '"') out += '"'
      else if (next === '\\') out += '\\'
      else throw new YamlError('不认识的转义 \\' + String(next), line)
      index++
    }
    return out
  }
  if (text.startsWith("'")) {
    if (!text.endsWith("'") || text.length === 1) throw new YamlError('单引号没有闭合', line)
    return text.slice(1, -1).replaceAll("''", "'")
  }
  if (text === 'true') return true
  if (text === 'false') return false
  if (text === 'null' || text === '~') return null
  if (/^-?\d+$/.test(text)) {
    const value = Number(text)
    if (!Number.isSafeInteger(value)) throw new YamlError('整数超出安全范围：' + text, line)
    return value
  }
  return text
}

/**
 * 解析流式序列 `[a, b]`。
 * @param {string} raw - 方括号内的原文。
 * @param {number} line - 行号，用于报错。
 * @returns {Array<string|number|boolean|null>} 各元素。
 */
function parseFlowList(raw, line) {
  const inner = raw.trim()
  if (inner === '') return []
  const items = []
  let current = ''
  let quote = ''
  for (let index = 0; index < inner.length; index++) {
    const char = inner[index]
    if (quote !== '') {
      current += char
      if (char === '\\' && quote === '"') { current += inner[index + 1] ?? ''; index++; continue }
      if (char === quote) quote = ''
      continue
    }
    if (char === '"' || char === "'") { quote = char; current += char; continue }
    if (char === ',') { items.push(current); current = ''; continue }
    current += char
  }
  items.push(current)
  return items.filter(item => item.trim() !== '').map(item => parseScalar(item, line))
}

/**
 * 解析本插件配置形状的 YAML。
 * @param {string} text - 文件全文。
 * @returns {Record<string, unknown>} 键值映射；列表键为数组。
 * @throws {YamlError} 结构超出支持的子集时。
 */
export function parseYaml(text) {
  const lines = String(text ?? '').split(/\r?\n/)
  const result = {}
  let pendingKey
  for (let index = 0; index < lines.length; index++) {
    const rawLine = lines[index]
    if (rawLine.trim() === '' || rawLine.trimStart().startsWith('#')) continue
    const lineNumber = index + 1

    // 块序列项：`- 值`，归属于上一个以冒号结尾的键。
    if (/^\s*-(\s|$)/.test(rawLine)) {
      if (pendingKey === undefined) throw new YamlError('列表项前面没有对应的键', lineNumber)
      if (!Array.isArray(result[pendingKey])) {
        throw new YamlError('同一个键下不能既写映射项又写列表项', lineNumber)
      }
      const item = parseScalar(stripComment(rawLine.trim().slice(1)), lineNumber)
      if (item === '') throw new YamlError('列表项不能为空', lineNumber)
      result[pendingKey].push(item)
      continue
    }

    // 缩进项：一层嵌套映射，`  key: value`。只有一层——再深就没有对应语义了。
    if (/^\s/.test(rawLine)) {
      if (pendingKey === undefined) throw new YamlError('缩进项前面没有对应的键', lineNumber)
      const inner = stripComment(rawLine.trim())
      if (inner === '') continue
      const sub = inner.indexOf(':')
      if (sub <= 0) throw new YamlError('缩进项不是 “键: 值” 形式', lineNumber)
      const subKey = inner.slice(0, sub).trim()
      // 这里的键是技能名，允许连字符；与顶层的标识符规则不同。
      if (!/^[A-Za-z0-9_-]+$/.test(subKey)) {
        throw new YamlError('映射项的键只能用字母、数字、下划线与连字符：' + subKey, lineNumber)
      }
      // 空值键默认给了 `[]`；第一项映射出现时把它换成映射。
      let map = result[pendingKey]
      if (Array.isArray(map)) {
        if (map.length > 0) throw new YamlError('同一个键下不能既写列表项又写映射项', lineNumber)
        map = {}
        result[pendingKey] = map
      }
      if (typeof map !== 'object' || map === null) {
        throw new YamlError('这个键已经有一个直接值，不能再挂缩进项', lineNumber)
      }
      if (Object.hasOwn(map, subKey)) throw new YamlError('键重复：' + subKey, lineNumber)
      map[subKey] = parseScalar(inner.slice(sub + 1), lineNumber)
      continue
    }

    const stripped = stripComment(rawLine)
    if (stripped === '') continue
    const colon = stripped.indexOf(':')
    if (colon <= 0) throw new YamlError('这一行不是 “键: 值” 形式', lineNumber)
    const key = stripped.slice(0, colon).trim()
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) throw new YamlError('键名只能用字母、数字与下划线：' + key, lineNumber)
    if (Object.hasOwn(result, key)) throw new YamlError('键重复：' + key, lineNumber)

    const rest = stripped.slice(colon + 1).trim()
    if (rest === '') {
      // 值待定：可能是块序列、一层映射，也可能是空值。
      result[key] = []
      pendingKey = key
      continue
    }
    pendingKey = undefined
    if (rest === '{}') {
      // 空映射要能读回空对象，否则序列化写的 `key: {}` 会变成字符串。
      result[key] = {}
      continue
    }
    if (rest.startsWith('[')) {
      if (!rest.endsWith(']')) throw new YamlError('流式序列没有闭合', lineNumber)
      result[key] = parseFlowList(rest.slice(1, -1), lineNumber)
      continue
    }
    result[key] = parseScalar(rest, lineNumber)
  }
  // 声明了键却没有列表项时，值应当是空数组而不是缺失——`skills:` 单独一行就是
  // "一份空名单"，语义明确。
  return result
}

/**
 * 判断列表键里是否含有非字符串项，供校验层给出可读诊断。
 * @param {unknown} value - 待判断的值。
 * @returns {boolean} 全部是字符串时为 true。
 */
export function isStringList(value) {
  return Array.isArray(value) && value.every(item => typeof item === 'string')
}

/**
 * 判断一个标量是否需要加引号才能原样读回来。
 *
 * 需要引号的情形都是"读回来会变样"：空串、看起来像别的类型（true/123/null）、
 * 含注释符或首尾空白、以流式序列的方括号开头。
 * @param {string} value - 要写出的标量。
 * @returns {boolean} 必须加引号时为 true。
 */
function needsQuote(value) {
  if (value === '') return true
  if (/^(true|false|null|~)$/.test(value)) return true
  if (/^-?\d+$/.test(value)) return true
  if (value !== value.trim()) return true
  if (/[#'"]/.test(value)) return true
  if (/^[\[{-]/.test(value)) return true
  return false
}

/**
 * 把一个标量写成 YAML 文本。
 * @param {unknown} value - 字符串、数字或布尔。
 * @returns {string} 可被 {@link parseYaml} 读回的文本。
 */
function quoteScalar(value) {
  if (typeof value === 'number' || typeof value === 'boolean') return String(value)
  const text = String(value)
  return needsQuote(text) ? JSON.stringify(text) : text
}

/**
 * 把配置写成 YAML 文本。
 *
 * 只用于"整份重写"：面板保存时给出完整配置，因此不需要在原文件上做局部编辑。
 * 文件开头的注释块会被保留——那是给人看的说明，不是配置的一部分。
 * @param {object} config - 完整配置（`mode` / `skills` / `diagnose`）。
 * @param {{comment?: string}} [options] - 要写在文件开头的注释，含 `#` 或不含都可以。
 * @returns {string} 以换行结尾的 YAML 全文。
 */
export function stringifyYaml(config, options = {}) {
  const lines = []
  const comment = typeof options.comment === 'string' ? options.comment.trimEnd() : ''
  if (comment !== '') {
    for (const line of comment.split(/\r?\n/)) {
      lines.push(line.startsWith('#') ? line : '# ' + line)
    }
    lines.push('')
  }
  for (const key of Object.keys(config)) {
    const value = config[key]
    if (Array.isArray(value)) {
      if (value.length === 0) {
        lines.push(key + ': []')
        continue
      }
      lines.push(key + ':')
      for (const item of value) lines.push('  - ' + quoteScalar(item))
      continue
    }
    if (value !== null && typeof value === 'object') {
      const entries = Object.keys(value)
      if (entries.length === 0) {
        lines.push(key + ': {}')
        continue
      }
      lines.push(key + ':')
      for (const subKey of entries) lines.push('  ' + subKey + ': ' + quoteScalar(value[subKey]))
      continue
    }
    if (value === undefined) continue
    lines.push(key + ': ' + quoteScalar(value))
  }
  return lines.join('\n') + '\n'
}

/**
 * 取出文件开头的注释块（连续以 `#` 开头的行），用于重写时原样保留。
 * @param {string} text - 文件原文。
 * @returns {string} 注释块；没有则为空串。
 */
export function leadingComment(text) {
  const lines = String(text ?? '').split(/\r?\n/)
  const head = []
  for (const line of lines) {
    if (line.trim() === '' && head.length === 0) continue
    if (!line.trimStart().startsWith('#')) break
    head.push(line)
  }
  return head.join('\n')
}

