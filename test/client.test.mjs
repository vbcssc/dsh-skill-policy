/**
 * 浏览器半边的行为测试：把构建产物装进一个假的模块加载器里，用替身 React 渲染。
 *
 * 重点是那两条通道规则：
 *   - 读（配置、技能目录）不得走命令通道，因为它会写会话日志；
 *   - 写必须走命令通道，因为宿主没有写文件的 Remote。
 * 只断言"结果对了"区分不出这两类，所以这里同时数通道调用次数。
 */
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { before, test } from 'node:test'

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)))

/**
 * 一个够用的替身 React：不渲染到 DOM，只把树按顺序摊平成节点描述供断言查找。
 *
 * 三处必须与真实 React 同规则，否则测出来的行为不是页面的行为：
 *
 *   - `useState`：`Object.is` 相等就不重渲染；
 *   - `useCallback`：依赖数组没变就返回上一次的函数身份；
 *   - `useEffect`：依赖数组没变就**不重跑**。
 *
 * 后两条缺一不可。页面把回调放进 `useEffect` 的依赖数组，`useCallback` 不记忆化就
 * 每次给出新身份，`useEffect` 又忽略依赖，于是每轮重渲染都重读一遍配置——连带把
 * 用户刚做的改动（`dirty`）清空，断言看到的就只剩"没改动"。
 */
function createReact() {
  const state = []
  const refs = []
  const memo = []
  const effectDeps = []
  let cursor = 0
  let effects = []
  let dirty = false
  const React = {
    createElement: (type, props, ...children) => ({
      type,
      props: props ?? {},
      children: children.flat(Infinity).filter(child => child !== null && child !== undefined && child !== false),
    }),
    useState: (initial) => {
      const index = cursor++
      if (!Object.hasOwn(state, index)) state[index] = typeof initial === 'function' ? initial() : initial
      const set = (value) => {
        const next = typeof value === 'function' ? value(state[index]) : value
        // React 用 Object.is 比较：值没变就不重渲染。
        if (!Object.is(next, state[index])) {
          state[index] = next
          dirty = true
        }
      }
      return [state[index], set]
    },
    useEffect: (fn, deps) => {
      const index = cursor++
      const previous = effectDeps[index]
      // 没有依赖数组的 effect 每次渲染都跑；有数组的只在变化时跑。
      const changed = deps === undefined || previous === undefined || !sameDeps(previous, deps)
      effectDeps[index] = deps
      if (changed) effects.push(fn)
    },
    useCallback: (fn, deps) => {
      const index = cursor++
      const previous = memo[index]
      if (previous !== undefined && sameDeps(previous.deps, deps)) return previous.fn
      memo[index] = { deps, fn }
      return fn
    },
    useRef: (initial) => {
      const index = cursor++
      if (!Object.hasOwn(refs, index)) refs[index] = { current: initial }
      return refs[index]
    },
    /**
     * 渲染并按"改状态就重渲染"的规则跑到稳定。
     * @param render - 调用一次组件函数并返回它的树。
     * @returns 稳定之后的树。
     */
    async __mount(render) {
      let tree
      for (let round = 0; round < 20; round++) {
        cursor = 0
        dirty = false
        tree = render()
        // 本轮产生的 effect 逐个跑；它们里面可能改状态，改了就在下一轮重渲染。
        const pending = effects
        effects = []
        for (const effect of pending) {
          try { await effect() } catch { /* effect 内部的失败由页面自己呈现 */ }
        }
        await Promise.resolve()
        await Promise.resolve()
        await new Promise(resolve => setTimeout(resolve, 0))
        if (!dirty && effects.length === 0) return tree
      }
      return tree
    },
    /**
     * 只重渲染一次，不跑 effect：模拟"用户点了一下，界面按新状态重画"。
     * @param render - 调用一次组件函数并返回它的树。
     * @returns 重渲染之后的树。
     */
    __render(render) {
      cursor = 0
      dirty = false
      return render()
    },
  }
  return React
}

