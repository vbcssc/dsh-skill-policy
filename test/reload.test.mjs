/**
 * 压缩后重载技能。
 *
 * 待验证的核心事实（都先在本机实测过，见各条注释）：
 *   - 技能正文进历史的两种方式（`skill` 工具结果、`/技能名` 注入）都是普通消息，
 *     压缩会一起压掉；
 *   - 完整日志里仍留着 `tool/call`，所以"加载过哪些技能"可以事后还原；
 *   - 压缩结束的信号是 `compaction/end`，失败的压缩带 `error`，不该触发重载。
 *
 * 这里不依赖 dsh 源码树：用与真实会话同规则的替身（`seq` / `eventAt` / `surface.nodes`）。
 */
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { test } from 'node:test'
import { pathToFileURL } from 'node:url'
import { dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)))
const reload = await import(pathToFileURL(join(ROOT, 'src', 'reload.js')).href)

/**
 * 造一个会话替身：只实现被用到的三样东西。
 *
 * `surface.nodes` 是"当前可见的历史"，压缩就是从它里面拿掉旧节点——这正是真实现
 * 的语义（日志保留、可见性消失）。替身若把可见性做成"日志里有没有"，本文件的
 * 第一条测试会永远绿，因为它测的正是"日志有、可见没有"。
 */
function createSession() {
  const events = []
  const session = {
    get seq() { return events.length },
    surface: { nodes: [] },
    eventAt(index) { return events[index] },
    push(event, visible = true) {
      events.push(event)
      if (visible) session.surface.nodes.push(events.length - 1)
      return session
    },
    /** 模拟压缩：把给定序号从可见历史里移除。 */
    hide(index) {
      session.surface.nodes = session.surface.nodes.filter(seq => seq !== index)
      return session
    },
    clearVisible() {
      session.surface.nodes = []
      return session
    },
  }
  return session
}

/** 一条模型加载技能的工具调用。 */
function skillCall(name) {
  return { type: 'tool/call', data: { name: 'skill', arguments: JSON.stringify({ name }) } }
}

/** 一条技能正文（`skill` 工具的结果）。 */
function skillBody(name) {
  return {
    type: 'tool/result',
    data: { content: [{ type: 'text', text: `<skill_content name="${name}">\n...\n</skill_content>` }] },
  }
}

/** 一条用户手打 `/技能名` 的注入。 */
function userInvocation(name) {
  return { type: 'user/message', data: { source: { kind: 'skill-invocation', name } } }
}

test('从日志还原加载过的技能，最近的在前且去重', () => {
  const session = createSession()
  session.push(skillCall('alpha'))
  session.push(skillCall('beta'))
  session.push(skillCall('alpha'))
  session.push({ type: 'tool/call', data: { name: 'bash', arguments: '{}' } })
  assert.deepEqual(reload.loadedSkillNames(session), ['alpha', 'beta'])
})

test('用户手打 /技能名 也算加载', () => {
  const session = createSession()
  session.push(userInvocation('alpha'))
  session.push(skillCall('beta'))
  assert.deepEqual(reload.loadedSkillNames(session), ['beta', 'alpha'])
})

test('坏 JSON 的工具调用被忽略，不产生幽灵技能', () => {
  const session = createSession()
  session.push({ type: 'tool/call', data: { name: 'skill', arguments: '{oops' } })
  assert.deepEqual(reload.loadedSkillNames(session), [])
})

test('正文仍在可见历史里时，不重复重载', async () => {
  const session = createSession()
  session.push(skillCall('alpha'))
  session.push(skillBody('alpha'))
  const picked = await reload.collectReloads({
    session,
    load: async name => ({ name, provider: 'fs', content: 'x' }),
  })
  assert.deepEqual(picked, [], '正文没被压掉就没有重载的必要')
})

test('正文被压缩掉之后才重载', async () => {
  const session = createSession()
  session.push(skillCall('alpha'))
  session.push(skillBody('alpha'))
  // 压缩：把这两条从可见历史里拿掉（日志仍留着）。
  session.clearVisible()
  const picked = await reload.collectReloads({
    session,
    load: async name => ({ name, provider: 'fs', content: 'BODY' }),
  })
  assert.deepEqual(picked.map(skill => skill.name), ['alpha'])
  assert.equal(picked[0].content, 'BODY')
})

