/**
 * 集成测试：把插件挂到真实 `ctx.skills` 上，验证隐藏效果与诊断。
 *
 * 用一个最小 provider 提供"真实技能"，完全照 skill-filesystem 的形状（同名按
 * rank 取舍、rank 100 起），这样测的是注册表本身的取舍规则，而不是替身的巧合。
 * 不 import skill-filesystem：它在 link 安装的 profile 里可能解析不到，测试也不该依赖它。
 */
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, test } from 'node:test'
import { apply, Config, name as pluginName, inject } from '../src/index.js'

const roots = []
after(() => {
  for (const dir of roots) rmSync(dir, { recursive: true, force: true })
})

/** 建一个临时项目目录（带 .git），返回路径。 */
function tempProject() {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-skill-policy-it-'))
  roots.push(dir)
  mkdirSync(join(dir, '.git'), { recursive: true })
  return dir
}

/** 写一份工作区配置。 */
function writeConfig(project, text) {
  const dir = join(project, '.dsh', 'skill-policy')
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, 'config.yml'), text)
}

/** 记录调用过的日志行，便于断言诊断。 */
function createLogger() {
  const lines = []
  return {
    lines,
    debug: message => lines.push({ level: 'debug', message }),
    info: message => lines.push({ level: 'info', message }),
    warn: message => lines.push({ level: 'warn', message }),
  }
}

/**
 * 一个最小的技能注册表：照 `ctx.skills` 用到的接口实现，注册与合并规则与真实实现
 * 一致（rank 小者赢同名）。
 */
function createRegistry() {
  const providers = []
  const layers = new Map()
  /**
   * 合并结果缓存，键是 cwd + scope 身份。
   *
   * 真实注册表会缓存合并结果，命中缓存时**根本不调用 provider**；替身必须照做，
   * 否则"配置改了要生效"这条测试会自动通过，掩盖掉真正需要 watcher 的那段逻辑。
   */
  const cache = new Map()
  const keyOf = (options) => JSON.stringify([options.cwd ?? null, options.scope === undefined ? 0 : 1])
  const registry = {
    providers,
    /** 每次失效递增；测试用它观察策略是否真的让缓存失效了。 */
    invalidations: 0,
    registerProvider(create) {
      const control = {
        signal: new AbortController().signal,
        invalidate: () => {
          registry.invalidations += 1
          cache.clear()
        },
      }
      providers.push(create(control))
      return () => {}
    },
    /**
     * 合并视图：全局层先，然后依次叠加近层；近层同名直接覆盖全局层，
     * 同一层内才按 rank 取舍——与真实 SkillRegistry.collectFresh 的规则一致。
     */
    async winners(options = {}) {
      const key = keyOf(options)
      const cached = cache.get(key)
      if (cached !== undefined) return cached
      const merged = new Map()
      const layerList = [providers, ...(options.scope === undefined ? [] : [layers.get(options.scope) ?? []])]
      for (const layer of layerList) {
        const inLayer = new Map()
        for (const provider of layer) {
          const output = await provider.list(options)
          const candidates = Array.isArray(output) ? output : output.candidates
          for (const candidate of candidates) {
            const existing = inLayer.get(candidate.name)
            if (existing === undefined || candidate.rank < existing.rank) inLayer.set(candidate.name, candidate)
          }
        }
        for (const [skillName, candidate] of inLayer) merged.set(skillName, candidate)
      }
      cache.set(key, merged)
      return merged
    },
    async list(options = {}) {
      const merged = await registry.winners(options)
      return [...merged.values()]
        .map(({ locator: _locator, rank: _rank, entry: _entry, ...rest }) => rest)
        .sort((left, right) => left.name < right.name ? -1 : left.name > right.name ? 1 : 0)
    },
    async get(name, options = {}) {
      const merged = await registry.winners(options)
      const candidate = merged.get(name)
      if (candidate === undefined) return undefined
      for (const provider of [...providers, ...(layers.get(options.scope) ?? [])]) {
        if (provider.name === candidate.provider) return provider.get(candidate, options)
      }
      return undefined
    },
    /** 测试辅助：模拟"预设层挂了一个 provider"，只对该 scope 可见。 */
    addScopedProvider(scope, provider) {
      layers.set(scope, [...(layers.get(scope) ?? []), provider])
    },
  }
  return registry
}

