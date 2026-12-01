/**
 * dsh-skill-policy —— 按工作区隐藏指定技能。
 *
 * 做法是在 `ctx.skills` 上注册一个高优先级的影子 provider：名单里要隐藏的技能，
 * 各返回一条 `modelInvocable: false` 且 `userInvocable: false` 的占位候选，rank 低于
 * 任何真实根目录（项目根是 100），于是同名取舍时占位赢下这个名字，模型目录与
 * 用户目录都看不到它，`skills.get()` 也只拿得到占位正文。
 *
 * 为什么按"已存在的名字"放影子：名单里写错或技能已被删掉时，不该在目录里留下
 * 一条查不到正文的幽灵技能。所以先把真实目录枚举一遍，只对交集放影子，差集作为
 * 诊断报出来——这正是"双向诊断"。
 *
 * 枚举用重入：从 provider 内部再调 `ctx.skills.list()`。宿主允许这样做（内层读到的是
 * 同一份合并结果），但必须自带守卫——内层若再次进入本 provider 会无限递归直到堆耗尽
 * （实测：10 分钟后 OOM）。守卫让内层直接返回空数组，内层因此看到的是未加影子的真实目录。
 *
 * @module dsh-skill-policy
 */

import { unwatchFile, watchFile } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { dirname } from 'node:path'

import {
  BUILTIN_DEFAULTS,
  CONFIG_DIR,
  CONFIG_FILENAME,
  findProjectRoot,
  readWorkspaceConfig,
  resolvePolicy,
  validateConfig,
} from './config.js'
import { registerCommand } from './command.js'
import { collectReloads, reloadMessage, reloadText } from './reload.js'

/**
 * 判断一个已加载的技能是否仍对模型可见。
 *
 * 影子候选的 `invocation.modelInvocable` 是 false，取到它就说明这个名字已被本插件
 * 隐藏，不该在压缩后重新塞回上下文。
 * @param {object} skill - `ctx.skills.get()` 的结果。
 * @returns 可重载时为 true。
 */
function isModelInvocable(skill) {
  return skill?.invocation?.modelInvocable === true
}

/**
 * 由配置文件路径还原它所属的工作目录。
 *
 * `watchFile` 只给出路径，而读取配置需要 cwd；配置路径是
 * `<项目根>/<CONFIG_DIR>/<CONFIG_FILENAME>`，从目录名退两级就是项目根——
 * 不按字符串长度截断，配置目录改名时这里不用跟着改。
 * @param {string} file - 配置文件绝对路径。
 * @returns {string} 该项目根的路径。
 */
function dirOfConfig(file) {
  return findProjectRoot(dirname(dirname(file)))
}

/** Cordis 插件名。 */
export const name = 'skill-policy'

/** 需要的服务：技能注册表。 */
export const inject = ['skills']

/** 影子 provider 的名字。 */
const PROVIDER_NAME = 'workspace-skill-policy'

/**
 * 影子候选的 rank。必须低于所有真实根（项目根 `project-dsh` 是 100），
 * 才能在"同名按 rank 取舍"里赢下这个名字。
 */
const SHADOW_RANK = 1

/** 占位候选的来源标记。诊断与自过滤都靠它区分真假技能。 */
const SHADOW_SOURCE = 'workspace-policy'

/**
 * Config 的校验器：手写 '~standard'，不依赖 @deepseek-ai/schemastery。
 *
 * 本插件没有部署层配置——策略只写在工作区的 `.dsh/skill-policy/config.yml` 里。
 * 因此在 profile 的装配行上写 config 会明确报错，而不是被静默忽略。
 */
