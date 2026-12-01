/**
 * 配置：默认值、校验、按工作区读取 YAML。
 *
 * 只认工作区一层：`<项目根>/.dsh/skill-policy/config.yml`，每个工作区一份，
 * 同一项目下的所有会话共用。没有工作区级文件就是"不启用"——不写配置不改变
 * 任何现有行为，这是黑名单语义的自然结果。
 *
 * cordis 只要求 Config['~standard'].validate(raw) 同步返回 { value } 或 { issues }。
 *
 * @module dsh-skill-policy/config
 */

import { existsSync, readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { parseYaml, YamlError } from './yaml.js'

/** 配置文件在工作区里的相对目录。 */
export const CONFIG_DIR = '.dsh/skill-policy'

/** 配置文件名。 */
export const CONFIG_FILENAME = 'config.yml'

/** 策略模式。 */
export const MODES = ['deny', 'allow']

/** 允许的配置键，按写入顺序。 */
export const KEY_ORDER = ['mode', 'skills', 'diagnose', 'reload', 'reloadSkills', 'reloadLimit']

/**
 * 每次压缩后重载技能数的默认上限。
 *
 * 单独导出而不是内联进 {@link BUILTIN_DEFAULTS}：重载模块在没有配置上下文时
 * （比如直接调用 `collectReloads`）也要用同一个数，两处各写一个会悄悄分叉。
 */
export const DEFAULT_RELOAD_LIMIT = 3

/** 默认配置。 */
export const BUILTIN_DEFAULTS = {
  /** deny 列出要隐藏的技能；allow 列出唯一要保留的技能。 */
  mode: 'deny',
  /** 技能名（kebab-case）。 */
  skills: [],
  /** 是否把名单与实际目录的差异写进日志。 */
  diagnose: true,
  /** 压缩把技能正文压掉之后，是否自动重新加载。默认关闭：重载要花 token，由用户显式打开。 */
  reload: false,
  /**
   * 逐个技能覆盖 {@link reload}，只写要覆盖的那些。
   *
   * 键是技能名，值是布尔；没写到的技能沿用 `reload`。空数组是"一项都没写"的
   * 默认形态（`reloadSkills:` 单独一行就是这么解析的），校验时按空映射处理。
   */
  reloadSkills: {},
  /** 每次压缩后最多重载几个技能；太多会把压缩省下的 token 又还回去。 */
  reloadLimit: DEFAULT_RELOAD_LIMIT,
}

/**
 * 造一条 issue。
 * @param {string[]} path - 出错位置。
 * @param {string} message - 可直接呈现给人的说明。
 * @returns {{path: string[], message: string}} 该 issue。
 */
function issue(path, message) {
  return { path, message }
}

/**
 * 判断一个值是否为普通对象。
 * @param {unknown} value - 待判断的值。
 * @returns {boolean} 是普通对象时为 true。
 */
function isPlainObject(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/**
 * 校验配置并填入默认值。
 * @param {unknown} raw - 原始配置。
 * @returns {{ok: true, value: object} | {ok: false, issues: {path: string[], message: string}[]}} 校验结果。
 */
export function validateConfig(raw) {
  if (raw === undefined || raw === null) return { ok: true, value: { ...BUILTIN_DEFAULTS } }
  if (!isPlainObject(raw)) {
    return { ok: false, issues: [issue([], '配置必须是一个映射')] }
  }
  const issues = []
  for (const key of Object.keys(raw)) {
    if (!Object.hasOwn(BUILTIN_DEFAULTS, key)) {
      issues.push(issue([key], '未知的配置键 "' + key + '"；允许的是 ' + KEY_ORDER.join(' / ')))
    }
  }
  const value = { ...BUILTIN_DEFAULTS, ...raw }
  // `reloadSkills` 默认是对象，浅拷贝会让它和 BUILTIN_DEFAULTS 共享同一个引用；
  // 复制一份，任何改写都留在本份配置里。
  if (!Array.isArray(value.reloadSkills) && value.reloadSkills !== null
    && typeof value.reloadSkills === 'object') {
    value.reloadSkills = { ...value.reloadSkills }
  }
  if (!MODES.includes(value.mode)) {
    issues.push(issue(['mode'], '"mode" 必须是 deny 或 allow，得到 ' + JSON.stringify(value.mode)))
  }
  if (!Array.isArray(value.skills)) {
    issues.push(issue(['skills'], '"skills" 必须是列表'))
  } else {
    for (const [index, name] of value.skills.entries()) {
      if (typeof name !== 'string') {
        issues.push(issue(['skills', String(index)], '技能名必须是字符串，得到 ' + JSON.stringify(name)))
        continue
      }
      if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(name)) {
        issues.push(issue(['skills', String(index)], '技能名必须是 kebab-case：' + JSON.stringify(name)))
      }
    }
    const seen = new Set()
    for (const name of value.skills) {
      if (typeof name !== 'string') continue
      if (seen.has(name)) issues.push(issue(['skills'], '技能名重复：' + name))
      seen.add(name)
    }
  }
  if (typeof value.diagnose !== 'boolean') {
    issues.push(issue(['diagnose'], '"diagnose" 必须是 true 或 false'))
  }
  if (typeof value.reload !== 'boolean') {
    issues.push(issue(['reload'], '"reload" 必须是 true 或 false'))
  }
  // `reloadSkills` 允许空数组：`reloadSkills:` 单独一行解析出来就是 `[]`，
  // 它的意思是"一项覆盖都没写"，不是错误。
  const overrides = Array.isArray(value.reloadSkills) && value.reloadSkills.length === 0
    ? {}
    : value.reloadSkills
  if (overrides === null || typeof overrides !== 'object' || Array.isArray(overrides)) {
    issues.push(issue(['reloadSkills'], '"reloadSkills" 必须是“技能名: true/false”的映射'))
  } else {
    for (const [name, flag] of Object.entries(overrides)) {
      if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(name)) {
        issues.push(issue(['reloadSkills', name], '技能名必须是 kebab-case：' + JSON.stringify(name)))
      }
      if (typeof flag !== 'boolean') {
        issues.push(issue(['reloadSkills', name], '取值必须是 true 或 false，得到 ' + JSON.stringify(flag)))
      }
    }
    value.reloadSkills = overrides
  }
  if (!Number.isInteger(value.reloadLimit) || value.reloadLimit < 0) {
    issues.push(issue(['reloadLimit'], '"reloadLimit" 必须是不小于 0 的整数'))
  }
  return issues.length > 0 ? { ok: false, issues } : { ok: true, value }
}