/** 一个"真实目录"provider：固定名字列表，rank 从 100 起（与 project-dsh 相同）。 */
function createRealProvider(names) {
  return {
    name: 'fake-filesystem',
    async list() {
      return names.map((skillName, index) => ({
        name: skillName,
        description: skillName + ' description',
        invocation: { modelInvocable: true, userInvocable: true },
        source: 'project-dsh',
        provider: 'fake-filesystem',
        rank: 100 + index,
        locator: { name: skillName },
      }))
    },
    get(candidate) {
      return {
        name: candidate.name,
        description: candidate.name + ' description',
        invocation: { modelInvocable: true, userInvocable: true },
        source: 'project-dsh',
        provider: 'fake-filesystem',
        content: candidate.name + ' real body',
      }
    },
  }
}

/** 等 watcher 把失效次数推到至少 `target` 次。 */
async function waitForInvalidation(registry, target) {
  const deadline = Date.now() + 5000
  while (registry.invalidations < target) {
    if (Date.now() > deadline) {
      throw new Error(`timed out waiting for invalidation #${target}; saw ${registry.invalidations}`)
    }
    await new Promise(resolve => setTimeout(resolve, 25))
  }
}

/**
 * 装配：真实 provider + 本插件，返回上下文与日志。
 *
 * 替身必须照真实 Cordis 提供 `ctx.inject(deps, callback)`：插件用它安全地拿到
 * `commands` 服务。真实语义是"依赖就绪时才回调"，缺服务时**不**抛错也不回调——
 * 技能遮蔽是核心功能，不能因为命令通道缺失就整条 entry 失败。
 */
function setup(project, names) {
  const registry = createRegistry()
  registry.registerProvider(() => createRealProvider(names))
  const logger = createLogger()
  const commands = { register: () => () => {} }
  const services = { skills: registry, logger, commands }
  const ctx = {
    ...services,
    effect: (run) => run(),
    /** 依赖就绪时回调；缺任何一个就不回调，与真实实现一致。 */
    inject(deps, callback) {
      const scope = { ...ctx }
      for (const name of deps) {
        if (!Object.hasOwn(services, name)) return undefined
        scope[name] = services[name]
      }
      return callback(scope)
    },
  }
  apply(ctx)
  return { ctx, registry, logger, commands, project }
}

/** 模型的可见名单：只有 modelInvocable 的才进模型目录。 */
async function modelVisible(ctx, project) {
  const listed = await ctx.skills.list({ cwd: project })
  return listed.filter(skill => skill.invocation.modelInvocable).map(skill => skill.name)
}

/** 用户命令的可见名单。 */
async function userVisible(ctx, project) {
  const listed = await ctx.skills.list({ cwd: project })
  return listed.filter(skill => skill.invocation.userInvocable).map(skill => skill.name)
}

test('插件导出名与依赖', () => {
  assert.equal(pluginName, 'skill-policy')
  assert.deepEqual(inject, ['skills'])
})

test('没有配置文件时一个技能也不隐藏', async () => {
  const project = tempProject()
  const { ctx } = setup(project, ['alpha', 'beta'])
  assert.deepEqual(await modelVisible(ctx, project), ['alpha', 'beta'])
  assert.deepEqual(await userVisible(ctx, project), ['alpha', 'beta'])
})

test('deny 名单里的技能对模型和用户命令都不可见', async () => {
  const project = tempProject()
  const { ctx } = setup(project, ['alpha', 'beta', 'gamma'])
  writeConfig(project, 'mode: deny\nskills:\n  - beta\n')
  assert.deepEqual(await modelVisible(ctx, project), ['alpha', 'gamma'])
  assert.deepEqual(await userVisible(ctx, project), ['alpha', 'gamma'])
})