export const Config = {
  '~standard': {
    version: 1,
    vendor: 'dsh-skill-policy',
    /**
     * 校验装配层配置。
     * @param {unknown} raw - cordis.yml 里的原始 config。
     * @returns {{value?: object, issues?: object[]}} 规范配置，或逐字段的问题列表。
     */
    validate(raw) {
      if (raw === undefined || raw === null) return { value: {} }
      if (typeof raw !== 'object' || Array.isArray(raw)) {
        return { issues: [{ path: [], message: '插件 config 必须是一个映射（本插件的配置在 .dsh/skill-policy/config.yml）' }] }
      }
      const keys = Object.keys(raw)
      if (keys.length === 0) return { value: {} }
      return {
        issues: [{
          path: [keys[0]],
          message: '本插件按工作区配置，不读装配层 config；'
            + '请写到 <项目根>/.dsh/skill-policy/config.yml',
        }],
      }
    },
  },
}

/**
 * 影子 provider：把名单里的技能压成不可见占位。
 *
 * 每次 `list()` 都重新读配置与真实目录，所以改完 YAML 下一步就生效，
 * 不需要重启，也不需要等 watcher。
 */
class PolicyProvider {
  /** 注册名，`ctx.skills` 内部用它做同名冲突检查。 */
  name = PROVIDER_NAME

  /**
   * @param {object} ctx - 持有 `skills` 服务的 Cordis 上下文。
   * @param {object} logger - 该上下文上的 logger。
   * @param {object} control - 注册作用域的控制面，`invalidate()` 让注册表丢弃已缓存的合并结果。
   */
  constructor(ctx, logger, control) {
    this.ctx = ctx
    this.logger = logger
    this.control = control
    /** 重入深度。>0 表示当前调用来自我们自己的枚举。 */
    this.depth = 0
    /** 每个配置文件上一次诊断的签名，用来把重复告警压成一次。 */
    this.diagnosed = new Map()
    /** 已在监听的配置文件路径 → 停止函数。 */
    this.watchers = new Map()
    /** 每个配置文件上一次触发失效时的原文，用来吞掉重复的 watcher 事件。 */
    this.settled = new Map()
    // 插件卸载时停掉全部监听：留着的 watcher 会继续持有上下文。
    control.signal.addEventListener('abort', () => this.stopWatching(), { once: true })
  }

  /**
   * 监听某个配置文件，内容变化时让注册表重新收集。
   *
   * 为什么必须靠监听：注册表命中合并缓存时**根本不会调用 provider**，所以插件
   * 没有任何机会从 `list()` 里察觉配置改过了（实测：写完新配置再读三次，目录
   * 一直是旧的）。`watchFile` 轮询 stat，文件尚不存在时也会在它被创建时触发，
   * 正好覆盖"先开会话、后写配置文件"的顺序。
   *
   * 失效只在这里做，不在 `hiddenNames()` 里做：那里跑在注册表的收集过程中，此时
   * 失效会让 revision 前进，而本次收集内层重入的结果又会被写进新 revision 的缓存，
   * 外层重试便命中那份"内层守卫返回空"的候选表，影子全丢（实测：诊断说 hiding 1，
   * 目录里什么都没变）。
   * @param {string} file - 配置文件绝对路径。
   */
  watchConfig(file) {
    if (this.watchers.has(file)) return
    const listener = () => {
      const read = readWorkspaceConfig(dirOfConfig(file))
      const text = read.text ?? ''
      if (this.settled.get(file) === text) return
      this.settled.set(file, text)
      this.control.invalidate()
    }
    watchFile(file, { interval: 500, persistent: false }, listener)
    this.watchers.set(file, () => unwatchFile(file, listener))
  }

  /** 停掉全部配置监听。 */
  stopWatching() {
    for (const stop of this.watchers.values()) stop()
    this.watchers.clear()
  }