test('被策略遮蔽的技能不会在压缩后悄悄复活', async () => {
  const session = createSession()
  session.push(skillCall('hidden-one'))
  session.clearVisible()
  const picked = await reload.collectReloads({
    session,
    load: async name => ({ name, provider: 'fs', content: 'x' }),
    isHidden: name => name === 'hidden-one',
  })
  assert.deepEqual(picked, [])
})

test('取不到正文的技艺被跳过，不影响其它重载', async () => {
  const session = createSession()
  session.push(skillCall('gone'))
  session.push(skillCall('kept'))
  session.clearVisible()
  const picked = await reload.collectReloads({
    session,
    load: async name => {
      if (name === 'gone') throw new Error('deleted')
      return { name, provider: 'fs', content: 'BODY' }
    },
  })
  assert.deepEqual(picked.map(skill => skill.name), ['kept'])
})

test('上限生效，默认只重载最近的几个', async () => {
  const session = createSession()
  for (const name of ['a', 'b', 'c', 'd', 'e']) {
    session.push(skillCall(name))
    session.push(skillBody(name))
  }
  session.clearVisible()
  const picked = await reload.collectReloads({
    session,
    load: async name => ({ name, provider: 'fs', content: 'x' }),
    limit: 2,
  })
  assert.deepEqual(picked.map(skill => skill.name), ['e', 'd'], '应当取最近的两个')
})

test('上限为 0 时一个都不重载', async () => {
  const session = createSession()
  session.push(skillCall('alpha'))
  session.clearVisible()
  const picked = await reload.collectReloads({
    session,
    load: async name => ({ name, provider: 'fs', content: 'x' }),
    limit: 0,
  })
  assert.deepEqual(picked, [])
})

test('渲染的块与宿主的 skill_content 形状一致', () => {
  const text = reload.renderSkillBlock({
    name: 'alpha',
    provider: 'filesystem',
    resourceBase: { kind: 'directory', path: 'D:/ws/.dsh/skills/alpha' },
    content: 'BODY',
  })
  assert.match(text, /^<skill_content name="alpha">/)
  assert.match(text, /<skill_resources>/)
  assert.match(text, /Base directory for this skill: D:\/ws\/\.dsh\/skills\/alpha/)
  assert.match(text, /<skill_instructions>\nBODY\n<\/skill_instructions>/)
  assert.match(text, /<\/skill_content>$/)
})

test('属性被转义，正文原样嵌入（与宿主一致）', () => {
  const text = reload.renderSkillBlock({ name: 'a"b', provider: 'p', content: 'x < y' })
  // 名字落在 HTML 属性里，必须转义。
  assert.match(text, /name="a&quot;b"/)
  // 正文是可信的本地内容，宿主 renderSkillContent 原样插入、不转义；这里必须一致，
  // 否则同一个技能从工具加载和从重载加载会看到两种正文。
  assert.match(text, /x < y/)
})

test('注入消息的形状与宿主 createUserMessage 一致', () => {
  const message = reload.reloadMessage('TEXT', ['alpha'], () => 'id-1')
  assert.equal(message.id, 'id-1')
  assert.equal(message.role, 'user')
  assert.deepEqual(message.content, [{ type: 'text', text: 'TEXT' }])
  assert.equal(message.source.kind, 'skill-reload')
  assert.deepEqual(message.source.names, ['alpha'])
})

test('拼出的注入文本包含每个技能的正文块', () => {
  const text = reload.reloadText([
    { name: 'alpha', provider: 'p', content: 'BODY-A' },
    { name: 'beta', provider: 'p', content: 'BODY-B' },
  ])
  assert.match(text, /^<system-reminder>/)
  assert.match(text, /BODY-A/)
  assert.match(text, /BODY-B/)
  assert.match(text, /<\/system-reminder>$/)
})

test('shouldReload 关掉的技能即使被压掉也不重载', async () => {
  const session = createSession()
  session.push(skillCall('alpha'))
  session.push(skillCall('beta'))
  session.clearVisible()
  const picked = await reload.collectReloads({
    session,
    load: async name => ({ name, provider: 'fs', content: 'x' }),
    shouldReload: name => name !== 'alpha',
  })
  assert.deepEqual(picked.map(skill => skill.name), ['beta'])
})

test('shouldReload 全关时一个都不重载', async () => {
  const session = createSession()
  session.push(skillCall('alpha'))
  session.clearVisible()
  const picked = await reload.collectReloads({
    session,
    load: async name => ({ name, provider: 'fs', content: 'x' }),
    shouldReload: () => false,
  })
  assert.deepEqual(picked, [])
})