test('被隐藏的技能即使直接 get 也只拿到占位正文', async () => {
  const project = tempProject()
  const { ctx } = setup(project, ['alpha', 'beta'])
  writeConfig(project, 'mode: deny\nskills: [beta]\n')
  const loaded = await ctx.skills.get('beta', { cwd: project })
  assert.equal(loaded.invocation.modelInvocable, false)
  assert.equal(loaded.invocation.userInvocable, false)
  assert.doesNotMatch(loaded.content, /real body/)
})

test('allow 名单只保留名单里的技能', async () => {
  const project = tempProject()
  const { ctx } = setup(project, ['alpha', 'beta', 'gamma'])
  writeConfig(project, 'mode: allow\nskills:\n  - beta\n')
  assert.deepEqual(await modelVisible(ctx, project), ['beta'])
  assert.deepEqual(await userVisible(ctx, project), ['beta'])
})

test('allow 名单为空时模型目录为空', async () => {
  const project = tempProject()
  const { ctx } = setup(project, ['alpha', 'beta'])
  writeConfig(project, 'mode: allow\nskills: []\n')
  assert.deepEqual(await modelVisible(ctx, project), [])
})

test('改配置后无需重启即生效（watcher 失效合并缓存）', async () => {
  const project = tempProject()
  const { ctx, registry } = setup(project, ['alpha', 'beta'])
  // 先读一次，让合并结果进入缓存：这一步必须真的被缓存住，否则本条测的就不是 watcher。
  assert.deepEqual(await modelVisible(ctx, project), ['alpha', 'beta'])
  assert.equal(registry.invalidations, 0, '首次读取不应触发失效')

  writeConfig(project, 'mode: deny\nskills: [alpha]\n')
  // 配置变化由文件监听（500ms 轮询）在收集之外触发失效，因此要等它一轮。
  await waitForInvalidation(registry, 1)
  assert.deepEqual(await modelVisible(ctx, project), ['beta'])

  writeConfig(project, 'mode: deny\nskills: []\n')
  await waitForInvalidation(registry, 2)
  assert.deepEqual(await modelVisible(ctx, project), ['alpha', 'beta'])
})

test('配置未变时不会反复失效缓存', async () => {
  const project = tempProject()
  const { ctx, registry } = setup(project, ['alpha'])
  // 先读一次：watcher 是在首次收集时建立的，之后改文件才会被察觉。
  assert.deepEqual(await modelVisible(ctx, project), ['alpha'])
  writeConfig(project, 'mode: deny\nskills: [alpha]\n')
  await waitForInvalidation(registry, 1)
  const settled = registry.invalidations
  for (let round = 0; round < 5; round++) await modelVisible(ctx, project)
  assert.equal(registry.invalidations, settled, '重复读取同一份配置不应再失效')
})

test('名单里写错的名字不产生幽灵技能，并报出来', async () => {
  const project = tempProject()
  const { ctx, logger } = setup(project, ['alpha'])
  writeConfig(project, 'mode: deny\nskills:\n  - alpha\n  - typo-name\n')
  assert.deepEqual(await modelVisible(ctx, project), [])
  // 整个目录里只有真实技能，没有 typo-name 这条幽灵条目。
  const all = await ctx.skills.list({ cwd: project })
  assert.deepEqual(all.map(skill => skill.name), ['alpha'])
  const line = logger.lines.find(entry => entry.message.includes('typo-name'))
  assert.ok(line, '诊断里应当点名 typo-name')
  assert.equal(line.level, 'info')
})

