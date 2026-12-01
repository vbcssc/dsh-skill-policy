/**
 * config.js 的行为测试：默认值、校验、名单解析、项目根定位。
 */
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, test } from 'node:test'
import {
  BUILTIN_DEFAULTS,
  configPathFor,
  findProjectRoot,
  readWorkspaceConfig,
  resolvePolicy,
  validateConfig,
} from '../src/config.js'

const roots = []
after(() => {
  for (const dir of roots) rmSync(dir, { recursive: true, force: true })
})

/** 建一个临时项目目录，返回路径。 */
function tempProject() {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-skill-policy-'))
  roots.push(dir)
  return dir
}

test('缺省配置返回全部默认值', () => {
  const result = validateConfig(undefined)
  assert.equal(result.ok, true)
  assert.deepEqual(result.value, BUILTIN_DEFAULTS)
})

test('默认值本身通过校验（默认值必须自洽）', () => {
  assert.equal(validateConfig(BUILTIN_DEFAULTS).ok, true)
})

test('未知键被拒绝并点名', () => {
  const result = validateConfig({ nope: 1 })
  assert.equal(result.ok, false)
  assert.match(result.issues[0].message, /nope/)
  assert.deepEqual(result.issues[0].path, ['nope'])
})

test('mode 只接受 deny 与 allow', () => {
  assert.equal(validateConfig({ mode: 'deny' }).ok, true)
  assert.equal(validateConfig({ mode: 'allow' }).ok, true)
  assert.equal(validateConfig({ mode: 'off' }).ok, false)
})

test('技能名必须是 kebab-case 且不重复', () => {
  assert.equal(validateConfig({ skills: ['good-name'] }).ok, true)
  assert.equal(validateConfig({ skills: ['Bad Name'] }).ok, false)
  assert.equal(validateConfig({ skills: ['a', 'a'] }).ok, false)
  assert.equal(validateConfig({ skills: 'not-a-list' }).ok, false)
})

test('diagnose 必须是布尔', () => {
  assert.equal(validateConfig({ diagnose: false }).ok, true)
  assert.equal(validateConfig({ diagnose: 'yes' }).ok, false)
})

test('deny 模式只隐藏名单里确实存在的技能', () => {
  const config = { ...BUILTIN_DEFAULTS, mode: 'deny', skills: ['a', 'typo'] }
  const result = resolvePolicy(['a', 'b'], config)
  assert.deepEqual(result.hidden, ['a'])
  assert.deepEqual(result.missing, ['typo'])
})

test('allow 模式隐藏名单之外的一切', () => {
  const config = { ...BUILTIN_DEFAULTS, mode: 'allow', skills: ['a', 'typo'] }
  const result = resolvePolicy(['a', 'b', 'c'], config)
  assert.deepEqual(result.hidden, ['b', 'c'])
  assert.deepEqual(result.missing, ['typo'])
})

test('allow 模式里名单为空时隐藏全部', () => {
  const config = { ...BUILTIN_DEFAULTS, mode: 'allow', skills: [] }
  assert.deepEqual(resolvePolicy(['a', 'b'], config).hidden, ['a', 'b'])
})

test('deny 模式里名单为空时一个也不隐藏', () => {
  const config = { ...BUILTIN_DEFAULTS, mode: 'deny', skills: [] }
  assert.deepEqual(resolvePolicy(['a', 'b'], config).hidden, [])
})

test('项目根取最近的含 .git 的祖先', () => {
  const root = tempProject()
  mkdirSync(join(root, '.git'), { recursive: true })
  const nested = join(root, 'src', 'deep')
  mkdirSync(nested, { recursive: true })
  assert.equal(findProjectRoot(nested), root)
})

test('没有 .git 时项目根就是 cwd 本身', () => {
  const root = tempProject()
  const nested = join(root, 'a', 'b')
  mkdirSync(nested, { recursive: true })
  assert.equal(findProjectRoot(nested), nested)
})

