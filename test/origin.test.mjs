/**
 * 技能来源归类。
 *
 * 为什么需要：右侧栏面板列出的是"这个会话可见的技能"，其中有些（例如
 * `diagnose-windows-sandbox-acl`，由宿主的 `sandbox-local` 在 Windows 上注册）**在磁盘
 * 上没有工作区文件**——它们来自包内 assets。不显示来源时，名字看起来像幽灵条目，
 * 用户只能来问"这个为什么会出现"。
 *
 * `remote.skills.list` 不返回 `source`（host 内部有，但 remote 把它丢掉了），所以只能
 * 用每条的 `path` 落点反推。这里固定这套判据。
 */
import assert from 'node:assert/strict'
import { join, win32 } from 'node:path'
import { test } from 'node:test'
import { pathToFileURL } from 'node:url'
import { dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)))
const mod = await import(pathToFileURL(join(ROOT, 'src', 'client', 'remote-read.js')).href)

/** 造一个 `remote.skills.list` 的成功答复。 */
function listOf(skills) {
  return async () => ({ ok: true, value: { skills } })
}

/**
 * 造一个 stat：按 cwd 解析相对路径，只有存在的才是 ok。
 *
 * 必须照真实语义解析相对路径（`../` 真的向上走），否则"深层子目录"那条会假通过：
 * 用 `endsWith` 匹配的话，任何前缀都能命中。也用 win32 而非 posix——测试里的路径是
 * 带盘符的 Windows 路径，`posix.resolve` 会把它当成相对路径拼到进程 cwd 上。
 */
function statOf(existing, cwd) {
  const set = new Set(existing.map(path => path.replace(/\\/g, '/')))
  return async (sessionId, path) => {
    const resolved = win32.resolve(cwd, path).replace(/\\/g, '/')
    if (set.has(resolved)) return { ok: true, value: { absolutePath: resolved } }
    return { ok: false, error: { code: 'workspace-file/not-found' } }
  }
}

test('项目根下的技能算「工作区」', async () => {
  const project = 'D:/ws/proj'
  const listed = await mod.readSkillCatalog(
    listOf([{ name: 'alpha', description: 'a', modelInvocable: true, path: project + '/.dsh/skills/alpha/SKILL.md' }]),
    's1', undefined, project, 0,
  )
  assert.deepEqual(listed.skills.map(skill => skill.origin), ['project'])
})

test('用户目录下的技能算「用户」', async () => {
  const listed = await mod.readSkillCatalog(
    listOf([{ name: 'alpha', description: 'a', modelInvocable: true, path: 'C:/Users/me/.dsh/skills/alpha/SKILL.md' }]),
    's1', undefined, 'D:/ws/proj', 0,
  )
  assert.deepEqual(listed.skills.map(skill => skill.origin), ['user'])
})

test('没有路径、磁盘上也找不到的技能算「内置」', async () => {
  const listed = await mod.readSkillCatalog(
    listOf([{ name: 'diagnose-windows-sandbox-acl', description: 'd', modelInvocable: true }]),
    's1', statOf([], 'D:/ws/proj'), 'D:/ws/proj', 0,
  )
  assert.deepEqual(listed.skills.map(skill => skill.origin), ['bundled'])
})

test('缺 path 时会用 stat 找到真实位置，并归类为工作区', async () => {
  const project = 'D:/ws/proj'
  const listed = await mod.readSkillCatalog(
    listOf([{ name: 'alpha', description: 'a', modelInvocable: true }]),
    's1',
    // 只有项目根下那份存在；相对路径 `./` 前缀对应 depth 0。
    statOf([project + '/.dsh/skills/alpha/SKILL.md'], project),
    project, 0,
  )
  assert.equal(listed.skills[0].origin, 'project')
  assert.equal(listed.skills[0].path, project + '/.dsh/skills/alpha/SKILL.md')
})

test('深层子目录用 ../ 探测到项目根，仍算工作区', async () => {
  const project = 'D:/ws/proj'
  const listed = await mod.readSkillCatalog(
    listOf([{ name: 'alpha', description: 'a', modelInvocable: true }]),
    's1',
    statOf([project + '/.dsh/skills/alpha/SKILL.md'], project + '/sub/dir'),
    project, 2,
  )
  assert.equal(listed.skills[0].origin, 'project')
})

test('projectRootOf 从配置文件绝对路径反推项目根', () => {
  assert.equal(mod.projectRootOf('D:/ws/proj/.dsh/skill-policy/config.yml'), 'D:/ws/proj')
  assert.equal(mod.projectRootOf('/home/me/proj/.dsh/skill-policy/config.yml'), '/home/me/proj')
  // 相对路径不做推断：调用方据此不归类。
  assert.equal(mod.projectRootOf('../.dsh/skill-policy/config.yml'), '')
})

test('classifyOrigin 不把用户目录误判成工作区', () => {
  const roots = ['D:/ws/proj/.dsh/skills', 'D:/ws/proj/.agents/skills']
  assert.equal(mod.classifyOrigin('D:/ws/proj/.dsh/skills/a/SKILL.md', roots), 'project')
  assert.equal(mod.classifyOrigin('C:/Users/me/.dsh/skills/a/SKILL.md', roots), 'user')
  assert.equal(mod.classifyOrigin('', roots), 'bundled')
  // 前缀相似但不在其下：不该算工作区。
  assert.equal(mod.classifyOrigin('D:/ws/proj-other/.dsh/skills/a/SKILL.md', roots), 'user')
})