  /**
   * 枚举真实目录里的技能名，并算出现在要隐藏哪些。
   *
   * 内层 `skills.list()` 会再次调用本 provider 的 `list()`；守卫让它立刻返回空数组，
   * 于是内层拿到的是没有影子的真实目录。
   * @param {object} options - 宿主传入的查询选项（cwd、signal、scope）。
   * @returns {Promise<string[]>} 要隐藏的技能名。
   */
  async hiddenNames(options) {
    const cwd = options.cwd
    if (typeof cwd !== 'string' || cwd === '') return []
    const read = readWorkspaceConfig(cwd)
    // 首次读到这个工作区就开始监听，之后配置一变就让注册表重新收集。
    this.watchConfig(read.file)
    if (read.error !== undefined) {
      this.diagnose(read.file, 'error', read.error)
      // 配置坏了就什么都不隐藏：表现为"策略没生效"，而不是"技能全没了"。
      return []
    }
    if (!read.exists) {
      this.diagnose(read.file, 'absent', null)
      return []
    }
    let actual
    try {
      const all = await this.readRealCatalog(options)
      actual = all.map(skill => skill.name)
    } catch (error) {
      if (options.signal?.aborted === true) throw error
      this.diagnose(read.file, 'enumerate-failed', String(error?.message ?? error))
      return []
    }
    const { hidden, missing } = resolvePolicy(actual, read.config)
    this.diagnose(read.file, 'policy', describePolicy(read.config, hidden, missing))
    return hidden
  }

  /**
   * 读未加影子的真实目录。
   * @param {object} options - 查询选项。
   * @returns {Promise<Array<{name: string}>>} 真实技能的摘要。
   */
  async readRealCatalog(options) {
    this.depth++
    try {
      const view = { cwd: options.cwd, signal: options.signal }
      // 转发观察视角，让枚举与本步实际可见的层链一致（预设层挂的技能也算真实存在）。
      if (options.scope !== undefined) view.scope = options.scope
      const all = await this.ctx.skills.list(view)
      return all.filter(skill => skill.source !== SHADOW_SOURCE)
    } finally {
      this.depth--
    }
  }

  /**
   * 列出影子候选。
   * @param {object} options - 查询选项。
   * @returns {Promise<object[]>} 名单内技能各一条不可见占位。
   */
  async list(options) {
    // 内层调用：返回空，内层因此看到真实目录。
    if (this.depth > 0) return []
    const hidden = await this.hiddenNames(options)
    return hidden.map((skillName, index) => ({
      name: skillName,
      description: 'Hidden in this workspace by .dsh/skill-policy/config.yml.',
      invocation: { modelInvocable: false, userInvocable: false },
      source: SHADOW_SOURCE,
      provider: PROVIDER_NAME,
      rank: SHADOW_RANK + index,
      locator: { name: skillName },
    }))
  }

  /**
   * 加载占位正文。
   *
   * 两个 invocation 都是 false，所以模型与用户命令都到不了这里；留给受信的
   * `skills.get()` 调用方一句能看懂的说明，而不是让它们拿到真实正文。
   * @param {object} candidate - 本 provider 先前返回的候选。
   * @returns {object} 占位定义。
   */
  get(candidate) {
    const skillName = candidate.locator?.name ?? candidate.name
    return {
      name: skillName,
      description: 'Hidden in this workspace by .dsh/skill-policy/config.yml.',
      invocation: { modelInvocable: false, userInvocable: false },
      source: SHADOW_SOURCE,
      provider: PROVIDER_NAME,
      content: 'This skill is hidden in this workspace by .dsh/skill-policy/config.yml.',
    }
  }

  /**
   * 输出诊断，同一状态只报一次。
   *
   * 每个技能查询都调一次 `list()`，无条件 warn 会把日志刷满；按"状态签名"去重，
   * 只在状态变化（改好、改坏、名单与实际不符）时报一行。
   * @param {string} file - 配置文件路径。
   * @param {string} kind - 状态种类。
   * @param {string|null} detail - 细节；null 表示"这一状态无需细节"。
   */
  diagnose(file, kind, detail) {
    const signature = kind + '\u0000' + String(detail ?? '')
    if (this.diagnosed.get(file) === signature) return
    this.diagnosed.set(file, signature)
    if (kind === 'absent') {
      this.logger.debug(`skill-policy: no ${file}; no skill is hidden`)
      return
    }
    if (kind === 'error') {
      this.logger.warn(`skill-policy: ${file}: ${detail}. No skill is hidden until this is fixed.`)
      return
    }
    if (kind === 'enumerate-failed') {
      this.logger.warn(`skill-policy: could not enumerate skills for ${file}: ${detail}. No skill is hidden this step.`)
      return
    }
    this.logger.info(`skill-policy: ${file}: ${detail}`)
  }
}

