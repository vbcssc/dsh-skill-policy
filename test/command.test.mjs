/**
 * 斜杠命令的行为测试：它是右侧栏面板唯一的写通道。
 */
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, test } from 'node:test'
import { COMMAND_NAME, handleCommand, registerCommand } from '../src/command.js'
import { BUILTIN_DEFAULTS, readWorkspaceConfig } from '../src/config.js'

const roots = []
after(() => {
  for (const dir of roots) rmSync(dir, { recursive: true, force: true })
})

/** 建一个临时项目（带 .git），返回目录。 */
function tempProject() {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-skill-policy-cmd-'))
  roots.push(dir)
  mkdirSync(join(dir, '.git'), { recursive: true })
  return dir
}

/** 造一个伪造的 command invocation。 */
function invocation(cwd) {
  return { agent: { session: { header: { cwd } } }, rawInput: '' }
}

/** 在给定工作区里跑一条命令。 */
async function run(cwd, raw) {
  const result = await handleCommand(invocation(cwd), raw)
  return { ...result, json: result.kind === 'success' ? JSON.parse(result.text) : undefined }
}

test('命令名与包内约定一致', () => {
  assert.equal(COMMAND_NAME, 'skill-policy')
})

test('没有工作目录时明确报错，不猜路径', async () => {
  const result = await handleCommand({ agent: {} }, 'show')
  assert.equal(result.kind, 'error')
  assert.match(result.text, /工作目录/)
})

test('show 在无配置文件时报告 exists=false 与默认值', async () => {
  const project = tempProject()
  const { kind, json } = await run(project, 'show')
  assert.equal(kind, 'success')
  assert.equal(json.exists, false)
  assert.deepEqual(json.config, BUILTIN_DEFAULTS)
})

test('无参数等价于 show', async () => {
  const project = tempProject()
  const { json } = await run(project, '')
  assert.deepEqual(json.config, BUILTIN_DEFAULTS)
})

test('set 写出配置文件，内容能被插件读回', async () => {
  const project = tempProject()
  const { kind, json } = await run(project, 'set {"mode":"deny","skills":["alpha","beta"]}')
  assert.equal(kind, 'success')
  const read = readWorkspaceConfig(project)
  assert.equal(read.exists, true)
  assert.equal(read.config.mode, 'deny')
  assert.deepEqual(read.config.skills, ['alpha', 'beta'])
  assert.deepEqual(json.config.skills, ['alpha', 'beta'])
})

test('set 只合并给出的键，未提的键保持原值', async () => {
  const project = tempProject()
  await run(project, 'set {"mode":"deny","skills":["alpha"]}')
  // 只改 skills，mode 与 diagnose 应保持上一次的值。
  await run(project, 'set {"skills":["beta"]}')
  const read = readWorkspaceConfig(project)
  assert.equal(read.config.mode, 'deny')
  assert.deepEqual(read.config.skills, ['beta'])
  assert.equal(read.config.diagnose, true)
})

test('set 能切到 allow 模式', async () => {
  const project = tempProject()
  await run(project, 'set {"mode":"allow","skills":["only-this"]}')
  assert.equal(readWorkspaceConfig(project).config.mode, 'allow')
})

test('set 拒绝非法 JSON 且不写文件', async () => {
  const project = tempProject()
  const result = await run(project, 'set {oops}')
  assert.equal(result.kind, 'error')
  assert.match(result.text, /JSON/)
  assert.equal(existsSync(join(project, '.dsh')), false)
})

test('set 拒绝未知键并点名', async () => {
  const project = tempProject()
  const result = await run(project, 'set {"enabled":true}')
  assert.equal(result.kind, 'error')
  assert.match(result.text, /enabled/)
})

test('set 拒绝非法技能名，且不把坏值写进文件', async () => {
  const project = tempProject()
  const result = await run(project, 'set {"skills":["Bad Name"]}')
  assert.equal(result.kind, 'error')
  assert.equal(existsSync(join(project, '.dsh', 'skill-policy', 'config.yml')), false)
})

test('set 拒绝非法 mode', async () => {
  const project = tempProject()
  const result = await run(project, 'set {"mode":"off"}')
  assert.equal(result.kind, 'error')
  assert.match(result.text, /deny/)
})