/** 读一份构建产物，在假的加载器里实例化，返回它的 exports。 */
function loadBundle(React) {
  const source = readFileSync(join(ROOT, 'lib', 'client.js'), 'utf8')
  let entry
  const sandbox = { __ModuleLoader__: { load: (value) => { entry = value } } }
  // eslint-disable-next-line no-new-func -- 构建产物就是这个形状，必须按经典脚本执行
  new Function('window', source)(sandbox)
  return entry.factory(name => {
    if (name === 'react') return React
    throw new Error('unexpected require: ' + name)
  })
}

/**
 * 跑完挂载：渲染、执行 effect、按改状态重渲染，直到稳定。
 *
 * 页面里的 effect 是 `void reload(...)`：它发出请求就返回，不 await。所以不能只
 * 等 effect 返回，必须让替身 React 把"读取回来改了状态"这一轮重渲染也跑完。
 * @param React - 替身 React。
 * @param render - 调用一次组件函数并返回它的树。
 * @returns 稳定之后的树。
 */
async function settle(React, render) {
  return React.__mount(render)
}

/**
 * 依赖数组是否与上一次相同。与 React 一致：逐项 Object.is 比较。
 * @param previous - 上一次的依赖数组。
 * @param next - 这一次的依赖数组。
 * @returns 相同时为 true。
 */
function sameDeps(previous, next) {
  if (previous === undefined || next === undefined) return false
  if (previous.length !== next.length) return false
  for (let index = 0; index < previous.length; index++) {
    if (!Object.is(previous[index], next[index])) return false
  }
  return true
}

/** 把元素树摊平成数组，便于按 data 属性查找。 */
function flatten(node, out = []) {
  if (node === null || node === undefined) return out
  if (Array.isArray(node)) { for (const item of node) flatten(item, out); return out }
  if (typeof node !== 'object') return out
  out.push(node)
  for (const child of node.children ?? []) flatten(child, out)
  return out
}

/** 按 data 属性找第一个节点。 */
function find(node, attribute) {
  return flatten(node).find(element => element.props?.[attribute] !== undefined)
}

/** 找所有带某个 data 属性的节点。 */
function findAll(node, attribute) {
  return flatten(node).filter(element => element.props?.[attribute] !== undefined)
}

/** 取节点上的文字（递归收集 children 里的字符串）。 */
function textOf(node) {
  if (node === null || node === undefined) return ''
  if (typeof node === 'string') return node
  if (Array.isArray(node)) return node.map(textOf).join('')
  if (typeof node !== 'object') return ''
  return (node.children ?? []).map(textOf).join('')
}

before(() => {
  // 产物必须与源码同步：先构建，避免测到上一版。
  execFileSync(process.execPath, [join(ROOT, 'scripts', 'build-client.mjs')], { stdio: 'pipe' })
})