test('配置文件路径挂在项目根上，不在 cwd 上', () => {
  const root = tempProject()
  mkdirSync(join(root, '.git'), { recursive: true })
  const nested = join(root, 'pkg', 'sub')
  mkdirSync(nested, { recursive: true })
  assert.equal(configPathFor(nested), join(root, '.dsh', 'skill-policy', 'config.yml'))
})

test('文件不存在时报告 exists=false 且用默认值', () => {
  const root = tempProject()
  const read = readWorkspaceConfig(root)
  assert.equal(read.exists, false)
  assert.equal(read.error, undefined)
  assert.deepEqual(read.config, BUILTIN_DEFAULTS)
})

test('读得懂块序列与流式序列两种写法', () => {
  const root = tempProject()
  const dir = join(root, '.dsh', 'skill-policy')
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, 'config.yml'), 'mode: deny\nskills:\n  - alpha\n  - beta\ndiagnose: true\n')
  assert.deepEqual(readWorkspaceConfig(root).config.skills, ['alpha', 'beta'])

  writeFileSync(join(dir, 'config.yml'), 'mode: deny\nskills: [gamma, delta]\n')
  assert.deepEqual(readWorkspaceConfig(root).config.skills, ['gamma', 'delta'])
})

test('只有 skills: 一行时是空名单', () => {
  const root = tempProject()
  const dir = join(root, '.dsh', 'skill-policy')
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, 'config.yml'), 'mode: deny\nskills:\n')
  assert.deepEqual(readWorkspaceConfig(root).config.skills, [])
})

test('写坏的 YAML 报告错误并回落默认值', () => {
  const root = tempProject()
  const dir = join(root, '.dsh', 'skill-policy')
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, 'config.yml'), 'mode: deny\n  bad-indent: 1\n')
  const read = readWorkspaceConfig(root)
  assert.equal(read.exists, true)
  assert.match(read.error, /YAML/)
  // 坏配置按"未配置"处理，隐藏名单为空，而不是把技能全藏掉。
  assert.deepEqual(read.config.skills, [])
})

test('未知键让整份配置被拒绝并说明原因', () => {
  const root = tempProject()
  const dir = join(root, '.dsh', 'skill-policy')
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, 'config.yml'), 'mode: deny\nenabled: true\n')
  const read = readWorkspaceConfig(root)
  assert.match(read.error, /enabled/)
})

test('reloadSkills 接受“技能名: 布尔”的映射', () => {
  const result = validateConfig({ reloadSkills: { 'rk-screenshot': false, 'pdf-to-pages': true } })
  assert.equal(result.ok, true)
  assert.deepEqual(result.value.reloadSkills, { 'rk-screenshot': false, 'pdf-to-pages': true })
})

test('reloadSkills 的空数组视为“一项覆盖都没写”', () => {
  // `reloadSkills:` 单独一行解析出来就是 []，不该报错。
  const result = validateConfig({ reloadSkills: [] })
  assert.equal(result.ok, true)
  assert.deepEqual(result.value.reloadSkills, {})
})

test('reloadSkills 的键必须是 kebab-case', () => {
  const result = validateConfig({ reloadSkills: { Bad_Name: true } })
  assert.equal(result.ok, false)
  assert.match(result.issues[0].message, /kebab-case/)
})

test('reloadSkills 的值必须是布尔', () => {
  const result = validateConfig({ reloadSkills: { alpha: 'no' } })
  assert.equal(result.ok, false)
  assert.match(result.issues[0].message, /true 或 false/)
})

test('reloadSkills 不是映射时报错', () => {
  const result = validateConfig({ reloadSkills: 'alpha' })
  assert.equal(result.ok, false)
})

test('默认配置里的 reloadSkills 不被校验改写（不污染内置默认值）', () => {
  const before = JSON.stringify(BUILTIN_DEFAULTS.reloadSkills)
  const result = validateConfig({ reloadSkills: { alpha: false } })
  result.value.reloadSkills.alpha = true
  assert.equal(JSON.stringify(BUILTIN_DEFAULTS.reloadSkills), before)
})