/**
 * 找项目根：最近的含 `.git` 的祖先目录；没有就用 cwd。
 *
 * 与 skill-filesystem 的判据一致，这样"项目根"只有一处含义——配置文件和
 * 技能根都挂在同一个目录上，人不用记两套规则。
 * @param {string} cwd - 会话工作目录。
 * @returns {string} 项目根绝对路径。
 */
export function findProjectRoot(cwd) {
  const start = resolve(cwd)
  let current = start
  while (true) {
    if (existsSync(join(current, '.git'))) return current
    const parent = dirname(current)
    if (parent === current) return start
    current = parent
  }
}

/**
 * 本工作区的配置文件路径。
 * @param {string} cwd - 会话工作目录。
 * @returns {string} 文件绝对路径。
 */
export function configPathFor(cwd) {
  return join(findProjectRoot(cwd), CONFIG_DIR, CONFIG_FILENAME)
}

/**
 * 上一次解析结果的记忆：原文 → 结果。
 *
 * 按原文比对而不是按 mtime：Windows 的时间戳精度约 15 ms，同一毫秒内两次
 * 等长写入会拿到相同的 mtime + size。配置文件很小，整读一次便宜。
 */
const configMemo = new Map()

/** 记忆条目上限。 */
const MEMO_LIMIT = 32

/**
 * 读工作区配置。
 *
 * 任何失败都不抛：一个写坏的配置文件不该让插件装载失败，但也不能假装它是
 * 好的——调用方要把 error 呈现出来，并且此时按"未配置"处理（不隐藏任何技能），
 * 让坏配置表现为"策略没生效"，而不是"技能全没了"。
 * @param {string} cwd - 会话工作目录。
 * @returns {{config: object, exists: boolean, file: string, text?: string, error?: string}} 读取结果；
 *   `text` 是文件原文，供调用方比对变化（注册表缓存合并结果，原文是唯一可靠的变化信号）。
 */
export function readWorkspaceConfig(cwd) {
  const file = configPathFor(cwd)
  let text
  try {
    text = readFileSync(file, 'utf8')
  } catch (error) {
    if (error?.code === 'ENOENT') return { config: { ...BUILTIN_DEFAULTS }, exists: false, file }
    return {
      config: { ...BUILTIN_DEFAULTS }, exists: true, file,
      error: '读不了配置文件：' + String(error?.message ?? error),
    }
  }

  const hit = configMemo.get(file)
  if (hit !== undefined && hit.text === text) return { ...hit.result, exists: true, file, text }

  let parsed
  try {
    parsed = parseYaml(text)
  } catch (error) {
    const detail = error instanceof YamlError ? error.message : String(error?.message ?? error)
    return { config: { ...BUILTIN_DEFAULTS }, exists: true, file, text, error: 'YAML 解析失败：' + detail }
  }
  const checked = validateConfig(parsed)
  if (!checked.ok) {
    const detail = checked.issues.map(entry => entry.message).join('；')
    return { config: { ...BUILTIN_DEFAULTS }, exists: true, file, text, error: '配置有一项不合法：' + detail }
  }
  const result = { config: checked.value }
  if (configMemo.size >= MEMO_LIMIT) configMemo.delete(configMemo.keys().next().value)
  configMemo.set(file, { text, result })
  return { ...result, exists: true, file, text }
}

/**
 * 算出要隐藏哪些技能，以及名单与磁盘的差异。
 *
 * 只在"实际存在的技能"里取隐藏目标：名单里写了一个磁盘上不存在的名字时，
 * 不生成影子条目（否则目录里会多出一条查不到正文的幽灵技能），而是作为
 * 诊断返回给调用方。
 * @param {string[]} actual - 当前工作区实际可见的技能名。
 * @param {object} config - 已校验的配置。
 * @returns {{hidden: string[], missing: string[]}} 要隐藏的名字，与名单里找不到的名字。
 */
export function resolvePolicy(actual, config) {
  const names = new Set(actual)
  const listed = config.skills
  if (config.mode === 'allow') {
    const allowed = new Set(listed)
    return {
      hidden: actual.filter(name => !allowed.has(name)),
      missing: listed.filter(name => !names.has(name)),
    }
  }
  const denied = new Set(listed)
  return {
    hidden: actual.filter(name => denied.has(name)),
    missing: listed.filter(name => !names.has(name)),
  }
}