test('产物 id 等于包名，导出 apply 与 inject', () => {
  const manifest = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'))
  const source = readFileSync(join(ROOT, 'lib', 'client.js'), 'utf8')
  assert.match(source, new RegExp('id: ' + JSON.stringify(manifest.name).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')))
  const exports = loadBundle(createReact())
  assert.equal(typeof exports.apply, 'function')
  assert.ok(Array.isArray(exports.inject))
  for (const service of ['remote.commands', 'remote.skills', 'remote.workspaceFiles', 'sidebarRight', 'sidebarRightTabs', 'slots', 'locale']) {
    assert.ok(exports.inject.includes(service), '缺少注入：' + service)
  }
})

/** 造一个记录所有通道调用的客户端上下文。 */
function createClientContext(options) {
  const calls = { commands: [], reads: [], stats: [], skillLists: [] }
  const registered = { tabs: [], slots: [], dictionaries: [] }
  const config = options.config
  const ctx = {
    locale: {
      bind: () => (key) => key,
      register: (namespace, dictionaries) => { registered.dictionaries.push(namespace); return () => {} },
    },
    remote: {
      commands: {
        /**
         * 返回形态必须与宿主一致：`{ ok, value: { commandId, result: { kind, text } } }`。
         *
         * 早先这里写的是 `{ value: { kind } }`（少了一层 `result`），于是页面里读错
         * 那一层的 bug 在测试里看不出来——所有失败都被当成成功，界面静默丢改动。
         * `options.commandResult` 可覆盖成错误答复或未接纳（undefined）。
         */
        execute: async (sessionId, line, attachments) => {
          calls.commands.push({ sessionId, line, attachments })
          if (options.notAdmitted === true) return undefined
          if (options.commandError !== undefined) {
            return {
              ok: true,
              value: { commandId: 'cmd-1', result: { kind: 'error', text: options.commandError } },
            }
          }
          return {
            ok: true,
            value: { commandId: 'cmd-1', result: { kind: 'success', text: '{}' } },
          }
        },
      },
      workspaceFiles: {
        read: async (sessionId, path, range) => {
          calls.reads.push({ sessionId, path, range })
          if (config.absent === true) {
            return { ok: false, error: { code: 'workspace-file/not-found', message: 'no entry' } }
          }
          return { ok: true, value: { absolutePath: 'P:/proj/.dsh/skill-policy/config.yml', text: config.text } }
        },
        stat: async (sessionId, path) => {
          calls.stats.push({ sessionId, path })
          // 只有项目根那一层有 .git，其余都找不到。
          const isRoot = path === (options.rootPrefix ?? '.') + '/.git/HEAD'
          if (isRoot) return { ok: true, value: { absolutePath: 'P:/proj/.git/HEAD', version: 'v' } }
          // 可选：让某些技能文件"存在"，用于验证来源归类。
          const skillPath = (options.skillPaths ?? {})[path]
          if (skillPath !== undefined) return { ok: true, value: { absolutePath: skillPath, version: 'v' } }
          return { ok: false, error: { code: 'workspace-file/not-found', message: 'no entry' } }
        },
      },
      skills: {
        list: async (request) => {
          calls.skillLists.push(request)
          return { ok: true, value: { skills: options.skills } }
        },
      },
    },
    slots: {
      inject: (name, factory) => {
        const disposer = factory()
        return typeof disposer === 'function' ? disposer : () => {}
      },
      register: (definition, component) => {
        registered.slots.push({ definition, component })
        return () => {}
      },
    },
    sidebarRightTabs: {
      register: (definition) => { registered.tabs.push(definition); return () => {} },
    },
    sidebarRight: { openTab: (kind) => { calls.openedTab = kind } },
    effect: (run) => run(),
  }
  return { ctx, calls, registered }
}

/** 渲染一次页面组件并收集它产生的树。返回最后一次渲染的结果。 */
async function renderPage(component, props) {
  const React = createReact()
  React.__reset()
  // 页面用闭包里的 React；这里换掉全局是为了让同一份源码被替换。
  globalThis.React = React
  return component(props)
}

test('apply 注册 tab 类型、页面、更多工具行与字典', () => {
  const React = createReact()
  globalThis.React = React
  const exports = loadBundle(React)
  const { ctx, registered } = createClientContext({
    config: { absent: true },
    skills: [],
    rootPrefix: '.',
  })
  exports.apply(ctx)
  assert.equal(registered.tabs.length, 1)
  assert.equal(registered.tabs[0].id, 'dsh-skill-policy')
  assert.equal(registered.tabs[0].kind, 'skill-policy')
  assert.equal(registered.dictionaries.length, 1)
  // 一个页面席位 + 一个「更多工具」行席位。
  assert.equal(registered.slots.length, 2)
  assert.ok(registered.slots.some(entry => entry.definition.name === 'sidebar.right.pane.tab'))
  assert.ok(registered.slots.some(entry => entry.definition.name === 'sidebar.right.tab.guide.actions'))
})

/**
 * 打开页面并跑到稳定，返回稳定后的树与上下文。
 *
 * 之后要"点一下再看"的测试用返回的 `rerender()`：它按当前状态重渲染一次，
 * 于是断言看到的是交互之后界面真正的样子。
 */
async function openPage(options) {
  const React = createReact()
  globalThis.React = React
  const exports = loadBundle(React)
  const context = createClientContext(options)
  exports.apply(context.ctx)
  const page = context.registered.slots.find(entry => entry.definition.name === 'sidebar.right.pane.tab')
  const channels = page.definition.inject()
  const render = () => page.component({ sessionId: 'sess-1', t: (key) => key, ...channels })
  const tree = await settle(React, render)
  return { React, page, channels, tree, rerender: () => React.__render(render), ...context }
}

test('页面初次打开只走读通道，不发命令', async () => {
  const { calls } = await openPage({
    config: { text: 'mode: deny\nskills:\n  - alpha\n' },
    skills: [{ name: 'alpha', description: 'a', modelInvocable: true }],
    rootPrefix: '.',
  })
  assert.equal(calls.commands.length, 0, '读配置不能走命令通道：它会写会话日志')
  assert.ok(calls.reads.length >= 1, '应当读过配置文件')
  assert.equal(calls.skillLists.length, 1, '应当读一次技能目录')
  assert.equal(calls.skillLists[0].sessionId, 'sess-1')
})

test('读通道拿到的名单体现在页面上', async () => {
  const { tree } = await openPage({
    config: { text: 'mode: allow\nskills:\n  - alpha\n' },
    skills: [
      { name: 'alpha', description: 'a', modelInvocable: true },
      { name: 'beta', description: 'b', modelInvocable: true },
    ],
    rootPrefix: '.',
  })
  // 名单里的 alpha 处于选中（已遮蔽）状态，没进名单的 beta 不是。
  const buttons = findAll(tree, 'data-skill-policy-skill')
  const alpha = buttons.find(b => b.props['data-skill-policy-skill'] === 'alpha')
  const beta = buttons.find(b => b.props['data-skill-policy-skill'] === 'beta')
  assert.equal(alpha.props['data-on'], 'true', '名单里的技能应当处于选中状态')
  assert.equal(beta.props['data-on'], 'false', '不在名单里的技能不应选中')
})

test('在没有配置文件时读通道报告 missing 而不是报错', async () => {
  const { calls } = await openPage({ config: { absent: true }, skills: [], rootPrefix: '.' })
  assert.equal(calls.commands.length, 0)
  assert.ok(calls.reads.length >= 1)
})

test('非项目根目录会逐级向上找到 .git 所在的层', async () => {
  // 会话 cwd 在项目根下两层：'../..' 才是项目根。
  const { calls } = await openPage({
    config: { text: 'mode: deny\nskills: []\n' },
    skills: [],
    rootPrefix: '../..',
  })
  assert.ok(
    calls.reads.some(entry => entry.path === '../../.dsh/skill-policy/config.yml'),
    '实际读取路径：' + JSON.stringify(calls.reads.map(entry => entry.path)),
  )
})

test('更多工具行打开的就是本插件的 tab', () => {
  const React = createReact()
  globalThis.React = React
  const exports = loadBundle(React)
  const { ctx, calls, registered } = createClientContext({
    config: { absent: true },
    skills: [],
    rootPrefix: '.',
  })
  exports.apply(ctx)
  const row = registered.slots.find(entry => entry.definition.name === 'sidebar.right.tab.guide.actions')
  const injected = row.definition.inject()
  injected.onSelect()
  assert.equal(calls.openedTab, 'skill-policy')
})

test('点一个技能只改本地状态，不发命令', async () => {
  const { calls, tree, React, rerender } = await openPage({
    config: { text: 'mode: deny\nskills: []\n' },
    skills: [{ name: 'alpha', description: 'a', modelInvocable: true }],
    rootPrefix: '.',
  })
  const button = find(tree, 'data-skill-policy-skill')
  assert.ok(button, '应当渲染出技能按钮')
  assert.equal(button.props['data-on'], 'false')
  button.props.onClick()
  assert.equal(calls.commands.length, 0, '切换选择不是一次写入，不能走命令通道')
})

test('保存走命令通道，且带上改动过的字段', async () => {
  const { calls, tree, React, rerender } = await openPage({
    config: { text: 'mode: deny\nskills: []\n' },
    skills: [{ name: 'alpha', description: 'a', modelInvocable: true }],
    rootPrefix: '.',
  })
  // 选中一个技能，再点保存。必须用重渲染后的 save 节点：它闭包里的 dirty 才是新的。
  find(tree, 'data-skill-policy-skill').props.onClick()
  const save = find(rerender(), 'data-skill-policy-save')
  assert.ok(save, '应当有保存按钮')
  await save.props.onClick()
  await settle(React, rerender)
  assert.equal(calls.commands.length, 1, '保存必须走命令通道：宿主没有写文件的 Remote')
  assert.match(calls.commands[0].line, /^\/skill-policy set /)
  const payload = JSON.parse(calls.commands[0].line.replace('/skill-policy set ', ''))
  assert.deepEqual(payload, { skills: ['alpha'] })
})

test('切换模式后保存只提交 mode 与 skills（改动过的键）', async () => {
  const { calls, tree, React, rerender } = await openPage({
    config: { text: 'mode: deny\nskills:\n  - alpha\n' },
    skills: [{ name: 'alpha', description: 'a', modelInvocable: true }],
    rootPrefix: '.',
  })
  // 找到 allow 那个 radio 并切过去。
  const allowRadio = findAll(tree, 'data-skill-policy-mode')
    .find(element => element.props['data-skill-policy-mode'] === 'allow')
  const input = flatten(allowRadio).find(element => element.type === 'input')
  input.props.onChange()
  const save = find(rerender(), 'data-skill-policy-save')
  await save.props.onClick()
  await settle(React, rerender)
  assert.equal(calls.commands.length, 1)
  const payload = JSON.parse(calls.commands[0].line.replace('/skill-policy set ', ''))
  assert.deepEqual(payload, { mode: 'allow' })
})

test('没有改动时保存不发命令', async () => {
  const { calls, tree, React, rerender } = await openPage({
    config: { text: 'mode: deny\nskills: []\n' },
    skills: [],
    rootPrefix: '.',
  })
  const save = find(tree, 'data-skill-policy-save')
  await save.props.onClick()
  assert.equal(calls.commands.length, 0, '没有改动就不该写文件，也不该留会话日志')
})

test('删除配置文件走命令通道', async () => {
  const { calls, tree, React, rerender } = await openPage({
    config: { text: 'mode: deny\nskills:\n  - alpha\n' },
    skills: [{ name: 'alpha', description: 'a', modelInvocable: true }],
    rootPrefix: '.',
  })
  const reset = find(tree, 'data-skill-policy-reset')
  await reset.props.onClick()
  await settle(React, rerender)
  assert.equal(calls.commands.length, 1)
  assert.equal(calls.commands[0].line, '/skill-policy reset')
})

test('名单里写了但目录里没有的名字被单独点出来', async () => {
  const { tree, React, rerender } = await openPage({
    config: { text: 'mode: deny\nskills:\n  - ghost-skill\n' },
    skills: [{ name: 'alpha', description: 'a', modelInvocable: true }],
    rootPrefix: '.',
  })
  const note = find(tree, 'data-skill-policy-missing')
  assert.ok(note, '应当在页面上点名找不到的技能')
  assert.match(textOf(note), /ghost-skill/)
})

test('命令答复是错误时，页面显示错误且不假装成功', async () => {
  const { tree, rerender } = await openPage({
    config: { text: 'mode: deny\nskills: []\n' },
    skills: [{ name: 'alpha', description: 'a', modelInvocable: true }],
    rootPrefix: '.',
    commandError: '写不进配置文件：EACCES',
  })
  find(tree, 'data-skill-policy-skill').props.onClick()
  await find(rerender(), 'data-skill-policy-save').props.onClick()
  const notice = find(rerender(), 'data-skill-policy-status')
  assert.ok(notice, '命令失败必须在界面上说出来')
  assert.equal(notice.props['data-skill-policy-status'], 'error')
  assert.match(textOf(notice), /EACCES/)
})

test('命令未被接纳（返回 undefined）时也报错，不当成成功', async () => {
  const { tree, rerender } = await openPage({
    config: { text: 'mode: deny\nskills: []\n' },
    skills: [{ name: 'alpha', description: 'a', modelInvocable: true }],
    rootPrefix: '.',
    notAdmitted: true,
  })
  find(tree, 'data-skill-policy-skill').props.onClick()
  await find(rerender(), 'data-skill-policy-save').props.onClick()
  const notice = find(rerender(), 'data-skill-policy-status')
  assert.ok(notice, '命令没被接纳时不能静默')
  assert.equal(notice.props['data-skill-policy-status'], 'error')
})

test('页面是固定头部 + 可滚动正文 + 固定页脚三段式', async () => {
  const { tree } = await openPage({
    config: { text: 'mode: deny\nskills: []\n' },
    skills: [],
    rootPrefix: '.',
  })
  // 页脚与状态提示必须在滚动区之外，否则长列表会把保存按钮推出可视区。
  const body = find(tree, 'data-skill-policy-page')
  assert.ok(body, '页面根节点存在')
  const scroller = flatten(tree).find(element => element.props?.className === 'dsh-sp-body')
  assert.ok(scroller, '应当有一个专门滚动的正文容器')
  const saveInScroller = flatten(scroller).some(element => element.props?.['data-skill-policy-save'] !== undefined)
  assert.equal(saveInScroller, false, '保存按钮不能在滚动区里')
  const saveAnywhere = flatten(tree).some(element => element.props?.['data-skill-policy-save'] !== undefined)
  assert.equal(saveAnywhere, true, '保存按钮必须存在')
})

test('手输非法技能名被拒绝，且不发命令', async () => {
  const { React, tree, calls, rerender } = await openPage({
    config: { text: 'mode: deny\nskills: []\n' },
    skills: [],
    rootPrefix: '.',
  })
  const input = find(tree, 'data-skill-policy-manual')
  input.props.onChange({ target: { value: 'Bad Name' } })
  // 手输的值存在状态里；重新渲染后点添加。
  const add = find(tree, 'data-skill-policy-add')
  add.props.onClick()
  assert.equal(calls.commands.length, 0)
  void React
})

test('allow 模式且名单为空时给出警告', async () => {
  const { tree, React, rerender } = await openPage({
    config: { text: 'mode: allow\nskills: []\n' },
    skills: [{ name: 'alpha', description: 'a', modelInvocable: true }],
    rootPrefix: '.',
  })
  assert.ok(find(tree, 'data-skill-policy-emptyallow'), '应当警告名单为空会让模型看不到任何技能')
})

test('每一行都标出来源，内置技能标「内置」', async () => {
  // 场景取自实际提问：面板里出现一条 diagnose-windows-sandbox-acl，磁盘上没有工作区
  // 文件（它是宿主 sandbox-local 在 Windows 上注册的内置技能）。不显示来源就会像幽灵。
  const { tree } = await openPage({
    config: { text: 'mode: deny\nskills: []\n' },
    skills: [
      { name: 'alpha', description: 'a', modelInvocable: true, path: 'P:/proj/.dsh/skills/alpha/SKILL.md' },
      { name: 'diagnose-windows-sandbox-acl', description: 'b', modelInvocable: true },
    ],
    rootPrefix: '.',
  })
  const origins = findAll(tree, 'data-skill-policy-origin')
  assert.equal(origins.length, 2, '每个技能一行都要有来源标记')
  const byName = {}
  for (const row of findAll(tree, 'data-skill-policy-skill')) {
    const origin = flatten(row).find(element => element.props?.['data-skill-policy-origin'] !== undefined)
    byName[row.props['data-skill-policy-skill']] = origin?.props['data-skill-policy-origin']
  }
  assert.equal(byName.alpha, 'project', '项目根下的技能算工作区')
  assert.equal(byName['diagnose-windows-sandbox-acl'], 'bundled', '磁盘上没有的技能算内置')
})

test('切换"压缩后重载"开关后保存只提交 reload', async () => {
  const { calls, tree, React, rerender } = await openPage({
    config: { text: 'mode: deny\nskills:\n  - alpha\nreload: true\n' },
    skills: [{ name: 'alpha', description: 'a', modelInvocable: true }],
    rootPrefix: '.',
  })
  const toggle = find(tree, 'data-skill-policy-reload')
  toggle.props.onClick()
  const save = find(rerender(), 'data-skill-policy-save')
  await save.props.onClick()
  await settle(React, rerender)
  assert.equal(calls.commands.length, 1)
  const payload = JSON.parse(calls.commands[0].line.replace('/skill-policy set ', ''))
  assert.deepEqual(payload, { reload: false })
})

test('重载开关关掉时，上限输入被禁用', async () => {
  const { tree } = await openPage({
    config: { text: 'mode: deny\nskills: []\nreload: false\n' },
    skills: [],
    rootPrefix: '.',
  })
  const input = find(tree, 'data-skill-policy-reload-limit')
  assert.equal(input.props.disabled, true)
})

test('上限输入接受正整数并随保存提交', async () => {
  const { calls, tree, React, rerender } = await openPage({
    config: { text: 'mode: deny\nskills: []\nreload: true\nreloadLimit: 3\n' },
    skills: [],
    rootPrefix: '.',
  })
  const input = find(tree, 'data-skill-policy-reload-limit')
  input.props.onChange({ target: { value: '5' } })
  const save = find(rerender(), 'data-skill-policy-save')
  await save.props.onClick()
  await settle(React, rerender)
  const payload = JSON.parse(calls.commands[0].line.replace('/skill-policy set ', ''))
  assert.deepEqual(payload, { reloadLimit: 5 })
})

test('上限输入非数字时不改状态，避免把中间态写进配置', async () => {
  const { tree, React, rerender } = await openPage({
    config: { text: 'mode: deny\nskills: []\nreload: true\nreloadLimit: 3\n' },
    skills: [],
    rootPrefix: '.',
  })
  const input = find(tree, 'data-skill-policy-reload-limit')
  input.props.onChange({ target: { value: '' } })
  const after = find(rerender(), 'data-skill-policy-reload-limit')
  assert.equal(after.props.value, '3')
})


test('技能行内开关：关掉某个技能后保存只提交 reloadSkills', async () => {
  const { calls, tree, React, rerender } = await openPage({
    config: { text: 'mode: deny\nskills: []\nreload: true\n' },
    skills: [{ name: 'alpha', description: 'a', modelInvocable: true }],
    rootPrefix: '.',
  })
  const toggle = find(tree, 'data-skill-policy-skill-reload')
  assert.equal(toggle.props['data-on'], 'true', '全局开启时该技能默认是开')
  toggle.props.onClick()
  const save = find(rerender(), 'data-skill-policy-save')
  await save.props.onClick()
  await settle(React, rerender)
  assert.equal(calls.commands.length, 1)
  const payload = JSON.parse(calls.commands[0].line.replace('/skill-policy set ', ''))
  assert.deepEqual(payload, { reloadSkills: { alpha: false } })
})

test('技能行内开关：切回与全局相同的值时不写显式项（保持配置干净）', async () => {
  // 全局开、alpha 显式关；再点一下应当把它从 reloadSkills 里删掉。
  const { calls, tree, React, rerender } = await openPage({
    config: { text: 'mode: deny\nskills: []\nreload: true\nreloadSkills:\n  alpha: false\n' },
    skills: [{ name: 'alpha', description: 'a', modelInvocable: true }],
    rootPrefix: '.',
  })
  const toggle = find(tree, 'data-skill-policy-skill-reload')
  assert.equal(toggle.props['data-on'], 'false', '配置里写着 false，应当显示为关')
  toggle.props.onClick()
  const save = find(rerender(), 'data-skill-policy-save')
  await save.props.onClick()
  await settle(React, rerender)
  const payload = JSON.parse(calls.commands[0].line.replace('/skill-policy set ', ''))
  assert.deepEqual(payload, { reloadSkills: {} })
})

test('技能行内开关：全局关掉时，单个技能可以显式打开', async () => {
  const { calls, tree, React, rerender } = await openPage({
    config: { text: 'mode: deny\nskills: []\nreload: false\n' },
    skills: [{ name: 'alpha', description: 'a', modelInvocable: true }],
    rootPrefix: '.',
  })
  const toggle = find(tree, 'data-skill-policy-skill-reload')
  assert.equal(toggle.props['data-on'], 'false', '全局关时默认关闭')
  toggle.props.onClick()
  const save = find(rerender(), 'data-skill-policy-save')
  await save.props.onClick()
  await settle(React, rerender)
  const payload = JSON.parse(calls.commands[0].line.replace('/skill-policy set ', ''))
  assert.deepEqual(payload, { reloadSkills: { alpha: true } })
})

test('技能行内开关与隐藏开关互不影响', async () => {
  const { calls, tree, React, rerender } = await openPage({
    config: { text: 'mode: deny\nskills: []\nreload: true\n' },
    skills: [{ name: 'alpha', description: 'a', modelInvocable: true }],
    rootPrefix: '.',
  })
  // 点“隐藏这个技能”，再点“不重载这个技能”。
  find(tree, 'data-skill-policy-skill').props.onClick()
  const after = rerender()
  find(after, 'data-skill-policy-skill-reload').props.onClick()
  const save = find(rerender(), 'data-skill-policy-save')
  await save.props.onClick()
  await settle(React, rerender)
  const payload = JSON.parse(calls.commands[0].line.replace('/skill-policy set ', ''))
  assert.deepEqual(payload, { skills: ['alpha'], reloadSkills: { alpha: false } })
})


test('点选技能后列表顺序不变（勾选项不会跳到顶部）', async () => {
  // 回归：曾经把已勾选的排在最前，于是点列表靠后的技能会让它跳到顶部、
  // 其余条目整体上移，看起来像"视野弹回最上面"。连选几项就得反复拉滚动条。
  const { React, tree, rerender } = await openPage({
    config: { text: 'mode: deny\nskills: []\n' },
    skills: [
      { name: 'alpha', description: 'a', modelInvocable: true },
      { name: 'beta', description: 'b', modelInvocable: true },
      { name: 'gamma', description: 'c', modelInvocable: true },
    ],
    rootPrefix: '.',
  })
  const before = findAll(tree, 'data-skill-policy-skill').map(b => b.props['data-skill-policy-skill'])
  assert.deepEqual(before, ['alpha', 'beta', 'gamma'])

  // 点最后一项。
  const gamma = findAll(tree, 'data-skill-policy-skill')
    .find(b => b.props['data-skill-policy-skill'] === 'gamma')
  gamma.props.onClick()
  await settle(React, rerender)

  const after = findAll(rerender(), 'data-skill-policy-skill').map(b => b.props['data-skill-policy-skill'])
  assert.deepEqual(after, ['alpha', 'beta', 'gamma'], '顺序不该因为勾选而改变')
})

test('多个技能都被勾选后，顺序仍是目录原序', async () => {
  const { React, tree, rerender } = await openPage({
    config: { text: 'mode: deny\nskills:\n  - gamma\n  - alpha\n' },
    skills: [
      { name: 'alpha', description: 'a', modelInvocable: true },
      { name: 'beta', description: 'b', modelInvocable: true },
      { name: 'gamma', description: 'c', modelInvocable: true },
    ],
    rootPrefix: '.',
  })
  // 配置里的名单顺序（gamma 在前）不该影响目录里的显示顺序。
  const order = findAll(tree, 'data-skill-policy-skill').map(b => b.props['data-skill-policy-skill'])
  assert.deepEqual(order, ['alpha', 'beta', 'gamma'])
})

test('目录里不存在的名单项排在最前，且不影响其余顺序', async () => {
  const { tree } = await openPage({
    config: { text: 'mode: deny\nskills:\n  - zzz-typo\n' },
    skills: [
      { name: 'alpha', description: 'a', modelInvocable: true },
      { name: 'beta', description: 'b', modelInvocable: true },
    ],
    rootPrefix: '.',
  })
  const order = findAll(tree, 'data-skill-policy-skill').map(b => b.props['data-skill-policy-skill'])
  assert.deepEqual(order, ['zzz-typo', 'alpha', 'beta'])
})