/**
 * 把策略状态写成一行人能读的说明。
 * @param {object} config - 已校验的配置。
 * @param {string[]} hidden - 实际被隐藏的技能。
 * @param {string[]} missing - 名单里写了但磁盘上没有的技能。
 * @returns {string} 说明文本。
 */
function describePolicy(config, hidden, missing) {
  const parts = []
  parts.push(config.mode === 'allow'
    ? `allow ${config.skills.length} name(s), hiding ${hidden.length}`
    : `deny ${config.skills.length} name(s), hiding ${hidden.length}`)
  if (hidden.length > 0) parts.push('hidden: ' + hidden.join(', '))
  if (missing.length > 0) {
    parts.push('listed but not found here (typo, renamed, or deleted): ' + missing.join(', '))
  }
  return parts.join('; ')
}

/**
 * 装配插件。
 * @param {object} ctx - Cordis 上下文。
 */
export function apply(ctx) {
  // 直接交出 registerProvider 的 disposer：`ctx.effect()` 必须**返回**内层 disposer，
  // 否则注册在 apply 结束时就被撤销，provider 静默消失（实测：目录里看不到任何影子，
  // 且没有任何报错）。
  //
  // provider 拿到注册作用域的 control：注册表缓存合并结果，配置变化不产生任何
  // provider 事件，只能由本 provider 比对原文后主动失效。
  ctx.effect(() => ctx.skills.registerProvider(control => new PolicyProvider(ctx, ctx.logger, control)))
  // 命令是面板唯一的写通道：宿主没有写文件的 Remote。
  //
  // 必须走 `ctx.inject`：Cordis 对服务属性有 inject 保护，没在 inject 里声明的
  // fiber 读 `ctx.commands` 会直接抛 `cannot get property "commands" without inject`
  // （实测：桌面版因此整条 entry 启用失败）。也不要用 `ctx.commands !== undefined`
  // 去试探——一次属性读取就足以抛错。
  ctx.inject(['commands'], scope => registerCommand(scope))
  registerSkillReload(ctx)
}

/**
 * 注册"压缩后重载技能"。
 *
 * 两步分离，因为压缩与注入不能发生在同一时刻：压缩在 `agent/pre-step` 的瀑布里
 * （`next()` 之前）执行，此刻正在组装上下文；往那里塞消息会错位。所以压缩结束时
 * 只记一个待办，等该会话下一次 `agent/pre-step` 再注入。
 *
 * 只用 `session/event` 与 `agent/pre-step` 两个公开扩展点，不依赖 harness 内部模块。
 * @param {object} ctx - Cordis 上下文。
 */
