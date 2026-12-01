window.__ModuleLoader__.load({
  id: "dsh-skill-policy",
  factory: (require) => {
    var module = { exports: {} };
    var exports = module.exports;
    var React = require("react");

// ==== src/yaml.js ====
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
class YamlError extends Error {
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
function parseYaml(text) {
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
function isStringList(value) {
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
function stringifyYaml(config, options = {}) {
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
function leadingComment(text) {
  const lines = String(text ?? '').split(/\r?\n/)
  const head = []
  for (const line of lines) {
    if (line.trim() === '' && head.length === 0) continue
    if (!line.trimStart().startsWith('#')) break
    head.push(line)
  }
  return head.join('\n')
}

// ==== src/client/locales.js ====
/**
 * 右侧栏面板与「更多工具」行文案。只提供中文与英文两套；取值顺序是
 * 宿主字典 → 下面的 zh → 键名本身，所以没装对应语种时看到的是中文。
 * 不从宿主字典里借键：独立插件不该依赖别人的命名空间。
 *
 * 本文件是浏览器半边的源码片段，由 scripts/build-client.mjs 按序内联。
 */

/** 字典命名空间。 */
const NS = 'skillPolicy'

/** 简体中文，同时也是键集的事实来源。 */
const zh = {
  'type.label': '技能遮蔽',
  'more.row': '技能遮蔽',
  'more.rowHint': '打开技能遮蔽策略面板',
  'page.title': '技能遮蔽',
  'page.hint': '名单里的技能对这个工作区的模型和斜杠命令都不可见。策略写在项目根的配置文件里，同一项目的所有会话共用。',
  'file.label': '配置文件',
  'file.unknown': '（会话还没有工作目录）',
  'file.exists': '文件存在，下面的名单就是它当前的内容。',
  'file.missing': '文件还不存在：等同于不启用，没有任何技能被遮蔽。保存后才会创建它。',
  'config.broken': '配置文件读不懂，策略当前没有生效。修好之后才恢复：',

  'mode.label': '模式',
  'mode.deny': '遮蔽名单里的（deny）',
  'mode.allow': '只保留名单里的（allow）',
  'mode.hint.deny': '只有名单里的技能会被遮蔽，其余全部保留。新装的技能默认可用。',
  'mode.hint.allow': '名单是白名单：名单之外的一切都被遮蔽。新装的技能默认不可用。',
  'mode.missing': 'allow 模式下名单为空会让模型看不到任何技能。',

  'skills.label': '名单',
  'skills.hint': '从本工作区里实际存在的技能中挑选。点一下切换遮蔽状态。',
  'skills.empty': '这个工作区里没有发现任何技能。',
  'skills.unavailable': '技能目录读不到（会话可能还没就绪）。可以手动输入技能名。',
  'skills.hidden': '已遮蔽',
  'skills.visible': '可见',
  'origin.project': '工作区',
  'origin.user': '用户',
  'origin.bundled': '内置',
  'skills.originTitle': '来源：',
  'skills.listedMissing': '名单里有、但这里找不到（可能打错字、改名或已删除）：',
  'skills.manual': '手动添加技能名',
  'skills.manualHint': '技能名是 kebab-case，例如 rk-screenshot。',
  'skills.manualPlaceholder': '技能名',
  'skills.add': '添加',
  'skills.remove': '移除',
  'skills.count': '名单共',
  'skills.countUnit': '项',

  'diagnose.label': '把诊断写进日志',
  'diagnose.hint': '名单里的名字在磁盘上找不到时，在插件日志里点名。',
  'reload.label': '压缩后重新加载技能',
  'reload.hint': '上下文压缩会把已加载的技能正文压成摘要，模型随后可能忘记细节。开启后，压缩完成的下一步会重新加载这些技能。',
  'reload.limitLabel': '每次最多重载',
  'reload.perSkill': '压缩后重载技能：',
  'reload.onTitle': '压缩后会重新加载这个技能（点一下关掉）',
  'reload.offTitle': '压缩后不会重新加载这个技能（点一下打开）',

  'action.save': '保存',
  'action.reset': '删除配置文件',
  'status.saving': '保存中…',
  'status.saved': '已保存。',
  'status.reset': '配置文件已删除，策略不再生效。',
  'status.unchanged': '没有改动，未保存。',
  'status.loaded': '已读取。',

  'error.unreachable': '连不上宿主',
  'error.commandFailed': '保存没有成功',
  'error.noSession': '先打开一个对话，才能判断是哪个工作区。',
  'error.badName': '技能名只能用 kebab-case（小写字母、数字、连字符）。',
  'error.duplicate': '这个技能已经在名单里了。',
}

/** English. */
const en = {
  'type.label': 'Skill policy',
  'more.row': 'Skill policy',
  'more.rowHint': 'Open the skill policy panel',
  'page.title': 'Skill policy',
  'page.hint': 'Listed skills are hidden from this workspace\u2019s model and slash commands. The policy lives in a file at the project root, shared by every session in the project.',
  'file.label': 'Config file',
  'file.unknown': '(session has no working directory yet)',
  'file.exists': 'The file exists; the list below is its current content.',
  'file.missing': 'The file does not exist yet: nothing is hidden. Saving creates it.',
  'config.broken': 'The config file cannot be read, so no policy is in effect. It resumes once fixed:',

  'mode.label': 'Mode',
  'mode.deny': 'Hide listed (deny)',
  'mode.allow': 'Keep only listed (allow)',
  'mode.hint.deny': 'Only listed skills are hidden; everything else stays available. Newly installed skills are usable by default.',
  'mode.hint.allow': 'The list is an allowlist: everything outside it is hidden. Newly installed skills are unusable by default.',
  'mode.missing': 'An empty list in allow mode hides every skill from the model.',

  'skills.label': 'List',
  'skills.hint': 'Pick from skills that actually exist in this workspace. Click to toggle.',
  'skills.empty': 'No skills found in this workspace.',
  'skills.unavailable': 'The skill catalog is unavailable (the session may not be ready). You can type skill names instead.',
  'skills.hidden': 'hidden',
  'skills.visible': 'visible',
  'origin.project': 'workspace',
  'origin.user': 'user',
  'origin.bundled': 'built-in',
  'skills.originTitle': 'Source: ',
  'skills.listedMissing': 'Listed but not found here (typo, renamed, or deleted):',
  'skills.manual': 'Add a skill name',
  'skills.manualHint': 'Skill names are kebab-case, for example rk-screenshot.',
  'skills.manualPlaceholder': 'skill-name',
  'skills.add': 'Add',
  'skills.remove': 'Remove',
  'skills.count': 'Listed:',
  'skills.countUnit': '',

  'diagnose.label': 'Write diagnostics to the log',
  'diagnose.hint': 'Name listed skills that do not exist on disk in the plugin log.',
  'reload.label': 'Reload skills after compaction',
  'reload.hint': 'Compaction folds loaded skill bodies into a summary, so the model can lose their details. When on, the step after compaction reloads them.',
  'reload.limitLabel': 'Max per compaction',
  'reload.perSkill': 'Reload after compaction: ',
  'reload.onTitle': 'This skill reloads after compaction (click to turn off)',
  'reload.offTitle': 'This skill does not reload after compaction (click to turn on)',

  'action.save': 'Save',
  'action.reset': 'Delete config file',
  'status.saving': 'Saving…',
  'status.saved': 'Saved.',
  'status.reset': 'Config file deleted; the policy no longer applies.',
  'status.unchanged': 'Nothing changed; not saved.',
  'status.loaded': 'Loaded.',

  'error.unreachable': 'Cannot reach the host',
  'error.commandFailed': 'The save did not go through',
  'error.noSession': 'Open a conversation first so the workspace is known.',
  'error.badName': 'Skill names use kebab-case (lowercase letters, digits, hyphens).',
  'error.duplicate': 'That skill is already in the list.',
}

// ==== src/client/styles.js ====
/**
 * 类名表与注入的样式表。
 *
 * 独立插件用不上宿主的 CSS Modules 构建，所以样式表以文本形式随插件走，由插件主体
 * 注入一次。每个类名都带 dsh-sp- 前缀，颜色、圆角、字号全部取自宿主 token，
 * 页面因此跟随当前主题。
 *
 * 选择器一律带 .dsh-sp-page 前缀：右侧栏里同时挂着别的插件的面板，只写类名会
 * 互相污染。
 *
 * 本文件是浏览器半边的源码片段，由 scripts/build-client.mjs 按序内联。
 */

/** 页面用到的类名，按各自扮演的角色取键。 */
const css = {
  page: 'dsh-sp-page',
  head: 'dsh-sp-head',
  body: 'dsh-sp-body',
  titleRow: 'dsh-sp-title-row',
  icon: 'dsh-sp-icon',
  title: 'dsh-sp-title',
  hint: 'dsh-sp-hint',
  file: 'dsh-sp-file',
  filePath: 'dsh-sp-file-path',
  field: 'dsh-sp-field',
  fieldset: 'dsh-sp-fieldset',
  fieldHead: 'dsh-sp-field-head',
  label: 'dsh-sp-label',
  fieldHint: 'dsh-sp-field-hint',
  count: 'dsh-sp-count',
  radioRow: 'dsh-sp-radio-row',
  radioLabel: 'dsh-sp-radio-label',
  skillList: 'dsh-sp-skill-list',
  skillItem: 'dsh-sp-skill-item',
  skillButton: 'dsh-sp-skill-button',
  skillOn: 'dsh-sp-skill-on',
  skillMark: 'dsh-sp-skill-mark',
  skillName: 'dsh-sp-skill-name',
  skillState: 'dsh-sp-skill-state',
  skillReload: 'dsh-sp-skill-reload',
  skillReloadOn: 'dsh-sp-skill-reload-on',
  skillReloadTrack: 'dsh-sp-skill-reload-track',
  skillReloadThumb: 'dsh-sp-skill-reload-thumb',
  skillOrigin: 'dsh-sp-skill-origin',
  manualRow: 'dsh-sp-manual-row',
  toggle: 'dsh-sp-toggle',
  toggleTrack: 'dsh-sp-toggle-track',
  toggleThumb: 'dsh-sp-toggle-thumb',
  toggleText: 'dsh-sp-toggle-text',
  input: 'dsh-sp-input',
  inlineField: 'dsh-sp-inline-field',
  inlineLabel: 'dsh-sp-inline-label',
  numberInput: 'dsh-sp-number-input',
  actions: 'dsh-sp-actions',
  button: 'dsh-sp-button',
  buttonPrimary: 'dsh-sp-button-primary',
  status: 'dsh-sp-status',
  statusText: 'dsh-sp-status-text',
  warn: 'dsh-sp-warn',
  moreRow: 'dsh-sp-more-row',
  moreGlyph: 'dsh-sp-more-glyph',
  moreLabel: 'dsh-sp-more-label',
}

/**
 * 样式表正文：只有 token，没有字面色值。
 *
 * 技能行用按钮而不是复选框：整行可点比一个 16px 的小方块好按，`aria-pressed`
 * 也已经把状态说清楚了。
 */
const STYLE_TEXT = `
.dsh-sp-page {
  display: flex;
  flex-direction: column;
  gap: 14px;
  /* tab 正文外面套了显示为 contents 的容器，百分比高度会按 pane 而非内容盒解析。
     所以这里明确要求填满可用高度，并把溢出推给下面那个 body：页脚与状态提示必须
     始终可见，否则用户看不到保存按钮，也看不到保存失败的说明。 */
  height: 100%;
  max-height: 100%;
  overflow: hidden;
  min-height: 0;
  min-width: 0;
  padding: 12px;
  box-sizing: border-box;
  color: var(--dsw-alias-label-primary);
  font-size: 13px;
  line-height: 1.55;
}
.dsh-sp-head { display: flex; flex-direction: column; gap: 4px; flex: 0 0 auto; }
/* 只有这一块滚动：技能列表可以很长，其余（模式、诊断开关）跟着它一起滚也无妨。 */
.dsh-sp-body {
  display: flex;
  flex-direction: column;
  gap: 14px;
  flex: 1 1 auto;
  min-height: 0;
  min-width: 0;
  overflow-y: auto;
  overscroll-behavior: contain;
}
.dsh-sp-title-row { display: flex; align-items: center; gap: 6px; }
.dsh-sp-icon { display: inline-flex; color: var(--dsw-alias-label-secondary); }
.dsh-sp-title { margin: 0; font-size: 14px; font-weight: 600; }
.dsh-sp-hint { margin: 0; color: var(--dsw-alias-label-secondary); font-size: 12px; }
.dsh-sp-file {
  display: flex; flex-direction: column; gap: 2px;
  padding: 8px 10px;
  background: var(--dsw-alias-bg-layer-1);
  border: 1px solid var(--dsw-alias-border-l3);
  border-radius: var(--dsw-radius-md);
}
.dsh-sp-file-path {
  margin: 0;
  font-family: var(--dsw-font-markdown-code-font-family);
  font-size: 11px;
  word-break: break-all;
}
.dsh-sp-field { display: flex; flex-direction: column; gap: 6px; }
.dsh-sp-fieldset {
  display: flex; flex-direction: column; gap: 6px;
  margin: 0; padding: 0; border: 0;
}
.dsh-sp-field-head { display: flex; align-items: baseline; justify-content: space-between; gap: 8px; }
.dsh-sp-label { font-weight: 600; font-size: 12px; padding: 0; }
.dsh-sp-field-hint { margin: 0; color: var(--dsw-alias-label-secondary); font-size: 11px; }
.dsh-sp-inline-field { display: flex; align-items: center; gap: 8px; }
.dsh-sp-inline-label { color: var(--dsw-alias-label-secondary); font-size: 11px; }
.dsh-sp-number-input { width: 56px; padding: 4px 6px; border-radius: 6px; border: 1px solid var(--dsw-alias-border-l3); background: var(--dsw-alias-bg-layer-1); color: var(--dsw-alias-label-primary); font: inherit; font-size: 12px; }
.dsh-sp-count { color: var(--dsw-alias-label-secondary); font-size: 11px; }
.dsh-sp-radio-row {
  display: flex; align-items: center; gap: 6px;
  cursor: pointer;
}
.dsh-sp-radio-label { font-size: 12px; }
.dsh-sp-skill-list {
  display: flex; flex-direction: column; gap: 2px;
  margin: 0; padding: 0; list-style: none;
}
.dsh-sp-skill-item { margin: 0; display: flex; align-items: center; gap: 4px; }
.dsh-sp-skill-reload {
  flex: none; padding: 4px; margin: 0; line-height: 0;
  background: transparent; border: none; cursor: pointer;
  border-radius: var(--dsw-radius-sm);
}
.dsh-sp-skill-reload:focus-visible {
  outline: 2px solid var(--dsw-alias-state-business-primary);
  outline-offset: 1px;
}
.dsh-sp-skill-reload:disabled { cursor: default; opacity: 0.5; }
.dsh-sp-skill-reload-track {
  display: block; width: 26px; height: 14px; border-radius: 999px; position: relative;
  background: var(--dsw-alias-border-l3);
  transition: background 120ms ease;
}
.dsh-sp-skill-reload-on .dsh-sp-skill-reload-track {
  background: var(--dsw-alias-button-primary-fill, var(--dsw-alias-state-business-primary));
}
.dsh-sp-skill-reload-thumb {
  position: absolute; top: 2px; left: 2px; width: 10px; height: 10px; border-radius: 50%;
  background: var(--dsw-alias-bg-layer-1);
  transition: transform 120ms ease;
}
.dsh-sp-skill-reload-on .dsh-sp-skill-reload-thumb { transform: translateX(12px); }

.dsh-sp-skill-button {
  display: flex; align-items: center; gap: 8px; flex: 1; min-width: 0;
  padding: 6px 8px;
  font: inherit; text-align: left;
  color: inherit;
  background: transparent;
  border: 1px solid transparent;
  border-radius: var(--dsw-radius-sm);
  cursor: pointer;
}
.dsh-sp-skill-button:hover:not(:disabled) { background: var(--dsw-alias-bg-layer-1); }
.dsh-sp-skill-button:focus-visible {
  outline: 2px solid var(--dsw-alias-state-business-primary);
  outline-offset: 1px;
}
.dsh-sp-skill-button:disabled { cursor: default; opacity: 0.6; }
.dsh-sp-skill-on {
  background: var(--dsw-alias-bg-layer-1);
  border-color: var(--dsw-alias-border-l3);
}
.dsh-sp-skill-mark {
  width: 12px; flex: none;
  font-size: 11px; color: var(--dsw-alias-label-primary);
}
.dsh-sp-skill-name {
  flex: 1 1 auto; min-width: 0;
  font-family: var(--dsw-font-markdown-code-font-family);
  font-size: 12px;
  overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
}
.dsh-sp-skill-state { flex: none; font-size: 11px; color: var(--dsw-alias-label-secondary); }
/* 来源标签：淡、窄、不参与伸缩，让名字仍是每一行的主体。 */
.dsh-sp-skill-origin {
  flex: none; font-size: 10px;
  padding: 0 5px;
  color: var(--dsw-alias-label-tertiary);
  border: 1px solid var(--dsw-alias-border-l3);
  border-radius: var(--dsw-radius-sm);
  white-space: nowrap;
}
.dsh-sp-manual-row { display: flex; gap: 6px; }
.dsh-sp-input {
  flex: 1 1 auto; min-width: 0;
  padding: 5px 8px;
  font: inherit; font-size: 12px;
  color: inherit;
  background: var(--dsw-alias-bg-layer-1);
  border: 1px solid var(--dsw-alias-border-l3);
  border-radius: var(--dsw-radius-sm);
}
.dsh-sp-input:focus-visible {
  outline: 2px solid var(--dsw-alias-state-business-primary);
  outline-offset: 1px;
}
.dsh-sp-toggle {
  display: inline-flex; align-items: center; gap: 8px;
  padding: 0; font: inherit; color: inherit;
  background: transparent; border: 0; cursor: pointer;
  flex: 0 0 auto;
}
.dsh-sp-toggle:disabled { cursor: default; opacity: 0.5; }
/* 与宿主的 Switch 组件逐项对齐：外仓插件无法 import 它的 CSS，只能照抄取值。
   开关的开/关外观只认 aria-checked，视觉状态不会与读屏状态不一致。 */
.dsh-sp-toggle-track {
  box-sizing: border-box;
  position: relative;
  display: inline-flex; align-items: center;
  flex: 0 0 auto;
  width: 36px; height: 20px; padding: 2px;
  border-radius: 999px;
  corner-shape: round;
  background: var(--dsw-alias-border-l3);
  transition: background 120ms ease;
}
.dsh-sp-toggle[aria-checked='true'] .dsh-sp-toggle-track {
  background: var(--dsw-alias-brand-primary);
}
.dsh-sp-toggle-thumb {
  display: block;
  width: 16px; height: 16px;
  border-radius: 50%;
  corner-shape: round;
  background: var(--dsw-alias-switch-thumb);
  transition: transform 120ms ease;
}
.dsh-sp-toggle[aria-checked='true'] .dsh-sp-toggle-thumb {
  transform: translateX(16px);
  background: var(--dsw-alias-label-primary-foreground);
}
.dsh-sp-toggle:focus-visible {
  outline: var(--dsw-focus-ring-width) solid var(--dsw-focus-ring-color, var(--dsw-alias-state-business-primary));
  outline-offset: 2px;
  border-radius: var(--dsw-radius-sm);
}
.dsh-sp-toggle-text { font-size: 12px; }
.dsh-sp-warn {
  margin: 0; padding: 6px 8px;
  font-size: 11px;
  color: var(--dsw-alias-label-primary);
  background: var(--dsw-alias-bg-layer-1);
  border-left: 2px solid var(--dsw-alias-border-l4);
  border-radius: var(--dsw-radius-sm);
}
.dsh-sp-actions {
  display: flex; gap: 8px; justify-content: flex-end;
  padding-top: 8px;
  border-top: 1px solid var(--dsw-alias-border-l3);
  /* 页脚不参与收缩：滚动的是 body，保存按钮必须一直在。 */
  flex: 0 0 auto;
}
.dsh-sp-button {
  padding: 5px 12px;
  font: inherit; font-size: 12px;
  color: var(--dsw-alias-label-primary);
  background: var(--dsw-alias-bg-layer-1);
  border: 1px solid var(--dsw-alias-border-l3);
  border-radius: var(--dsw-radius-sm);
  cursor: pointer;
}
.dsh-sp-button:hover:not(:disabled) { background: var(--dsw-alias-interactive-bg-hover); }
.dsh-sp-button:focus-visible {
  outline: 2px solid var(--dsw-alias-state-business-primary);
  outline-offset: 1px;
}
.dsh-sp-button:disabled { cursor: default; opacity: 0.4; }
/* 与宿主 Button.primary 取同一对 token。写成 label-on-primary 曾让整块变白：
   那个名字宿主里没有，color 回退成继承色（深色主题下就是白字），压在白色底上。 */
.dsh-sp-button-primary {
  color: var(--dsw-alias-label-primary-foreground);
  background: var(--dsw-alias-button-primary-fill);
  border-color: transparent;
}
.dsh-sp-button-primary:hover:not(:disabled) {
  background: var(--dsw-alias-button-primary-hover);
}
.dsh-sp-status { margin: 0; font-size: 11px; flex: 0 0 auto; }
.dsh-sp-status[data-kind='error'] { color: var(--dsw-alias-state-error-primary); }
.dsh-sp-status-text { word-break: break-word; }

/* 「更多工具」菜单里的一行：与宿主的菜单项同高同宽。 */
.dsh-sp-more-row {
  display: flex; align-items: center; gap: 8px; width: 100%;
  padding: 6px 10px;
  font: inherit; font-size: 12px; text-align: left;
  color: inherit;
  background: transparent;
  border: 0;
  border-radius: var(--dsw-radius-sm);
  cursor: pointer;
}
.dsh-sp-more-row:hover { background: var(--dsw-alias-bg-layer-1); }
.dsh-sp-more-row:focus-visible {
  outline: 2px solid var(--dsw-alias-state-business-primary);
  outline-offset: 1px;
}
.dsh-sp-more-glyph { display: inline-flex; color: var(--dsw-alias-label-secondary); }
.dsh-sp-more-label { flex: 1 1 auto; }

@media (prefers-reduced-motion: reduce) {
  .dsh-sp-toggle-track, .dsh-sp-toggle-thumb { transition: none; }
}
`

/**
 * 把样式表注入文档一次。
 *
 * 同一个页签可能被开多次，样式表只能有一份；用 data 属性认领自己插的那一个。
 * @returns 卸载时移除样式的函数。
 */
function injectStyles() {
  if (typeof document === 'undefined') return () => {}
  const existing = document.querySelector('style[data-dsh-skill-policy-style]')
  if (existing !== null) return () => {}
  const element = document.createElement('style')
  element.setAttribute('data-dsh-skill-policy-style', 'true')
  element.textContent = STYLE_TEXT
  document.head.appendChild(element)
  return () => { element.remove() }
}

/**
 * 取一条文案：宿主字典 → 本插件中文 → 键名本身。
 *
 * 第三个兜底是有意的：漏翻一个键时界面上出现的是键名而不是空白，能一眼看出漏了。
 * @param t - 宿主的取值函数。
 * @param fallback - 本插件的中文字典。
 * @param key - 文案键。
 * @param vars - 可选的替换变量，`{name}` 形式。
 * @returns 文案。
 */
function copy(t, fallback, key, vars) {
  let text
  if (typeof t === 'function') {
    try {
      const value = t(key)
      // 宿主找不到键时会把键名原样返回；那种情况也算没命中。
      if (typeof value === 'string' && value !== '' && value !== key) text = value
    } catch {
      // 字典还没就绪：退回本插件的中文。这不是错误路径。
    }
  }
  if (text === undefined) text = fallback[key]
  if (text === undefined) text = key
  if (vars === undefined) return text
  return text.replace(/\{(\w+)\}/g, (whole, name) => {
    const value = vars[name]
    return value === undefined ? whole : String(value)
  })
}

// ==== src/client/remote-read.js ====
/**
 * 面板的两条读通道，都不产生会话事件。
 *
 *   - `remote.skills.list({ sessionId })`：宿主按这个会话的 cwd 与预设作用域
 *     组装出的技能目录。用它而不是自己去列目录，是为了让面板看到的与实际生效的
 *     完全一致——包括预设层挂进来的技能。
 *   - `remote.workspaceFiles.read`：读配置文件正文。
 *
 * 向上找项目根的做法：`workspaceFiles` 的路径参数按会话 cwd 解析（宿主用
 * `fs.resolve(path, { cwd: header.cwd })`），而且允许越出 cwd。所以不必知道 cwd
 * 的绝对值——用 `.`、`..`、`../..` 逐级探测 `.git/HEAD`，第一个命中的深度就是
 * 项目根。`.git` 可能是目录（普通仓库）也可能是文件（worktree），两者都有 HEAD。
 *
 * 为什么读不走斜杠命令：宿主把每个被接纳的命令都写进接收方会话日志，而面板每切
 * 一次会话就要重读，走命令会在每个会话里各留一行记录。写仍然只能走命令：宿主
 * 没有写文件的 Remote。
 *
 * 本文件是浏览器半边的源码片段，由 scripts/build-client.mjs 按序内联。
 */

/** 配置目录（相对项目根），与宿主 src/config.js 的 CONFIG_DIR 一致。 */
const CONFIG_DIR_NAME = '.dsh/skill-policy'

/** 配置文件名，与宿主一致。 */
const CONFIG_FILE_NAME = 'config.yml'

/** 一次读取的行数上限：配置文件很短，一页够用。 */
const CONFIG_READ_LIMIT = 2000

/** 向上探测项目根的层数上限。深层 monorepo 也不会超过这个数。 */
const MAX_UP_LEVELS = 12

/** 判断是不是普通对象。 */
function isPlainObject(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/**
 * 第 depth 层的相对前缀：0 层是 `.`，1 层是 `..`，依此类推。
 * @param depth - 向上层数。
 * @returns 相对路径前缀。
 */
function upPrefix(depth) {
  if (depth === 0) return '.'
  return new Array(depth).fill('..').join('/')
}

/**
 * 拼出某层上的配置相对路径。
 * @param depth - 向上层数。
 * @returns 例如 `../.dsh/skill-policy/config.yml`。
 */
function configPathAt(depth) {
  return upPrefix(depth) + '/' + CONFIG_DIR_NAME + '/' + CONFIG_FILE_NAME
}

/**
 * 一个技能可能所在的候选路径，按优先级从近到远。
 *
 * 与 `skill-filesystem` 的根目录构造同序：项目根的 `.dsh/skills`、`.agents/skills`
 * 先于用户目录。相对路径按会话 cwd 解析，所以先向上逐层探测项目根，再补用户目录。
 * @param name - 技能名。
 * @param depth - 项目根在 cwd 之上几层。
 * @returns 相对路径列表，形如 `../.dsh/skills/foo/SKILL.md`。
 */
function skillCandidates(name, depth) {
  const bases = []
  for (let level = depth; level >= 0; level--) {
    bases.push(upPrefix(level) + '/.dsh/skills', upPrefix(level) + '/.agents/skills')
  }
  const paths = []
  for (const base of bases) paths.push(base + '/' + name + '/SKILL.md', base + '/' + name + '.md')
  return paths
}

/**
 * 找出项目根相对会话 cwd 的深度。
 *
 * 找不到任何 `.git` 时返回 0——与宿主的判据一致（没有 .git 就把 cwd 当项目根）。
 * @param stat - 注入的 `(sessionId, path) => Promise<result>`，即 workspaceFiles.stat。
 * @param sessionId - 目标会话；相对路径按它的 cwd 解析。
 * @returns 项目根在 cwd 之上几层。
 */
async function findRootDepth(stat, sessionId) {
  for (let depth = 0; depth <= MAX_UP_LEVELS; depth++) {
    try {
      const result = await stat(sessionId, upPrefix(depth) + '/.git/HEAD')
      if (result !== undefined && result !== null && result.ok === true) return depth
    } catch {
      // 读不到就继续往上：探测失败不是错误，只是这一层不是项目根。
    }
  }
  return 0
}

/**
 * 读本工作区的策略配置。
 *
 * `workspaceFiles.stat` 只认文件不认目录，所以在每一层上探测的是 `.git/HEAD`。
 * 读不到配置文件（还没配置过）是正常状态，返回 `exists: false` 而不是错误。
 * @param read - 注入的 `(sessionId, path) => Promise<result>`，即 workspaceFiles.read。
 * @param stat - 注入的 `(sessionId, path) => Promise<result>`，即 workspaceFiles.stat。
 * @param sessionId - 目标会话；相对路径按它的 cwd 解析。
 * @returns `{ok: true, snapshot}` 或 `{ok: false, key, detail}`。
 */
async function readPolicySnapshot(read, stat, sessionId) {
  const depth = await findRootDepth(stat, sessionId)
  const relative = configPathAt(depth)
  let result
  try {
    result = await read(sessionId, relative)
  } catch (error) {
    return { ok: false, key: 'error.unreachable', detail: String(error?.message ?? error) }
  }
  if (result === undefined || result === null) return { ok: false, key: 'error.commandFailed' }
  if (result.ok !== true) {
    // not-found 是正常状态：这个工作区还没配置，等同于不启用。
    if (result.error?.code === 'workspace-file/not-found') {
      return { ok: true, snapshot: emptySnapshot(relative, depth) }
    }
    const detail = String(result.error?.message ?? result.error?.code ?? '')
    return { ok: false, key: 'error.unreachable', detail }
  }
  const file = result.value
  const absolute = typeof file.absolutePath === 'string' ? file.absolutePath : relative
  let parsed
  try {
    parsed = parseYaml(file.text)
  } catch (error) {
    // 文件写坏时不能假装没有配置：那会让人以为设置丢了。原文仍给人改文件用。
    const snapshot = emptySnapshot(absolute, depth)
    snapshot.exists = true
    snapshot.text = file.text
    snapshot.error = String(error?.message ?? error)
    return { ok: true, snapshot }
  }
  return {
    ok: true,
    snapshot: {
      file: absolute,
      relative,
      depth,
      root: projectRootOf(absolute),
      exists: true,
      text: file.text,
      config: normalizeConfig(isPlainObject(parsed) ? parsed : {}),
      error: undefined,
    },
  }
}

/**
 * 没有配置文件时的快照。
 * @param file - 用于显示的文件路径。
 * @param depth - 项目根相对 cwd 的深度。
 * @returns 与读取成功同形的快照。
 */
function emptySnapshot(file, depth) {
  return {
    file,
    relative: configPathAt(depth),
    depth,
    root: projectRootOf(file),
    exists: false,
    text: '',
    config: { mode: 'deny', skills: [], diagnose: true, reload: false, reloadLimit: 3, reloadSkills: {} },
    error: undefined,
  }
}

/**
 * 从配置文件的绝对路径反推项目根。
 *
 * 配置文件固定在 `<根>/.dsh/skill-policy/config.yml`，所以砍掉最后三段
 * （`config.yml`、`skill-policy`、`.dsh`）即可。
 * @param file - 配置文件的绝对路径，或相对路径。
 * @returns 项目根的绝对路径，或空串（路径不是绝对路径时）。
 */
function projectRootOf(file) {
  if (typeof file !== 'string' || file === '') return ''
  const normalized = file.replace(/\\/g, '/')
  if (!normalized.startsWith('/') && !/^[A-Za-z]:\//.test(normalized)) return ''
  return normalized.split('/').slice(0, -3).join('/')
}

/**
 * 把解析出来的映射收敛成面板认得的形状。
 *
 * 不在这里报错：非法值由宿主的校验器负责，面板只显示它能显示的部分，免得一个
 * 手写的小错误让整页空白。
 * @param parsed - 解析结果。
 * @returns `{mode, skills, diagnose, reload, reloadLimit, reloadSkills}`。
 */
function normalizeConfig(parsed) {
  const mode = parsed.mode === 'allow' ? 'allow' : 'deny'
  const skills = Array.isArray(parsed.skills)
    ? parsed.skills.filter(item => typeof item === 'string')
    : []
  // reloadLimit 缺省与宿主 BUILTIN_DEFAULTS 一致（3）；面板只接受非负整数，
  // 其余（手写的负数、字符串）退回默认，由真正的校验器去报错。
  const limit = parsed.reloadLimit
  const reloadLimit = Number.isInteger(limit) && limit >= 0 ? limit : 3
  // reloadSkills 只保留“技能名: 布尔”的项；手写坏了的项直接丢弃，由真正的校验器报错。
  const overrides = {}
  const raw = parsed.reloadSkills
  if (raw !== null && typeof raw === 'object' && !Array.isArray(raw)) {
    for (const [name, flag] of Object.entries(raw)) {
      if (typeof flag === 'boolean') overrides[name] = flag
    }
  }
  return { mode, skills, diagnose: parsed.diagnose !== false, reload: parsed.reload === true, reloadLimit, reloadSkills: overrides }
}

/**
 * 按绝对路径落点判断一个技能来自工作区、用户目录还是宿主内置。
 *
 * 判据取自 `skill-filesystem` 的根目录构造：项目根下 `.dsh/skills`、`.agents/skills`
 * 是工作区级；`~/.dsh/skills`、`~/.agents/skills` 是用户级。内置技能由包自己注册
 * （例如 `sandbox-windows-acl` 把资源复制到临时目录），路径落在两者之外。
 * @param skillPath - 技能的指令文件绝对路径（`SkillEntry.path`）。
 * @param roots - 工作区根目录前缀（已由项目根展开）。
 * @returns 来源分类。
 */
function classifyOrigin(skillPath, roots) {
  if (typeof skillPath !== 'string' || skillPath === '') return 'bundled'
  const normalized = skillPath.replace(/\\/g, '/')
  for (const prefix of roots) {
    if (prefix !== '' && normalized.startsWith(prefix)) return 'project'
  }
  // 用户级根目录形如 `<home>/.dsh/skills` 或 `<home>/.agents/skills`。
  if (/\/(?:\.dsh|\.agents)\/(?:agents\/)?skills\//.test(normalized)) return 'user'
  return 'bundled'
}

/**
 * 读这个会话可见的技能目录，并标出每条的来源。
 *
 * @param list - 注入的 `(sessionId) => Promise<result>`，即 remote.skills.list。
 * @param sessionId - 目标会话。
 * @param locate - 可选 `(sessionId, path) => Promise<stat 结果>`；给了就顺便把技能
 *   的绝对路径解析出来，用于判断来源。缺省时不额外发请求。
 * @param projectRoot - 项目根的绝对路径，用于把技能归到工作区。
 * @param depth - 项目根在 cwd 之上几层，用于构造候选路径。
 * @returns `{ok: true, skills}` 或 `{ok: false, detail}`。
 */
async function readSkillCatalog(list, sessionId, locate, projectRoot, depth) {
  let result
  try {
    result = await list(sessionId)
  } catch (error) {
    return { ok: false, detail: String(error?.message ?? error) }
  }
  if (result === undefined || result === null) return { ok: false, detail: 'no result' }
  if (result.ok !== true) {
    return { ok: false, detail: String(result.error?.message ?? result.error?.code ?? '') }
  }
  const skills = Array.isArray(result.value?.skills) ? result.value.skills : []
  const entries = skills
    .filter(entry => isPlainObject(entry) && typeof entry.name === 'string')
    .map(entry => ({
      name: entry.name,
      description: typeof entry.description === 'string' ? entry.description : '',
      modelInvocable: entry.modelInvocable !== false,
      path: typeof entry.path === 'string' ? entry.path : undefined,
    }))

  const roots = []
  if (typeof projectRoot === 'string' && projectRoot !== '') {
    const base = projectRoot.replace(/\\/g, '/').replace(/\/+$/, '')
    for (const name of ['.dsh/skills', '.agents/skills']) roots.push(base + '/' + name)
  }
  const level = typeof depth === 'number' && depth >= 0 ? depth : 0

  // 来源只影响显示：探测失败就按内置处理，不额外报错，免得一条技能毁掉整页。
  if (locate !== undefined) {
    await Promise.all(entries.map(async entry => {
      if (entry.path !== undefined) return
      const found = await locateSkillPath(locate, sessionId, entry.name, level)
      if (found !== undefined) entry.path = found
    }))
  }
  for (const entry of entries) entry.origin = classifyOrigin(entry.path, roots)

  return {
    ok: true,
    skills: entries.sort((left, right) => left.name < right.name ? -1 : left.name > right.name ? 1 : 0),
  }
}

/**
 * 找一个技能指令文件的实际位置。
 *
 * `remote.skills.list` 只对文件系统 provider 的技能给 `path`；内置技能没有，于是
 * 逐个候选根目录 stat 一次。stat 只认文件，所以路径都指向 SKILL.md。
 * @param stat - 注入的 `(sessionId, path) => Promise<stat 结果>`。
 * @param sessionId - 目标会话。
 * @param name - 技能名。
 * @param depth - 项目根在 cwd 之上几层。
 * @returns 绝对路径，或 undefined（宿主内置，磁盘上没有）。
 */
async function locateSkillPath(stat, sessionId, name, depth) {
  for (const candidate of skillCandidates(name, depth)) {
    try {
      const result = await stat(sessionId, candidate)
      if (result !== undefined && result !== null && result.ok === true) return result.value?.absolutePath
    } catch {
      // 探测失败只说明这里没有这个技能，继续看下一个根。
    }
  }
  return undefined
}


/**
 * 名单里写了、但技能目录里没有的名字。
 *
 * 这是面板上的"双向诊断"：名单有、磁盘没有。反过来（磁盘有、名单没写）在 deny
 * 模式下是常态，不该提示。
 * @param listed - 配置文件里的名单。
 * @param catalog - 实际存在的技能名。
 * @returns 找不到的名字。
 */
function missingFromCatalog(listed, catalog) {
  const present = new Set(Array.isArray(catalog) ? catalog : [])
  return (Array.isArray(listed) ? listed : []).filter(name => !present.has(name))
}

/**
 * 技能名是否是合法形状。与宿主的校验规则一致：kebab-case。
 * @param name - 待检查的名字。
 * @returns 合法时为 true。
 */
function isValidSkillName(name) {
  return /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(String(name ?? ''))
}

// ==== src/client/page.js ====
/**
 * 「技能遮蔽」右侧栏页：按工作区编辑本插件的名单。
 *
 * 读走 remote（不产生会话事件），写走斜杠命令（宿主没有写文件的 Remote）。
 * 页面只在会话变化时读一次、只在按钮上写一次：没有轮询也没有自动保存，因为配置
 * 是工作区里的实体文件，用户可能在编辑器里同时改它。
 *
 * 本文件是浏览器半边的源码片段，由 scripts/build-client.mjs 按序内联；
 * React 由构建产物的工厂提供，故此处不写 import。
 */
const { useCallback, useEffect, useRef, useState } = React

/** 命令名；与宿主 src/command.js 注册的名字一致。 */
const COMMAND = '/skill-policy'

/**
 * 渲染这一页。
 * @param props.sessionId - 当前会话 id；缺失时页面只说明要先打开对话。
 * @param props.t - 本命名空间的取值函数。
 * @param props.run - 执行一条斜杠命令的注入回调（只用于写）。
 * @param props.readFile - 读文件的注入回调（只用于读）。
 * @param props.statFile - 查文件元数据的注入回调（只用于找项目根）。
 * @param props.listSkills - 取会话技能目录的注入回调（只用于读）。
 * @returns 页面主体。
 */
function SkillPolicyPage(props) {
  const { sessionId, t, run, readFile, statFile, listSkills } = props
  const [snapshot, setSnapshot] = useState(undefined)
  const [catalog, setCatalog] = useState(undefined)
  const [catalogError, setCatalogError] = useState(undefined)
  const [form, setForm] = useState(() => ({ mode: 'deny', skills: [], diagnose: true, reload: false, reloadLimit: 3, reloadSkills: {} }))
  const [dirty, setDirty] = useState({})
  const [status, setStatus] = useState(undefined)
  const [busy, setBusy] = useState(false)
  const [manual, setManual] = useState('')
  // 自增请求序号：切会话或连点保存时，只有最后一次请求有资格改状态。
  const attempt = useRef(0)

  // 注入的回调与取值函数每次渲染都可能是新身份（宿主每次渲染都重新注入）。把它们
  // 放进缓存依赖会让 effect 每轮重跑——表现为反复重读配置，并把用户刚做的改动清掉。
  // 用 ref 只读最新值，回调的身份就与渲染无关了。
  const latest = useRef({ t, run, readFile, statFile, listSkills })
  latest.current = { t, run, readFile, statFile, listSkills }

  const say = useCallback((kind, key, detail) => {
    const base = copy(latest.current.t, zh, key)
    setStatus({ kind, text: detail === undefined || detail === '' ? base : base + '：' + detail })
  }, [])

  /** 读一次配置与技能目录。 */
  const reload = useCallback(async (session, okKey) => {
    attempt.current += 1
    const ticket = attempt.current
    setBusy(true)
    const { readFile: doRead, statFile: doStat, listSkills: doList, t: translate } = latest.current
    const read = await readPolicySnapshot(doRead, doStat, session)
    if (attempt.current !== ticket) return
    if (!read.ok) {
      setBusy(false)
      say('error', read.key, read.detail)
      return
    }
    // 技能目录读不到不影响编辑名单：退化成只能手输。
    // 顺手把每个技能的落点 stat 出来，好在行末标出「工作区 / 用户 / 内置」。
    const listed = await readSkillCatalog(doList, session, doStat, read.snapshot.root, read.snapshot.depth)
    if (attempt.current !== ticket) return
    setBusy(false)
    setSnapshot(read.snapshot)
    setForm({ ...read.snapshot.config })
    setDirty({})
    if (listed.ok) {
      setCatalog(listed.skills)
      setCatalogError(undefined)
    } else {
      setCatalog(undefined)
      setCatalogError(listed.detail)
    }
    setStatus(okKey === undefined ? undefined : { kind: 'ok', text: copy(translate, zh, okKey) })
  }, [say])

  /**
   * 跑一条写命令。
   *
   * 成功后不用答复里的配置：读通道是另一条来源，统一再读一次，界面只有一条真值。
   * @param session - 目标会话 id。
   * @param line - 完整命令行。
   * @param okKey - 成功后要显示的提示键。
   */
  const invoke = useCallback(async (session, line, okKey) => {
    attempt.current += 1
    const ticket = attempt.current
    setBusy(true)
    let result
    try {
      result = await latest.current.run(session, line)
    } catch (error) {
      if (attempt.current === ticket) {
        setBusy(false)
        say('error', 'error.unreachable', String(error?.message ?? error))
      }
      return
    }
    if (attempt.current !== ticket) return
    const outcome = outcomeOf(result)
    if (!outcome.ok) {
      setBusy(false)
      say('error', outcome.key, outcome.detail)
      return
    }
    await reload(session, okKey)
  }, [reload, say])

  // 换会话就重读：配置按工作区存，两个工作区不是同一份。
  useEffect(() => {
    if (sessionId === undefined) {
      attempt.current += 1
      setBusy(false)
      setSnapshot(undefined)
      setCatalog(undefined)
      setStatus(undefined)
      return
    }
    void reload(sessionId)
  }, [sessionId, reload])

  const setField = useCallback((key, value) => {
    setForm(previous => ({ ...previous, [key]: value }))
    setDirty(previous => previous[key] === true ? previous : { ...previous, [key]: true })
  }, [])

  /** 点一个技能：名单里没有就加，有就删。 */
  const toggleSkill = useCallback((name) => {
    setForm(previous => {
      const present = previous.skills.includes(name)
      return {
        ...previous,
        skills: present ? previous.skills.filter(item => item !== name) : [...previous.skills, name],
      }
    })
    setDirty(previous => ({ ...previous, skills: true }))
  }, [])

  /**
   * 切换某个技能「压缩后是否重载」。
   *
   * 切到与全局 `reload` 相同的值时，删掉这一项而不是写进显式值——配置里只留真正
   * 与全局不同的技能，人读起来一眼能看出哪些是特例。
   */
  const toggleReload = useCallback((name, currentlyOn) => {
    setForm(previous => {
      const overrides = { ...(previous.reloadSkills ?? {}) }
      const next = currentlyOn !== true
      if (next === (previous.reload === true)) delete overrides[name]
      else overrides[name] = next
      return { ...previous, reloadSkills: overrides }
    })
    setDirty(previous => ({ ...previous, reloadSkills: true }))
  }, [])

  const addManual = useCallback(() => {
    const name = manual.trim()
    if (name === '') return
    if (!isValidSkillName(name)) {
      say('error', 'error.badName')
      return
    }
    if (form.skills.includes(name)) {
      say('error', 'error.duplicate')
      return
    }
    setForm(previous => ({ ...previous, skills: [...previous.skills, name] }))
    setDirty(previous => ({ ...previous, skills: true }))
    setManual('')
    setStatus(undefined)
  }, [form.skills, manual, say])

  const save = useCallback(() => {
    if (sessionId === undefined) return
    const keys = Object.keys(dirty).filter(key => dirty[key] === true)
    if (keys.length === 0) {
      setStatus({ kind: 'ok', text: copy(latest.current.t, zh, 'status.unchanged') })
      return
    }
    const payload = {}
    for (const key of keys) payload[key] = form[key]
    let line
    try {
      line = COMMAND + ' set ' + JSON.stringify(payload)
    } catch (error) {
      say('error', 'error.commandFailed', String(error?.message ?? error))
      return
    }
    void invoke(sessionId, line, 'status.saved')
  }, [dirty, form, invoke, say, sessionId])

  const reset = useCallback(() => {
    if (sessionId === undefined) return
    void invoke(sessionId, COMMAND + ' reset', 'status.reset')
  }, [invoke, sessionId])

  const ready = sessionId !== undefined
  const locked = busy || !ready
  const known = new Set((catalog === undefined ? [] : catalog).map(entry => entry.name))
  const chosen = new Set(form.skills)
  const missing = catalog === undefined ? [] : missingFromCatalog(form.skills, known)

  const glyph = React.createElement('svg', {
    viewBox: '0 0 16 16',
    width: '16',
    height: '16',
    fill: 'none',
    stroke: 'currentColor',
    strokeWidth: '1.5',
    strokeLinecap: 'round',
    strokeLinejoin: 'round',
    'aria-hidden': 'true',
  },
    React.createElement('path', { d: 'M2.2 8s2.1-4 5.8-4 5.8 4 5.8 4-2.1 4-5.8 4S2.2 8 2.2 8z' }),
    React.createElement('path', { d: 'M2.2 8 13.8 8' }),
    React.createElement('circle', { cx: '8', cy: '8', r: '1.6', fill: 'currentColor', stroke: 'none' }),
  )

  const head = React.createElement('header', { className: css.head },
    React.createElement('div', { className: css.titleRow },
      React.createElement('span', { className: css.icon }, glyph),
      React.createElement('h2', { className: css.title }, copy(t, zh, 'page.title')),
    ),
    React.createElement('p', { className: css.hint }, copy(t, zh, 'page.hint')),
  )

  const location = snapshot === undefined
    ? null
    : React.createElement('div', { className: css.file },
        React.createElement('p', { className: css.hint }, copy(t, zh, 'file.label')),
        React.createElement('p', { className: css.filePath, 'data-skill-policy-file': 'true' }, snapshot.file),
        React.createElement('p', { className: css.hint },
          copy(t, zh, snapshot.exists ? 'file.exists' : 'file.missing')),
        snapshot.error === undefined
          ? null
          : React.createElement('p', { className: css.fieldHint, 'data-skill-policy-broken': 'true' },
              copy(t, zh, 'config.broken') + ' ' + snapshot.error),
      )

  // 模式选择：两项，用 radio 而不是下拉——只有两个选项时下拉要多一次点击。
  const modeBlock = React.createElement('fieldset', { className: css.fieldset },
    React.createElement('legend', { className: css.label }, copy(t, zh, 'mode.label')),
    ['deny', 'allow'].map(mode => React.createElement('label', {
      key: mode,
      className: css.radioRow,
      'data-skill-policy-mode': mode,
    },
      React.createElement('input', {
        type: 'radio',
        name: 'dsh-sp-mode',
        value: mode,
        checked: form.mode === mode,
        disabled: locked,
        onChange: () => { setField('mode', mode) },
      }),
      React.createElement('span', { className: css.radioLabel }, copy(t, zh, 'mode.' + mode)),
    )),
    React.createElement('p', { className: css.fieldHint }, copy(t, zh, 'mode.hint.' + form.mode)),
    form.mode === 'allow' && form.skills.length === 0
      ? React.createElement('p', { className: css.warn, 'data-skill-policy-emptyallow': 'true' },
          copy(t, zh, 'mode.missing'))
      : null,
  )

  // 技能列表：已选的排前面，其余按目录顺序。已选的一律可点掉，即使目录里没有它
  // （那种名字单独在下面点出来，但也要能在这里删掉）。
  // 顺序固定：不在目录里的名字在前，其余按目录原序。
  //
  // 曾经把"已勾选的"排到最前。后果是点一下列表靠后的技能，它立刻跳到顶部，
  // 下面的条目整体上移，用户看到的是"视野弹回最上面"——要连选几项就得反复找
  // 位置、反复拉滚动条。勾选状态本来就由左侧的勾和右侧的「已遮蔽／可见」表达，
  // 不需要再靠位置表达一遍。
  const ordered = catalog === undefined
    ? form.skills.map(name => ({ name, description: '', modelInvocable: true }))
    : [
        ...form.skills
          .filter(name => !known.has(name))
          .map(name => ({ name, description: '', modelInvocable: true, absent: true })),
        ...catalog,
      ]

  const skillRows = ordered.length === 0
    ? React.createElement('p', { className: css.fieldHint },
        copy(t, zh, catalog === undefined ? 'skills.unavailable' : 'skills.empty'))
    : React.createElement('ul', { className: css.skillList },
        ordered.map(entry => {
          const on = chosen.has(entry.name)
          // 该技能压缩后是否重载：写了覆盖就用覆盖，否则跟随全局开关。
          const override = form.reloadSkills?.[entry.name]
          const reloadOn = typeof override === 'boolean' ? override : form.reload === true
          return React.createElement('li', { key: entry.name, className: css.skillItem },
            React.createElement('button', {
              type: 'button',
              className: css.skillButton + (on ? ' ' + css.skillOn : ''),
              'aria-pressed': on ? 'true' : 'false',
              disabled: locked,
              title: entry.description,
              'data-skill-policy-skill': entry.name,
              'data-on': on ? 'true' : 'false',
              onClick: () => { toggleSkill(entry.name) },
            },
              React.createElement('span', { className: css.skillMark, 'aria-hidden': 'true' }, on ? '\u2713' : ''),
              React.createElement('span', { className: css.skillName }, entry.name),
              // 来源单独一格：内置技能在磁盘上没有工作区文件，只看名字会像幽灵条目。
              React.createElement('span', {
                className: css.skillOrigin,
                title: copy(t, zh, 'skills.originTitle') + copy(t, zh, 'origin.' + (entry.origin ?? 'bundled')),
                'data-skill-policy-origin': entry.origin ?? 'bundled',
              }, copy(t, zh, 'origin.' + (entry.origin ?? 'bundled'))),
              React.createElement('span', { className: css.skillState },
                copy(t, zh, on ? 'skills.hidden' : 'skills.visible')),
            ),
            // 行内的重载开关：只切换"与该技能的默认值相反"的状态，并保持配置干净——
            // 切回与全局相同的值就把这一项删掉，不让 reloadSkills 里堆满无意义的显式值。
            React.createElement('button', {
              type: 'button',
              className: css.skillReload + (reloadOn ? ' ' + css.skillReloadOn : ''),
              role: 'switch',
              'aria-checked': reloadOn ? 'true' : 'false',
              'aria-label': copy(t, zh, 'reload.perSkill') + entry.name,
              title: copy(t, zh, reloadOn ? 'reload.onTitle' : 'reload.offTitle'),
              disabled: locked,
              'data-skill-policy-skill-reload': entry.name,
              'data-on': reloadOn ? 'true' : 'false',
              onClick: () => { toggleReload(entry.name, reloadOn) },
            },
              React.createElement('span', { className: css.skillReloadTrack, 'aria-hidden': 'true' },
                React.createElement('span', { className: css.skillReloadThumb }),
              ),
            ),
          )
        }),
      )

  const missingNote = missing.length === 0
    ? null
    : React.createElement('p', { className: css.warn, 'data-skill-policy-missing': 'true' },
        copy(t, zh, 'skills.listedMissing') + ' ' + missing.join(', '))

  const manualRow = React.createElement('div', { className: css.manualRow },
    React.createElement('input', {
      type: 'text',
      className: css.input,
      value: manual,
      placeholder: copy(t, zh, 'skills.manualPlaceholder'),
      disabled: locked,
      'aria-label': copy(t, zh, 'skills.manual'),
      'data-skill-policy-manual': 'true',
      onChange: event => { setManual(event.target.value) },
      onKeyDown: event => { if (event.key === 'Enter') { event.preventDefault(); addManual() } },
    }),
    React.createElement('button', {
      type: 'button',
      className: css.button,
      disabled: locked || manual.trim() === '',
      onClick: addManual,
      'data-skill-policy-add': 'true',
    }, copy(t, zh, 'skills.add')),
  )

  const skillsBlock = React.createElement('div', { className: css.field },
    React.createElement('div', { className: css.fieldHead },
      React.createElement('span', { className: css.label }, copy(t, zh, 'skills.label')),
      React.createElement('span', { className: css.count },
        copy(t, zh, 'skills.count') + ' ' + form.skills.length + copy(t, zh, 'skills.countUnit')),
    ),
    React.createElement('p', { className: css.fieldHint }, copy(t, zh, 'skills.hint')),
    catalogError === undefined
      ? null
      : React.createElement('p', { className: css.fieldHint, 'data-skill-policy-catalogerror': 'true' },
          copy(t, zh, 'skills.unavailable') + ' ' + catalogError),
    skillRows,
    missingNote,
    React.createElement('p', { className: css.fieldHint }, copy(t, zh, 'skills.manualHint')),
    manualRow,
  )

  const diagnoseBlock = React.createElement('div', { className: css.field },
    React.createElement('button', {
      type: 'button',
      id: 'dsh-sp-diagnose',
      className: css.toggle,
      role: 'switch',
      'aria-checked': form.diagnose === true ? 'true' : 'false',
      disabled: locked,
      'data-skill-policy-diagnose': 'true',
      onClick: () => { setField('diagnose', form.diagnose !== true) },
    },
      React.createElement('span', { className: css.toggleTrack, 'aria-hidden': 'true' },
        React.createElement('span', { className: css.toggleThumb }),
      ),
      React.createElement('span', { className: css.toggleText }, copy(t, zh, 'diagnose.label')),
    ),
    React.createElement('p', { className: css.fieldHint }, copy(t, zh, 'diagnose.hint')),
  )

  // 压缩后重载：开关加一个上限。上限用数字输入而不是滑杆——只有 1~5 这几档有意义，
  // 而超出范围的输入会被服务端校验拒掉，所以这里只做整数与下限过滤。
  const reloadBlock = React.createElement('div', { className: css.field },
    React.createElement('button', {
      type: 'button',
      id: 'dsh-sp-reload',
      className: css.toggle,
      role: 'switch',
      'aria-checked': form.reload === true ? 'true' : 'false',
      disabled: locked,
      'data-skill-policy-reload': 'true',
      onClick: () => { setField('reload', form.reload !== true) },
    },
      React.createElement('span', { className: css.toggleTrack, 'aria-hidden': 'true' },
        React.createElement('span', { className: css.toggleThumb }),
      ),
      React.createElement('span', { className: css.toggleText }, copy(t, zh, 'reload.label')),
    ),
    React.createElement('p', { className: css.fieldHint }, copy(t, zh, 'reload.hint')),
    React.createElement('label', { className: css.inlineField, htmlFor: 'dsh-sp-reload-limit' },
      React.createElement('span', { className: css.inlineLabel }, copy(t, zh, 'reload.limitLabel')),
      React.createElement('input', {
        id: 'dsh-sp-reload-limit',
        className: css.numberInput,
        type: 'number',
        min: 0,
        max: 5,
        step: 1,
        value: String(form.reloadLimit),
        disabled: locked || form.reload !== true,
        'data-skill-policy-reload-limit': 'true',
        onChange: event => {
          const next = Number.parseInt(event.target.value, 10)
          // 空白或非数字时不改状态：让输入框保持用户正在敲的中间态，提交前再校验。
          if (Number.isInteger(next) && next >= 0) setField('reloadLimit', next)
        },
      }),
    ),
  )

  const actions = React.createElement('footer', { className: css.actions },
    React.createElement('button', {
      type: 'button',
      className: css.button,
      disabled: locked,
      'data-skill-policy-reset': 'true',
      onClick: reset,
    }, copy(t, zh, 'action.reset')),
    React.createElement('button', {
      type: 'button',
      className: css.button + ' ' + css.buttonPrimary,
      disabled: locked,
      'data-skill-policy-save': 'true',
      onClick: save,
    }, copy(t, zh, busy ? 'status.saving' : 'action.save')),
  )

  const notice = status === undefined
    ? null
    : React.createElement('p', {
        className: css.status,
        'data-kind': status.kind,
        'data-skill-policy-status': status.kind,
        'aria-live': 'polite',
      }, React.createElement('span', { className: css.statusText }, status.text))

  // 三段式：固定头部、可滚动正文、固定页脚。
  //
  // 面板正文是长列表（二三十个技能），若全部摊在页面里、由页面整体撑高，页脚与状态
  // 提示会被推到可视区之外——用户看不到保存按钮，也看不到保存失败的说明，症状就是
  // "点了保存没反应、重开又回到原样"。所以只让列表区滚动。
  return React.createElement('div', { className: css.page, 'data-skill-policy-page': 'true' },
    head,
    ready ? null : React.createElement('p', { className: css.hint }, copy(t, zh, 'error.noSession')),
    React.createElement('div', { className: css.body },
      location,
      modeBlock,
      skillsBlock,
      diagnoseBlock,
      reloadBlock,
    ),
    actions,
    notice,
  )
}

/**
 * 读一条命令答复的成功／失败。
 *
 * `remote.commands.execute` 在命令没被接纳时返回 undefined，生效时返回执行结果。
 * @param result - 命令通道的返回值。
 * @returns `{ok: true}` 或 `{ok: false, key, detail}`。
 */
function outcomeOf(result) {
  if (result === undefined || result === null) {
    // 命令没被接纳（名字没注册、或这个会话不可达）。这不是成功。
    return { ok: false, key: 'error.commandFailed' }
  }
  if (result.ok !== true) {
    const message = result.error === undefined ? '' : String(result.error.message ?? result.error.code ?? '')
    return { ok: false, key: 'error.unreachable', detail: message }
  }
  // 宿主的 CommandExecution 是 `{ commandId, result: { kind, text } }`：处理器的答复在
  // `result.result` 里，不在 `result` 本身。读错这一层会把每次失败都当成成功，
  // 界面于是静默丢改动——这正是"屏蔽了技能、重开又没屏蔽"的原因。
  const execution = result.value
  if (execution === undefined || execution === null) {
    return { ok: false, key: 'error.commandFailed' }
  }
  const outcome = execution.result
  if (outcome === undefined || outcome === null) {
    return { ok: false, key: 'error.commandFailed' }
  }
  const text = typeof outcome.text === 'string' ? outcome.text : ''
  if (outcome.kind === 'error') {
    return { ok: false, key: 'error.commandFailed', detail: text }
  }
  return { ok: true }
}

// ==== src/client/index.js ====
/**
 * 浏览器半边：把「技能遮蔽」注册成右侧栏的一个 tab 类型，并把正文挂到 keyed 席位。
 *
 * 右侧栏的类型注册是两段式，缺一不可：
 *   1. ctx.sidebarRightTabs.register —— 声明类型本身（id、kind、标题）；
 *   2. ctx.slots.register({ name: 'sidebar.right.pane.tab', key: <类型 id> }) —— 正文。
 * 第二步的 key 是「类型 id」而不是 kind：一个 kind 可能被外部 extension 接管，
 * id 才唯一。两段都放进 ctx.effect，注册就与这个插件的生命周期一致。
 *
 * 通道函数在 apply 的闭包里建一次，不在 inject 里现造：inject 每次渲染都会被调用，
 * 在里面写箭头函数等于每次都给出新的函数身份，页面把它放进了 useEffect 依赖数组，
 * 身份一变就重跑——每渲染一次就重读一遍配置。
 *
 * 本文件是浏览器半边的源码片段，由 scripts/build-client.mjs 按序内联。
 */

/** 类型 id：也是 keyed 席位的分派键，必须等于包名。 */
const TYPE_ID = 'dsh-skill-policy'

/** tab kind：openTab 时用它命名。 */
const TAB_KIND = 'skill-policy'

/**
 * 需要的服务：两个注册表、字典、命令通道（remote + remote.commands）、
 * 技能目录 Remote、文件读取 Remote，以及右侧栏导航控制器。
 */
const inject = [
  'slots', 'locale', 'remote', 'remote.commands', 'remote.skills', 'remote.workspaceFiles',
  'sidebarRight', 'sidebarRightTabs',
]

/**
 * 引导页与菜单行上的字形：一只眼睛，取「可见 / 遮蔽」的意思。
 *
 * 内联 SVG 而不是 require 宿主的图标包：这个插件的运行时只允许 react / react-dom
 * 两个外部模块，其余全部内联。currentColor 让它跟着主题走。
 * @param props.size - 方形边长。
 * @returns 一个眼睛图标。
 */
function SkillPolicyGlyph(props) {
  const size = props !== null && props !== undefined && typeof props.size === 'number' ? props.size : 16
  return React.createElement('svg', {
    viewBox: '0 0 16 16',
    width: size,
    height: size,
    fill: 'none',
    stroke: 'currentColor',
    strokeWidth: '1.5',
    strokeLinecap: 'round',
    strokeLinejoin: 'round',
    'aria-hidden': 'true',
  },
    React.createElement('path', { d: 'M2.2 8s2.1-4 5.8-4 5.8 4 5.8 4-2.1 4-5.8 4S2.2 8 2.2 8z' }),
    React.createElement('circle', { cx: '8', cy: '8', r: '1.8' }),
  )
}

/**
 * 「更多工具」菜单里的一行：点开就是本插件的面板。
 *
 * 这个菜单是宿主的 `sidebar.right.tab.guide.actions` 列表席位。行自己画而不借
 * 宿主的 MenuItemButton：本插件的运行时只允许 react / react-dom。
 * @param props.label - 行文本。
 * @param props.hint - 辅助说明，作为 title 提示。
 * @param props.onSelect - 选中时执行；宿主约定行要先关菜单再动作。
 * @param props.onDismiss - 关闭菜单。
 * @returns 一行菜单项。
 */
function SkillPolicyMoreRow(props) {
  const { label, hint, onSelect, onDismiss } = props
  return React.createElement('button', {
    type: 'button',
    role: 'menuitem',
    className: css.moreRow,
    title: hint,
    'data-skill-policy-more-row': 'true',
    onClick: () => { onDismiss(); onSelect() },
  },
    React.createElement('span', { className: css.moreGlyph, 'aria-hidden': 'true' },
      React.createElement(SkillPolicyGlyph, { size: 14 })),
    React.createElement('span', { className: css.moreLabel }, label),
  )
}

/**
 * 插件主体。
 * @param ctx - 客户端根上下文。
 * @returns {void}
 */
function apply(ctx) {
  const t = ctx.locale.bind(NS)

  // 四条通道在这里建一次，理由见文件头。
  //
  // workspaceFiles 的第一个参数是会话 id：宿主用它查出这个会话的 cwd 作为相对
  // 路径的解析基准，所以每次读都要带上 sessionId。
  const channels = {
    run: (sessionId, line) => ctx.remote.commands.execute(sessionId, line, []),
    // 读路径刻意不走命令通道：它会写会话日志，而每次切会话都要重读一次。
    readFile: (sessionId, path) => ctx.remote.workspaceFiles.read(
      sessionId,
      path,
      { limit: CONFIG_READ_LIMIT },
      new AbortController().signal,
    ),
    statFile: (sessionId, path) => ctx.remote.workspaceFiles.stat(
      sessionId,
      path,
      new AbortController().signal,
    ),
    listSkills: (sessionId) => ctx.remote.skills.list({ sessionId }),
  }

  ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'skill-policy: dictionaries')
  ctx.effect(() => injectStyles(), 'skill-policy: stylesheet')

  // 不注册引导页卡片（guide 字段整个省略）：入口在「更多工具」菜单里，再放一张
  // 卡片就成了两个入口。省略 guide 只让它不上引导页，类型与 tab 照常可用。
  ctx.effect(() => ctx.sidebarRightTabs.register({
    id: TYPE_ID,
    kind: TAB_KIND,
    title: () => t('type.label'),
  }), 'skill-policy: tab type')

  // 这一段是业务面工厂不是服务表；服务表是上面那个 inject。
  ctx.effect(() => ctx.slots.inject('sidebar.right.pane.tab', () => ctx.slots.register({
    name: 'sidebar.right.pane.tab',
    key: TYPE_ID,
    locale: NS,
    inject: () => channels,
  }, SkillPolicyPage)), 'skill-policy: page')

  // 「更多工具」里的一行。slots.inject 等的是那个席位被声明出来——它属于宿主的
  // guide 页，本插件没装或顺序不同都不会报错，声明到了再挂上。
  ctx.effect(() => ctx.slots.inject('sidebar.right.tab.guide.actions', () => ctx.slots.register({
    name: 'sidebar.right.tab.guide.actions',
    id: TYPE_ID,
    locale: NS,
    inject: () => ({
      label: t('more.row'),
      hint: t('more.rowHint'),
      onSelect: () => ctx.sidebarRight.openTab(TAB_KIND),
    }),
  }, SkillPolicyMoreRow)), 'skill-policy: more row')
}

    exports.apply = apply;
    exports.inject = inject;
    return module.exports;
  },
});