test('set 拒绝非对象参数', async () => {
  const project = tempProject()
  for (const bad of ['[1,2]', '"text"', '42']) {
    const result = await run(project, 'set ' + bad)
    assert.equal(result.kind, 'error', bad)
  }
})

test('set 保留文件开头的注释块', async () => {
  const project = tempProject()
  const dir = join(project, '.dsh', 'skill-policy')
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, 'config.yml'), '# 这是给我自己看的说明\n# 第二行\nmode: deny\nskills: []\n')
  await run(project, 'set {"skills":["alpha"]}')
  const text = readFileSync(join(dir, 'config.yml'), 'utf8')
  assert.match(text, /# 这是给我自己看的说明/)
  assert.match(text, /# 第二行/)
  assert.match(text, /alpha/)
})

test('reset 删除文件，回到"不启用"', async () => {
  const project = tempProject()
  await run(project, 'set {"skills":["alpha"]}')
  assert.equal(readWorkspaceConfig(project).exists, true)
  const { kind, json } = await run(project, 'reset')
  assert.equal(kind, 'success')
  assert.equal(json.exists, false)
  assert.equal(readWorkspaceConfig(project).exists, false)
})

test('reset 在本来就没有文件时也成功', async () => {
  const project = tempProject()
  const { kind } = await run(project, 'reset')
  assert.equal(kind, 'success')
})

test('不认识的子命令给出用法提示', async () => {
  const project = tempProject()
  const result = await run(project, 'delete')
  assert.equal(result.kind, 'error')
  assert.match(result.text, /show \| set <json> \| reset/)
})

test('set 缺参数时给出用法提示', async () => {
  const project = tempProject()
  const result = await run(project, 'set')
  assert.equal(result.kind, 'error')
  assert.match(result.text, /show \| set <json> \| reset/)
})

test('set 写出的文件在子目录开会话时同样被读到', async () => {
  const project = tempProject()
  const nested = join(project, 'pkg', 'deep')
  mkdirSync(nested, { recursive: true })
  await run(project, 'set {"skills":["alpha"]}')
  assert.deepEqual(readWorkspaceConfig(nested).config.skills, ['alpha'])
})

test('registerCommand 通过 ctx.effect 注册命令', () => {
  const registered = []
  const ctx = {
    commands: { register: definition => { registered.push(definition); return () => {} } },
    effect: run => run(),
  }
  registerCommand(ctx)
  assert.equal(registered.length, 1)
  assert.equal(registered[0].name, 'skill-policy')
  assert.equal(typeof registered[0].handler, 'function')
})


test('set 能写入 reloadSkills 映射，并原样读回', async () => {
  const project = tempProject()
  const { kind } = await run(project, 'set {"reloadSkills":{"rk-screenshot":false,"pdf-to-pages":true}}')
  assert.equal(kind, 'success')
  const read = readWorkspaceConfig(project)
  assert.deepEqual(read.config.reloadSkills, { 'rk-screenshot': false, 'pdf-to-pages': true })
})

test('set 拒绝非布尔的 reloadSkills 取值，且不写文件', async () => {
  const project = tempProject()
  // 失败时 `run` 不解析 json，答复正文在 text 里。
  const { kind, text } = await run(project, 'set {"reloadSkills":{"alpha":"yes"}}')
  assert.equal(kind, 'error')
  assert.match(text, /true 或 false/)
  assert.equal(readWorkspaceConfig(project).exists, false)
})

test('set 只改 reloadSkills 时，其余键保持原值', async () => {
  const project = tempProject()
  await run(project, 'set {"mode":"allow","skills":["alpha"]}')
  await run(project, 'set {"reloadSkills":{"alpha":false}}')
  const read = readWorkspaceConfig(project)
  assert.equal(read.config.mode, 'allow')
  assert.deepEqual(read.config.skills, ['alpha'])
  assert.deepEqual(read.config.reloadSkills, { alpha: false })
})

test('set 把 reloadSkills 清空后，文件里不留残项', async () => {
  const project = tempProject()
  await run(project, 'set {"reloadSkills":{"alpha":false}}')
  await run(project, 'set {"reloadSkills":{}}')
  const read = readWorkspaceConfig(project)
  assert.deepEqual(read.config.reloadSkills, {})
})