test('allow 名单里写错的名字同样报出来', async () => {
  const project = tempProject()
  const { ctx, logger } = setup(project, ['alpha', 'beta'])
  writeConfig(project, 'mode: allow\nskills:\n  - alpha\n  - typo-name\n')
  assert.deepEqual(await modelVisible(ctx, project), ['alpha'])
  assert.ok(logger.lines.some(entry => entry.message.includes('typo-name')))
})

test('同一状态只诊断一次', async () => {
  const project = tempProject()
  const { ctx, logger } = setup(project, ['alpha'])
  writeConfig(project, 'mode: deny\nskills: [typo-name]\n')
  for (let round = 0; round < 5; round++) await modelVisible(ctx, project)
  const mentions = logger.lines.filter(entry => entry.message.includes('typo-name'))
  assert.equal(mentions.length, 1)
})

test('配置写坏时按未配置处理，技能全部保留并给出警告', async () => {
  const project = tempProject()
  const { ctx, logger } = setup(project, ['alpha', 'beta'])
  writeConfig(project, 'mode: deny\n  bad: 1\n')
  assert.deepEqual(await modelVisible(ctx, project), ['alpha', 'beta'])
  assert.ok(logger.lines.some(entry => entry.level === 'warn' && /YAML/.test(entry.message)))
})

test('未知键同样只警告、不隐藏', async () => {
  const project = tempProject()
  const { ctx, logger } = setup(project, ['alpha'])
  writeConfig(project, 'mode: deny\nenabled: true\n')
  assert.deepEqual(await modelVisible(ctx, project), ['alpha'])
  assert.ok(logger.lines.some(entry => entry.level === 'warn'))
})

test('两个工作区互不影响', async () => {
  const one = tempProject()
  const two = tempProject()
  const { ctx } = setup(one, ['alpha', 'beta'])
  writeConfig(one, 'mode: deny\nskills: [beta]\n')
  assert.deepEqual(await modelVisible(ctx, one), ['alpha'])
  // 另一个工作区没有配置文件，应当看到全部。
  assert.deepEqual(await modelVisible(ctx, two), ['alpha', 'beta'])
})

test('深层子目录开会话也按项目根的配置生效', async () => {
  const project = tempProject()
  const nested = join(project, 'pkg', 'src')
  mkdirSync(nested, { recursive: true })
  const { ctx } = setup(project, ['alpha', 'beta'])
  writeConfig(project, 'mode: deny\nskills: [beta]\n')
  assert.deepEqual(await modelVisible(ctx, nested), ['alpha'])
})

test('预设层挂的同名技能压过影子（上一层优先）', async () => {
  const project = tempProject()
  const { ctx, registry } = setup(project, ['alpha', 'beta'])
  writeConfig(project, 'mode: deny\nskills: [beta]\n')
  // 预设层挂一个独立 provider，同样提供 beta，rank 更小；近层优先于全局层。
  const scope = {}
  registry.addScopedProvider(scope, {
    name: 'preset-provider',
    async list() {
      return [{
        name: 'beta',
        description: 'preset beta',
        invocation: { modelInvocable: true, userInvocable: true },
        source: 'custom',
        provider: 'preset-provider',
        rank: 1,
        locator: { name: 'beta' },
      }]
    },
    get: candidate => ({
      name: candidate.name,
      description: 'preset beta',
      invocation: { modelInvocable: true, userInvocable: true },
      source: 'custom',
      provider: 'preset-provider',
      content: 'preset beta body',
    }),
  })
  const inPreset = await ctx.skills.list({ cwd: project, scope })
  assert.deepEqual(inPreset.filter(skill => skill.invocation.modelInvocable).map(skill => skill.name), ['alpha', 'beta'])
})

test('装配层 config 被明确拒绝', () => {
  const result = Config['~standard'].validate({ mode: 'deny' })
  assert.ok(result.issues, '应当拒绝')
  assert.match(result.issues[0].message, /\.dsh\/skill-policy\/config\.yml/)
})

test('装配层不留 config 时通过', () => {
  assert.deepEqual(Config['~standard'].validate(undefined), { value: {} })
})
