/**
 * 装配测试：把插件装进一个**真实的 Cordis Context**，而不是手写的 ctx 替身。
 *
 * 为什么单列一份：其余测试用手写 ctx（只给用到的那几个属性），于是"`apply` 在真实
 * 上下文里能不能装配"这件事从来没被验证过。桌面版曾因此整条 entry 启用失败——
 * `ctx.commands` 有 inject 保护，没在 inject 里声明的 fiber 一读属性就抛
 * `cannot get property "commands" without inject`，而替身 ctx 里 `commands` 是普通
 * 属性，永远不抛。这类错误只有真 Context 能抓住。
 *
 * 需要 dsh 源码树里的 cordis 与 skill 包，所以在本仓库（deepseek-harness）里跑，
 * 用 `--import tsx/esm` 加载 TS 依赖。
 */
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

// 从本文件位置推导入口，不写死绝对路径：clone 到别处也要能跑。
const HERE = dirname(fileURLToPath(import.meta.url))
const POLICY_ENTRY = pathToFileURL(join(HERE, '..', 'src', 'index.js')).href
const COMMAND_ENTRY = pathToFileURL(join(HERE, '..', 'src', 'command.js')).href

/**
 * 起一个真实 Context，装上技能注册表与文件系统 provider，再装本插件。
 *
 * `commands` 必须用**真实的 `@deepseek-ai/dsh-commands` 服务**，不能用
 * `ctx.provide` 顶替：`Service` 基类会把属性名登记进 `reflect.props`，从此读取受
 * inject 保护；而 `provide` 让属性变成一个可直接读的值。两者对"没在 inject 里声明
 * 就读取"的表现完全不同——用 `provide` 写的测试在 bug 形态下照样通过，正是这个差别
 * 让"桌面版整条 entry 启用失败"从测试里漏了过去。
 * @param options - `{ skills: string[], project?: string }`。
 * @returns 上下文、项目目录与清理函数。
 */
async function mount(options) {
  const { Context } = await import('@deepseek-ai/cordis')
  const { default: SkillRegistry } = await import('@deepseek-ai/dsh-skill')
  const SkillFileSystem = await import('@deepseek-ai/dsh-skill-filesystem')
  const { default: Commands } = await import('@deepseek-ai/dsh-commands')
  const { default: SessionStore } = await import('@deepseek-ai/dsh-session')
  const policy = await import(POLICY_ENTRY)

  const root = mkdtempSync(join(tmpdir(), 'dsh-policy-live-'))
  const home = join(root, 'home')
  const project = options.project ?? join(root, 'project')
  mkdirSync(join(project, '.git'), { recursive: true })
  for (const name of options.skills) {
    mkdirSync(join(home, `.dsh/skills/${name}`), { recursive: true })
    writeFileSync(join(home, `.dsh/skills/${name}/SKILL.md`), `---\nname: ${name}\ndescription: ${name}\n---\n\n${name} body\n`)
  }

  const ctx = new Context()
  // 会话存储提供者：只有经过它 enter/announce 的会话才会广播 session/event，
  // 手工 new 出来的 Session 不会——这正是本插件的触发信号来源。
  await ctx.plugin(SessionStore)
  await ctx.plugin(SkillRegistry)
  await ctx.plugin(SkillFileSystem, {
    dshHome: join(home, '.dsh'),
    agentsHome: join(home, '.agents'),
    watch: false,
  })
  // 真实的命令服务：与桌面版同一条装配路径。它把属性名登记进 reflect.props，
  // 于是"没声明 inject 就读取"会抛错——这正是要覆盖的那条路径。
  await ctx.plugin(Commands)

  // 观察注册：在真实服务上包一层记录器。不能换成自己 provide 的假服务——那会让
  // 属性不再受 inject 保护，被测的路径就消失了。
  const commands = ctx.commands
  const registered = []
  const originalRegister = commands.register.bind(commands)
  commands.register = (definition) => {
    registered.push(definition)
    return originalRegister(definition)
  }

  await ctx.plugin(policy)
  return {
    ctx,
    project,
    registered,
    cleanup: () => rmSync(root, { recursive: true, force: true }),
  }
}