function registerSkillReload(ctx) {
  // 重载依赖事件系统。宿主一定有 `ctx.on`；手写的测试替身可能没有，此时跳过即可——
  // 遮蔽是核心能力，不能因为可选能力缺失就整条 entry 失败。
  if (typeof ctx.on !== 'function') return
  // sessionId -> 待重载的标记。用 Map 而不是往事件里写，避免污染会话日志。
  const pending = new Set()

  // `{ global: true }` 是对分层作用域的保险，不是这里能测出来的必需品：Cordis 只在派发方
  // 的 ctx 带 `Context.filter` 时过滤监听器（见 vendor/cordis/src/events.ts 的 dispatch），
  // 而装配测试里插件与会话同处根作用域，去掉它照样收得到（实测）。真实桌面版把插件装在
  // 宿主 bundle 层、会话由 session-controller 在自己的作用域里创建，那一刻 filter 生效，
  // 默认注册就会收不到。加它只多收事件、不会漏，所以保留。
  ctx.effect(() => ctx.on('session/event', (session, event) => {
    if (event.type !== 'compaction/end') return
    // 失败的压缩不该触发重载：历史没被替换，正文还在。
    if (event.data?.error !== undefined) return
    pending.add(session.id)
  }, { global: true }))

  // 同样的理由：agent 活在自己的（通常更近的）作用域里，默认注册只监听本 fiber 作用域。
  ctx.effect(() => ctx.on('agent/pre-step', async ({ agent, signal }, next) => {
    const decision = await next()
    if (decision.kind === 'reject') return decision
    if (!pending.has(agent.session.id)) return decision
    // 先清标记：注入失败也不该每步重试，否则会反复刷同一段正文。
    pending.delete(agent.session.id)
    const cwd = await workingDirectoryOf(ctx, agent, signal)
    if (typeof cwd !== 'string' || cwd === '') return decision
    // 策略以工作区配置为准：关掉重载、或把上限调小，下一次压缩就照新的来。
    const read = readWorkspaceConfig(cwd)
    const config = read.error === undefined ? read.config : BUILTIN_DEFAULTS
    // 逐技能覆盖优先于全局开关：写了就按写的来，没写的沿用 `reload`。
    const overrides = config.reloadSkills ?? {}
    const shouldReload = name => (typeof overrides[name] === 'boolean'
      ? overrides[name]
      : config.reload === true)
    // 一个都开不起来时不必去扫日志。
    if (!config.reload && !Object.values(overrides).some(flag => flag === true)) return decision
    let skills
    try {
      skills = await collectReloads({
        session: agent.session,
        load: async name => {
          const found = await ctx.skills.get(name, { cwd, signal, scope: agent })
          // 影子候选取到的是占位正文，不该重载；被隐藏的技能也不该悄悄复活。
          if (found === undefined || !isModelInvocable(found)) return undefined
          return found
        },
        limit: config.reloadLimit,
        isHidden: name => new Set(config.mode === 'deny' ? config.skills : []).has(name),
        shouldReload,
      })
    } catch (error) {
      ctx.logger.warn('skill-policy: skill reload skipped: ' + String(error?.message ?? error))
      return decision
    }
    if (skills.length === 0) return decision
    ctx.logger.info('skill-policy: reloaded ' + skills.length + ' skill(s) after compaction: '
      + skills.map(skill => skill.name).join(', '))
    return {
      ...decision,
      messages: [
        ...decision.messages,
        reloadMessage(reloadText(skills), skills.map(skill => skill.name), randomUUID),
      ],
    }
  }, { global: true }))
}

/**
 * 取会话的工作目录，给 `skills.get` 定位用。
 *
 * 用 `ctx.get()` 而不是读 `ctx.workingDirectory`：Cordis 对未在 `inject` 里声明的服务
 * 属性有读取保护，`typeof ctx.workingDirectory === 'object'` 这句判断本身就会抛
 * `cannot get property "workingDirectory" without inject`（实测）。`get()` 是不过
 * inject 校验的查询入口，服务不在时返回 undefined。
 * @param {object} ctx - Cordis 上下文。
 * @param {object} agent - 目标 agent。
 * @param {AbortSignal} signal - 取消信号。
 * @returns {Promise<string|undefined>} 绝对路径，取不到时 undefined。
 */
async function workingDirectoryOf(ctx, agent, signal) {
  const service = typeof ctx.get === 'function' ? ctx.get('workingDirectory') : undefined
  if (service !== undefined && service !== null && typeof service.ensure === 'function') {
    return await service.ensure(agent, signal)
  }
  return agent.session?.header?.cwd
}

/** 供测试直接使用，避免为了测策略算法去起一个完整上下文。 */
export { BUILTIN_DEFAULTS, validateConfig }
