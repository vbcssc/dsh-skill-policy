/**
 * 斜杠命令：读取与改写本工作区的策略配置。
 *
 * 为什么面板要绕这条通道写：宿主没有可用的写文件 Remote（`workspaceFiles` 只有
 * read/readBytes/stat/list/changes），外仓插件也不能注册自定义 Remote（要仓库内的
 * typert 生成器）。所以保存必须走命令。
 *
 * 为什么读尽量不走它：宿主规定每个被接纳的命令都追加 `command/run` + `command/done`
 * 到接收方会话日志。面板每切一次会话就要重读配置，走命令会在每个会话里各留一行
 * 记录。因此面板的读走 `remote.workspaceFiles.read`，本命令的 `show` 只是给人用的。
 *
 * @module dsh-skill-policy/command
 */

import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'

import {
  BUILTIN_DEFAULTS,
  CONFIG_DIR,
  CONFIG_FILENAME,
  KEY_ORDER,
  configPathFor,
  findProjectRoot,
  readWorkspaceConfig,
  resolvePolicy,
  validateConfig,
} from './config.js'
import { leadingComment, parseYaml, stringifyYaml } from './yaml.js'

/** 命令名，与右侧栏面板约定。 */
export const COMMAND_NAME = 'skill-policy'

/** 参数不对时的提示。 */
const USAGE = '用法：/skill-policy show | set <json> | reset'

/**
 * 认得的键：直接取配置层的 {@link KEY_ORDER}，不在这里另抄一份。
 *
 * 抄一份的代价是真实的：加 `reload` 系列键时这里没跟上，`set` 会把合法键判成
 * "不认识的键" 而整条拒绝——面板保存跟着失败，且报错文本还列出旧键名。
 */

/**
 * 把一份配置在"生效"层面的结果算出来，供 show 与面板共用。
 *
 * 这里刻意不枚举真实技能：命令跑在宿主侧，重入注册表枚举会与 provider 的枚举
 * 互相搅在一起。哪些名字在磁盘上不存在，改由插件自己的日志诊断给出；这里只说
 * 名单本身与它要求隐藏的数量。
 * @param {object} config - 已校验的配置。
 * @returns {object} 可直接 JSON 化的状态。
 */
function describeConfig(config) {
  // 按 KEY_ORDER 复制，而不是手写三个键：加新键时这里不用跟着改，也不会漏。
  const shown = {}
  for (const key of KEY_ORDER) {
    shown[key] = Array.isArray(config[key]) ? [...config[key]] : config[key]
  }
  return {
    config: shown,
    /** 名单里写了但磁盘上有没有，见插件日志的 "listed but not found here"。 */
    mode: config.mode,
  }
}

/**
 * 处理一条 `/skill-policy ...` 调用。
 * @param {object} invocation - 宿主传入的调用描述；`agent.session.header.cwd` 是本会话工作目录。
 * @param {string} rawInput - 斜杠后面的原文。
 * @returns {Promise<{kind: string, text: string}>} 命令答复。
 */
export async function handleCommand(invocation, rawInput) {
  const workspace = invocation?.agent?.session?.header?.cwd
  const cwd = typeof workspace === 'string' && workspace !== '' ? workspace : undefined
  if (cwd === undefined) {
    return { kind: 'error', text: '这个会话还没有工作目录，无法定位工作区里的配置文件。' }
  }
  const raw = typeof rawInput === 'string' ? rawInput.trim() : ''
  const parts = raw === '' ? ['show'] : raw.split(/\s+/)
  const action = parts[0]

  if (action === 'show') {
    const read = readWorkspaceConfig(cwd)
    return {
      kind: 'success',
      text: JSON.stringify({
        file: read.file,
        exists: read.exists,
        error: read.error,
        ...describeConfig(read.config),
        defaults: BUILTIN_DEFAULTS,
      }),
    }
  }

  if (action === 'reset') {
    const file = configPathFor(cwd)
    try {
      // 删文件而不是写一份"全默认"的：没有文件就是"不启用"，与从未配置过等价。
      rmSync(file, { force: true })
    } catch (error) {
      return { kind: 'error', text: '删不掉配置文件：' + String(error?.message ?? error) }
    }
    return {
      kind: 'success',
      text: JSON.stringify({
        file,
        exists: false,
        ...describeConfig(BUILTIN_DEFAULTS),
        defaults: BUILTIN_DEFAULTS,
      }),
    }
  }

  if (action === 'set') {
    const payload = parts.slice(1).join(' ')
    if (payload === '') {
      return { kind: 'error', text: '缺少 JSON 参数。' + USAGE }
    }
    let parsed
    try {
      parsed = JSON.parse(payload)
    } catch (error) {
      return { kind: 'error', text: '参数不是合法 JSON：' + String(error?.message ?? error) }
    }
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
      return { kind: 'error', text: '参数必须是一个对象，例如 {"mode":"deny","skills":["a"]}。' }
    }
    const unknown = Object.keys(parsed).filter(key => !KEY_ORDER.includes(key))
    if (unknown.length > 0) {
      return { kind: 'error', text: '不认识的键：' + unknown.join(', ') + '。允许的是 ' + KEY_ORDER.join(' / ') + '。' }
    }
    // 只合并给出的键：面板只提交改过的字段，其余保持文件里原样。
    const current = readWorkspaceConfig(cwd)
    const merged = { ...current.config, ...parsed }
    const checked = validateConfig(merged)
    if (!checked.ok) {
      return { kind: 'error', text: checked.issues.map(entry => entry.message).join('；') }
    }
    const file = configPathFor(cwd)
    try {
      mkdirSync(dirname(file), { recursive: true })
      // 保留文件开头原来的注释块；用户写的说明不该被一次保存抹掉。
      const existing = current.exists && current.text !== undefined ? leadingComment(current.text) : ''
      writeFileSync(file, stringifyYaml(checked.value, { comment: existing }), 'utf8')
    } catch (error) {
      return { kind: 'error', text: '写不进配置文件：' + String(error?.message ?? error) }
    }
    return {
      kind: 'success',
      text: JSON.stringify({
        file,
        exists: true,
        ...describeConfig(checked.value),
        defaults: BUILTIN_DEFAULTS,
      }),
    }
  }

  return { kind: 'error', text: '不认识的子命令 "' + action + '"。' + USAGE }
}

/**
 * 注册命令。
 * @param {object} ctx - Cordis 上下文，需已声明 `commands` 依赖。
 * @returns {void}
 */
export function registerCommand(ctx) {
  ctx.effect(() => ctx.commands.register({
    name: COMMAND_NAME,
    description: '查看或修改本工作区的技能遮蔽策略（右侧栏面板用的就是这条通道）',
    handler: invocation => handleCommand(invocation, invocation?.rawInput),
  }))
}

/**
 * 估算某个工作区当前"要隐藏几个技能"，供插件日志与面板对照。
 *
 * 传入的是配置与"这个工作区里实际存在的名字"，由调用方提供——函数本身不枚举。
 * @param {string[]} actual - 实际存在的技能名。
 * @param {object} config - 已校验的配置。
 * @returns {{hidden: string[], missing: string[]}} 与 provider 用的同一套判定。
 */
export function summarize(actual, config) {
  return resolvePolicy(actual, config)
}

/** 供测试与面板构建共用：配置文件在给定工作区里的绝对路径。 */
export { configPathFor, findProjectRoot, CONFIG_DIR, CONFIG_FILENAME }

/** 读一份配置原文（面板构建产物里也内联同一份解析器）。 */
export { parseYaml }
