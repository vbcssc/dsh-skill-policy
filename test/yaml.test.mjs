/**
 * `src/yaml.js` 的直接测试。
 *
 * 之前这个解析器只被 config / command 的测试间接覆盖，而它是个手写子集解析器——
 * 边界行为（缩进、空映射、混用形态、引号）出错时，症状会跑到很远的地方
 * （配置读不出来、面板显示空白），定位成本高。所以单独测。
 */
import assert from 'node:assert/strict'
import { join, dirname } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)))
const yaml = await import(pathToFileURL(join(ROOT, 'src', 'yaml.js')).href)

test('顶层键值', () => {
  assert.deepEqual(yaml.parseYaml('mode: deny\ndiagnose: true'), { mode: 'deny', diagnose: true })
})

test('块序列', () => {
  assert.deepEqual(yaml.parseYaml('skills:\n  - alpha\n  - beta'), { skills: ['alpha', 'beta'] })
})

test('流式序列', () => {
  assert.deepEqual(yaml.parseYaml('skills: [alpha, beta]'), { skills: ['alpha', 'beta'] })
})

test('一层嵌套映射', () => {
  const text = ['reloadSkills:', '  rk-screenshot: false', '  pdf-to-pages: true'].join('\n')
  assert.deepEqual(yaml.parseYaml(text), { reloadSkills: { 'rk-screenshot': false, 'pdf-to-pages': true } })
})

test('嵌套映射的键允许连字符', () => {
  assert.deepEqual(yaml.parseYaml('m:\n  a-b-c: true'), { m: { 'a-b-c': true } })
})

test('空值键是空数组（“一份空名单”）', () => {
  assert.deepEqual(yaml.parseYaml('skills:'), { skills: [] })
  // 嵌套情形同理：还没写任何子项时是空数组，由校验层收敛成空映射。
  assert.deepEqual(yaml.parseYaml('reloadSkills:'), { reloadSkills: [] })
})

test('空映射 {} 能读回空对象，不被当成字符串', () => {
  assert.deepEqual(yaml.parseYaml('reloadSkills: {}'), { reloadSkills: {} })
})

test('同层混用列表项与映射项会报错', () => {
  assert.throws(() => yaml.parseYaml('m:\n  - a\n  k: true'), /不能既写/)
  assert.throws(() => yaml.parseYaml('m:\n  k: true\n  - a'), /不能既写/)
})

test('已有直接值再挂缩进项会报错', () => {
  assert.throws(() => yaml.parseYaml('m: 3\n  k: true'), /缩进项/)
})

test('缩进项前面没有键会报错', () => {
  assert.throws(() => yaml.parseYaml('  k: true'), /缩进项/)
})

test('嵌套键重复会报错', () => {
  assert.throws(() => yaml.parseYaml('m:\n  a: true\n  a: false'), /键重复/)
})

test('注释与空行不影响结构', () => {
  const text = ['# 头部', '', 'mode: deny', '  ', 'skills:', '  # 中间注释', '  - alpha'].join('\n')
  assert.deepEqual(yaml.parseYaml(text), { mode: 'deny', skills: ['alpha'] })
})

test('缩进行尾的注释被剥掉', () => {
  assert.deepEqual(yaml.parseYaml('m:\n  a: true  # 说明'), { m: { a: true } })
})

test('引号里的真假值保持字符串', () => {
  assert.deepEqual(yaml.parseYaml('m:\n  a: "true"'), { m: { a: 'true' } })
})

test('未知的顶层键名形态会报错', () => {
  assert.throws(() => yaml.parseYaml('a-b: true'), /键名只能用/)
})

test('嵌套映射往返一致', () => {
  const config = {
    mode: 'deny',
    skills: ['alpha'],
    diagnose: true,
    reload: true,
    reloadSkills: { 'rk-screenshot': false, 'pdf-to-pages': true },
    reloadLimit: 3,
  }
  const text = yaml.stringifyYaml(config)
  assert.deepEqual(yaml.parseYaml(text), config)
})

test('空映射往返一致', () => {
  const config = { reloadSkills: {} }
  assert.deepEqual(yaml.parseYaml(yaml.stringifyYaml(config)), config)
})

test('特殊标量往返一致', () => {
  const config = { reloadSkills: { alpha: true, beta: false } }
  const text = yaml.stringifyYaml(config)
  assert.match(text, /alpha: true/)
  assert.match(text, /beta: false/)
})