test('apply 能在真实 Cordis 上下文里装配成功', async () => {
  const live = await mount({ skills: ['alpha'] })
  try {
    // 装配成功本身就说明没有 `cannot get property "..." without inject` 这类错误。
    const listed = await live.ctx.skills.list({ cwd: live.project })
    assert.deepEqual(listed.map(skill => skill.name), ['alpha'])
  } finally {
    live.cleanup()
  }
})

test('命令真的进了命令注册表，不只是被调用过 register', async () => {
  const live = await mount({ skills: ['alpha'] })
  try {
    assert.equal(live.registered.length, 1, '应当注册一条命令：' + live.registered.map(d => d.name).join(', '))
    assert.equal(live.registered[0].name, 'skill-policy')
    assert.equal(typeof live.registered[0].handler, 'function')

    // 只数 register 调用不够：注册被撤销时 spy 记录仍在。这张表才是 execute 查的地方。
    const names = [...live.ctx.commands.layers.global.commands.keys()]
    assert.deepEqual(names, ['skill-policy'], '全局层应当挂着这条命令')
  } finally {
    live.cleanup()
  }
})

test('缺 commands 服务时核心功能仍然可用（依赖未就绪就不注册命令）', async () => {
  const { Context } = await import('@deepseek-ai/cordis')
  const { default: SkillRegistry } = await import('@deepseek-ai/dsh-skill')
  const SkillFileSystem = await import('@deepseek-ai/dsh-skill-filesystem')
  const policy = await import(POLICY_ENTRY)

  const root = mkdtempSync(join(tmpdir(), 'dsh-policy-nocmd-'))
  const home = join(root, 'home')
  const project = join(root, 'project')
  mkdirSync(join(project, '.git'), { recursive: true })
  mkdirSync(join(home, '.dsh/skills/alpha'), { recursive: true })
  writeFileSync(join(home, '.dsh/skills/alpha/SKILL.md'), '---\nname: alpha\ndescription: d\n---\n\nbody\n')

  const ctx = new Context()
  await ctx.plugin(SkillRegistry)
  await ctx.plugin(SkillFileSystem, { dshHome: join(home, '.dsh'), agentsHome: join(home, '.agents'), watch: false })
  // 刻意不 provide commands：装配不应因此失败，技能遮蔽仍要工作。
  await ctx.plugin(policy)
  try {
    const listed = await ctx.skills.list({ cwd: project })
    assert.deepEqual(listed.map(skill => skill.name), ['alpha'])
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('命令写入后，真实上下文里的目录按新策略变化', async () => {
  const live = await mount({ skills: ['alpha', 'beta'] })
  try {
    const { handleCommand } = await import(COMMAND_ENTRY)
    const invocation = { agent: { session: { header: { cwd: live.project } } }, rawInput: '' }
    const result = await handleCommand(invocation, 'set {"mode":"allow","skills":["beta"]}')
    assert.equal(result.kind, 'success')

    // 配置变化由 watcher 在带外失效合并缓存，等它一轮。
    const deadline = Date.now() + 5000
    let visible = []
    while (Date.now() < deadline) {
      await new Promise(resolve => setTimeout(resolve, 100))
      const listed = await live.ctx.skills.list({ cwd: live.project })
      visible = listed.filter(skill => skill.invocation.modelInvocable).map(skill => skill.name)
      if (visible.length === 1 && visible[0] === 'beta') break
    }
    assert.deepEqual(visible, ['beta'])
  } finally {
    live.cleanup()
  }
})

/**
 * 端到端：压缩结束后，同一步的 `agent/pre-step` 应当注入重载的技能正文。
 *
 * 这条覆盖的是本插件新增能力的**接线**，不是算法（算法在 reload.test.mjs）：
 * `session/event` → 标记 → `agent/pre-step` → 注入。手写 ctx 替身测不出接线，
 * 因为它不实现事件系统。
 */
test('压缩后重载：真实上下文里 agent/pre-step 注入了技能正文', async () => {
  const live = await mount({ skills: ['alpha'], })
  try {
    // 默认是关闭的，这里必须显式打开——本用例验证的是"打开之后"的通路。
    const { mkdirSync: mk, writeFileSync: wf } = await import('node:fs')
    mk(join(live.project, '.dsh/skill-policy'), { recursive: true })
    wf(join(live.project, '.dsh/skill-policy/config.yml'), 'reload: true\n')

    const { SessionId } = await import('@deepseek-ai/dsh-session')
    const id = SessionId('reload-live')
    // 必须走 `ctx.sessions.create`：只有经过会话存储 enter/announce 的会话才会广播
    // `session/event`，手工 `Session.create` 出来的实例完全不触发（实测：探针收到的
    // 事件列表为空）。那正是本插件的触发信号来源。
    const session = live.ctx.sessions.create(id, { meta: { cwd: live.project } })
    // 模型加载过 alpha：工具调用 + 正文，然后被压缩掉可见性。
    session.append('turn/start', { turn: 1 })
    session.append('tool/call', {
      turn: 1, step: 1, callId: 'c1', name: 'skill', arguments: JSON.stringify({ name: 'alpha' }),
    })
    const body = '<skill_content name="alpha">\n<skill_resources>\n</skill_resources>\n\n<skill_instructions>\nalpha body\n</skill_instructions>\n</skill_content>'
    session.append('tool/result', {
      turn: 1, step: 1, callId: 'c1', isError: false, content: [{ type: 'text', text: body }],
    }, { surfaceOp: 'append' })

    // 压缩：把整段替换成一条 checkpoint，可见性消失。
    const surface = [...session.surface.nodes]
    session.append('user/message', {
      id: 'summary-1', role: 'user',
      content: [{ type: 'text', text: 'SUMMARY' }],
      source: { kind: 'compact-checkpoint', compactionId: 'cmp-1' },
    }, { surfaceOp: { op: 'replace', startSeq: surface[0], endSeq: surface[surface.length - 1] }, sourceEventSeqs: surface })

    // 记下压缩结束（插件靠这个事件知道该重载了）。
    session.append('compaction/end', {})

    const agent = {
      id, session,
      ctx: live.ctx,
      options: {},
      model: {}, inbox: {}, status: 'idle',
      send() {}, followup() {}, steer() {}, inject() {}, cancel() {},
      runMaintenance: task => task(new AbortController().signal),
      whenIdle: () => Promise.resolve(),
    }

    // 触发一次 pre-step：插件应在这里把 alpha 的正文注入回来。
    const decision = await live.ctx.events.waterfall(
      'agent/pre-step',
      { agent, messages: [], turn: 2, step: 1, signal: new AbortController().signal, modelSelection: { provider: 'p', model: 'm' } },
      () => Promise.resolve({ kind: 'enter', messages: [] }),
    )
    assert.equal(decision.kind, 'enter')
    const injected = decision.messages.filter(message => message.source?.kind === 'skill-reload')
    assert.equal(injected.length, 1, '应当注入一条 skill-reload')
    assert.deepEqual(injected[0].source.names, ['alpha'])
    assert.match(JSON.stringify(injected[0].content), /alpha body/)
  } finally {
    live.cleanup()
  }
})

/**
 * 逐技能开关：配置里把某个技能的重载关掉，压缩后它不该被重新注入。
 *
 * 与上一条的区别只在配置——上一条验证"通路"，这条验证"开关真的起作用"。
 */
test('压缩后重载：reloadSkills 关掉的技能不被重载', async () => {
  const live = await mount({ skills: ['alpha', 'beta'] })
  try {
    // alpha 保持默认（重载），beta 明确关掉。
    const { mkdirSync: mk, writeFileSync: wf } = await import('node:fs')
    mk(join(live.project, '.dsh/skill-policy'), { recursive: true })
    wf(join(live.project, '.dsh/skill-policy/config.yml'),
      'mode: deny\nskills: []\nreload: true\nreloadSkills:\n  beta: false\n')

    const { SessionId } = await import('@deepseek-ai/dsh-session')
    const id = SessionId('reload-per-skill')
    const session = live.ctx.sessions.create(id, { meta: { cwd: live.project } })
    session.append('turn/start', { turn: 1 })
    for (const [index, name] of ['alpha', 'beta'].entries()) {
      const callId = 'c' + String(index)
      session.append('tool/call', {
        turn: 1, step: index + 1, callId, name: 'skill', arguments: JSON.stringify({ name }),
      })
      const body = '<skill_content name="' + name + '">\n<skill_instructions>\nbody\n</skill_instructions>\n</skill_content>'
      session.append('tool/result', {
        turn: 1, step: index + 1, callId, isError: false, content: [{ type: 'text', text: body }],
      }, { surfaceOp: 'append' })
    }
    const surface = [...session.surface.nodes]
    session.append('user/message', {
      id: 'summary-2', role: 'user',
      content: [{ type: 'text', text: 'SUMMARY' }],
      source: { kind: 'compact-checkpoint', compactionId: 'cmp-2' },
    }, { surfaceOp: { op: 'replace', startSeq: surface[0], endSeq: surface[surface.length - 1] }, sourceEventSeqs: surface })
    session.append('compaction/end', {})

    const agent = {
      id, session, ctx: live.ctx, options: {},
      model: {}, inbox: {}, status: 'idle',
      send() {}, followup() {}, steer() {}, inject() {}, cancel() {},
      runMaintenance: task => task(new AbortController().signal),
      whenIdle: () => Promise.resolve(),
    }
    const decision = await live.ctx.events.waterfall(
      'agent/pre-step',
      { agent, messages: [], turn: 2, step: 1, signal: new AbortController().signal, modelSelection: { provider: 'p', model: 'm' } },
      () => Promise.resolve({ kind: 'enter', messages: [] }),
    )
    assert.equal(decision.kind, 'enter')
    const injected = decision.messages.filter(message => message.source?.kind === 'skill-reload')
    assert.equal(injected.length, 1, '应当注入一条 skill-reload')
    assert.deepEqual(injected[0].source.names, ['alpha'], 'beta 被关掉了，不该出现')
  } finally {
    live.cleanup()
  }
})

/**
 * 默认不重载。
 *
 * 这条守的是默认值本身：没有配置文件、或配置里没写 `reload` 时，压缩后不该
 * 注入任何东西。重载要花 token，必须是用户显式打开的选择。
 */
test('默认不重载：没有配置文件时压缩后不注入', async () => {
  const live = await mount({ skills: ['alpha'] })
  try {
    const { SessionId } = await import('@deepseek-ai/dsh-session')
    const id = SessionId('reload-default-off')
    const session = live.ctx.sessions.create(id, { meta: { cwd: live.project } })
    session.append('turn/start', { turn: 1 })
    session.append('tool/call', {
      turn: 1, step: 1, callId: 'c1', name: 'skill', arguments: JSON.stringify({ name: 'alpha' }),
    })
    session.append('tool/result', {
      turn: 1, step: 1, callId: 'c1', isError: false,
      content: [{ type: 'text', text: '<skill_content name="alpha">body</skill_content>' }],
    }, { surfaceOp: 'append' })
    const surface = [...session.surface.nodes]
    session.append('user/message', {
      id: 'summary-3', role: 'user',
      content: [{ type: 'text', text: 'SUMMARY' }],
      source: { kind: 'compact-checkpoint', compactionId: 'cmp-3' },
    }, { surfaceOp: { op: 'replace', startSeq: surface[0], endSeq: surface[surface.length - 1] }, sourceEventSeqs: surface })
    session.append('compaction/end', {})

    const agent = {
      id, session, ctx: live.ctx, options: {},
      model: {}, inbox: {}, status: 'idle',
      send() {}, followup() {}, steer() {}, inject() {}, cancel() {},
      runMaintenance: task => task(new AbortController().signal),
      whenIdle: () => Promise.resolve(),
    }
    const decision = await live.ctx.events.waterfall(
      'agent/pre-step',
      { agent, messages: [], turn: 2, step: 1, signal: new AbortController().signal, modelSelection: { provider: 'p', model: 'm' } },
      () => Promise.resolve({ kind: 'enter', messages: [] }),
    )
    assert.equal(decision.kind, 'enter')
    const injected = decision.messages.filter(message => message.source?.kind === 'skill-reload')
    assert.deepEqual(injected, [], '默认关闭时不该重载')
  } finally {
    live.cleanup()
  }
})
