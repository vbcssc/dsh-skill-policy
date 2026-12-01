/**
 * 面板的两条读通道，都不产生会话事件。
 *
 *   - `remote.skills.list({ sessionId })`：宿主按这个会话的 cwd 与预设作用域
 *     组装出的技能目录。用它而不是自己去列目录，是为了让面板看到的与实际生效的
 *     完全一致——包括预设层挂进来的技能。
 *   - `remote.workspaceFiles.read`：读配置文件正文。
 *
 * 向上找项目根的做法：`workspaceFiles` 的路径参数按会话 cwd 解析（宿主用
 * `fs.resolve(path, { cwd: header.cwd })`），而且允许越出 cwd。所以不必知道 cwd
 * 的绝对值——用 `.`、`..`、`../..` 逐级探测 `.git/HEAD`，第一个命中的深度就是
 * 项目根。`.git` 可能是目录（普通仓库）也可能是文件（worktree），两者都有 HEAD。
 *
 * 为什么读不走斜杠命令：宿主把每个被接纳的命令都写进接收方会话日志，而面板每切
 * 一次会话就要重读，走命令会在每个会话里各留一行记录。写仍然只能走命令：宿主
 * 没有写文件的 Remote。
 *
 * 本文件是浏览器半边的源码片段，由 scripts/build-client.mjs 按序内联。
 */

/** 配置目录（相对项目根），与宿主 src/config.js 的 CONFIG_DIR 一致。 */
const CONFIG_DIR_NAME = '.dsh/skill-policy'

/** 配置文件名，与宿主一致。 */
const CONFIG_FILE_NAME = 'config.yml'

/** 一次读取的行数上限：配置文件很短，一页够用。 */
export const CONFIG_READ_LIMIT = 2000

/** 向上探测项目根的层数上限。深层 monorepo 也不会超过这个数。 */
const MAX_UP_LEVELS = 12

/** 判断是不是普通对象。 */
function isPlainObject(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/**
 * 第 depth 层的相对前缀：0 层是 `.`，1 层是 `..`，依此类推。
 * @param depth - 向上层数。
 * @returns 相对路径前缀。
 */
function upPrefix(depth) {
  if (depth === 0) return '.'
  return new Array(depth).fill('..').join('/')
}

/**
 * 拼出某层上的配置相对路径。
 * @param depth - 向上层数。
 * @returns 例如 `../.dsh/skill-policy/config.yml`。
 */
export function configPathAt(depth) {
  return upPrefix(depth) + '/' + CONFIG_DIR_NAME + '/' + CONFIG_FILE_NAME
}

/**
 * 一个技能可能所在的候选路径，按优先级从近到远。
 *
 * 与 `skill-filesystem` 的根目录构造同序：项目根的 `.dsh/skills`、`.agents/skills`
 * 先于用户目录。相对路径按会话 cwd 解析，所以先向上逐层探测项目根，再补用户目录。
 * @param name - 技能名。
 * @param depth - 项目根在 cwd 之上几层。
 * @returns 相对路径列表，形如 `../.dsh/skills/foo/SKILL.md`。
 */
export function skillCandidates(name, depth) {
  const bases = []
  for (let level = depth; level >= 0; level--) {
    bases.push(upPrefix(level) + '/.dsh/skills', upPrefix(level) + '/.agents/skills')
  }
  const paths = []
  for (const base of bases) paths.push(base + '/' + name + '/SKILL.md', base + '/' + name + '.md')
  return paths
}

/**
 * 找出项目根相对会话 cwd 的深度。
 *
 * 找不到任何 `.git` 时返回 0——与宿主的判据一致（没有 .git 就把 cwd 当项目根）。
 * @param stat - 注入的 `(sessionId, path) => Promise<result>`，即 workspaceFiles.stat。
 * @param sessionId - 目标会话；相对路径按它的 cwd 解析。
 * @returns 项目根在 cwd 之上几层。
 */
export async function findRootDepth(stat, sessionId) {
  for (let depth = 0; depth <= MAX_UP_LEVELS; depth++) {
    try {
      const result = await stat(sessionId, upPrefix(depth) + '/.git/HEAD')
      if (result !== undefined && result !== null && result.ok === true) return depth
    } catch {
      // 读不到就继续往上：探测失败不是错误，只是这一层不是项目根。
    }
  }
  return 0
}

/**
 * 读本工作区的策略配置。
 *
 * `workspaceFiles.stat` 只认文件不认目录，所以在每一层上探测的是 `.git/HEAD`。
 * 读不到配置文件（还没配置过）是正常状态，返回 `exists: false` 而不是错误。
 * @param read - 注入的 `(sessionId, path) => Promise<result>`，即 workspaceFiles.read。
 * @param stat - 注入的 `(sessionId, path) => Promise<result>`，即 workspaceFiles.stat。
 * @param sessionId - 目标会话；相对路径按它的 cwd 解析。
 * @returns `{ok: true, snapshot}` 或 `{ok: false, key, detail}`。
 */
export async function readPolicySnapshot(read, stat, sessionId) {
  const depth = await findRootDepth(stat, sessionId)
  const relative = configPathAt(depth)
  let result
  try {
    result = await read(sessionId, relative)
  } catch (error) {
    return { ok: false, key: 'error.unreachable', detail: String(error?.message ?? error) }
  }
  if (result === undefined || result === null) return { ok: false, key: 'error.commandFailed' }
  if (result.ok !== true) {
    // not-found 是正常状态：这个工作区还没配置，等同于不启用。
    if (result.error?.code === 'workspace-file/not-found') {
      return { ok: true, snapshot: emptySnapshot(relative, depth) }
    }
    const detail = String(result.error?.message ?? result.error?.code ?? '')
    return { ok: false, key: 'error.unreachable', detail }
  }
  const file = result.value
  const absolute = typeof file.absolutePath === 'string' ? file.absolutePath : relative
  let parsed
  try {
    parsed = parseYaml(file.text)
  } catch (error) {
    // 文件写坏时不能假装没有配置：那会让人以为设置丢了。原文仍给人改文件用。
    const snapshot = emptySnapshot(absolute, depth)
    snapshot.exists = true
    snapshot.text = file.text
    snapshot.error = String(error?.message ?? error)
    return { ok: true, snapshot }
  }
  return {
    ok: true,
    snapshot: {
      file: absolute,
      relative,
      depth,
      root: projectRootOf(absolute),
      exists: true,
      text: file.text,
      config: normalizeConfig(isPlainObject(parsed) ? parsed : {}),
      error: undefined,
    },
  }
}

/**
 * 没有配置文件时的快照。
 * @param file - 用于显示的文件路径。
 * @param depth - 项目根相对 cwd 的深度。
 * @returns 与读取成功同形的快照。
 */
function emptySnapshot(file, depth) {
  return {
    file,
    relative: configPathAt(depth),
    depth,
    root: projectRootOf(file),
    exists: false,
    text: '',
    config: { mode: 'deny', skills: [], diagnose: true, reload: false, reloadLimit: 3, reloadSkills: {} },
    error: undefined,
  }
}

/**
 * 从配置文件的绝对路径反推项目根。
 *
 * 配置文件固定在 `<根>/.dsh/skill-policy/config.yml`，所以砍掉最后三段
 * （`config.yml`、`skill-policy`、`.dsh`）即可。
 * @param file - 配置文件的绝对路径，或相对路径。
 * @returns 项目根的绝对路径，或空串（路径不是绝对路径时）。
 */
export function projectRootOf(file) {
  if (typeof file !== 'string' || file === '') return ''
  const normalized = file.replace(/\\/g, '/')
  if (!normalized.startsWith('/') && !/^[A-Za-z]:\//.test(normalized)) return ''
  return normalized.split('/').slice(0, -3).join('/')
}

/**
 * 把解析出来的映射收敛成面板认得的形状。
 *
 * 不在这里报错：非法值由宿主的校验器负责，面板只显示它能显示的部分，免得一个
 * 手写的小错误让整页空白。
 * @param parsed - 解析结果。
 * @returns `{mode, skills, diagnose, reload, reloadLimit, reloadSkills}`。
 */
export function normalizeConfig(parsed) {
  const mode = parsed.mode === 'allow' ? 'allow' : 'deny'
  const skills = Array.isArray(parsed.skills)
    ? parsed.skills.filter(item => typeof item === 'string')
    : []
  // reloadLimit 缺省与宿主 BUILTIN_DEFAULTS 一致（3）；面板只接受非负整数，
  // 其余（手写的负数、字符串）退回默认，由真正的校验器去报错。
  const limit = parsed.reloadLimit
  const reloadLimit = Number.isInteger(limit) && limit >= 0 ? limit : 3
  // reloadSkills 只保留“技能名: 布尔”的项；手写坏了的项直接丢弃，由真正的校验器报错。
  const overrides = {}
  const raw = parsed.reloadSkills
  if (raw !== null && typeof raw === 'object' && !Array.isArray(raw)) {
    for (const [name, flag] of Object.entries(raw)) {
      if (typeof flag === 'boolean') overrides[name] = flag
    }
  }
  return { mode, skills, diagnose: parsed.diagnose !== false, reload: parsed.reload === true, reloadLimit, reloadSkills: overrides }
}

/**
 * 按绝对路径落点判断一个技能来自工作区、用户目录还是宿主内置。
 *
 * 判据取自 `skill-filesystem` 的根目录构造：项目根下 `.dsh/skills`、`.agents/skills`
 * 是工作区级；`~/.dsh/skills`、`~/.agents/skills` 是用户级。内置技能由包自己注册
 * （例如 `sandbox-windows-acl` 把资源复制到临时目录），路径落在两者之外。
 * @param skillPath - 技能的指令文件绝对路径（`SkillEntry.path`）。
 * @param roots - 工作区根目录前缀（已由项目根展开）。
 * @returns 来源分类。
 */
export function classifyOrigin(skillPath, roots) {
  if (typeof skillPath !== 'string' || skillPath === '') return 'bundled'
  const normalized = skillPath.replace(/\\/g, '/')
  for (const prefix of roots) {
    if (prefix !== '' && normalized.startsWith(prefix)) return 'project'
  }
  // 用户级根目录形如 `<home>/.dsh/skills` 或 `<home>/.agents/skills`。
  if (/\/(?:\.dsh|\.agents)\/(?:agents\/)?skills\//.test(normalized)) return 'user'
  return 'bundled'
}

/**
 * 读这个会话可见的技能目录，并标出每条的来源。
 *
 * @param list - 注入的 `(sessionId) => Promise<result>`，即 remote.skills.list。
 * @param sessionId - 目标会话。
 * @param locate - 可选 `(sessionId, path) => Promise<stat 结果>`；给了就顺便把技能
 *   的绝对路径解析出来，用于判断来源。缺省时不额外发请求。
 * @param projectRoot - 项目根的绝对路径，用于把技能归到工作区。
 * @param depth - 项目根在 cwd 之上几层，用于构造候选路径。
 * @returns `{ok: true, skills}` 或 `{ok: false, detail}`。
 */
export async function readSkillCatalog(list, sessionId, locate, projectRoot, depth) {
  let result
  try {
    result = await list(sessionId)
  } catch (error) {
    return { ok: false, detail: String(error?.message ?? error) }
  }
  if (result === undefined || result === null) return { ok: false, detail: 'no result' }
  if (result.ok !== true) {
    return { ok: false, detail: String(result.error?.message ?? result.error?.code ?? '') }
  }
  const skills = Array.isArray(result.value?.skills) ? result.value.skills : []
  const entries = skills
    .filter(entry => isPlainObject(entry) && typeof entry.name === 'string')
    .map(entry => ({
      name: entry.name,
      description: typeof entry.description === 'string' ? entry.description : '',
      modelInvocable: entry.modelInvocable !== false,
      path: typeof entry.path === 'string' ? entry.path : undefined,
    }))

  const roots = []
  if (typeof projectRoot === 'string' && projectRoot !== '') {
    const base = projectRoot.replace(/\\/g, '/').replace(/\/+$/, '')
    for (const name of ['.dsh/skills', '.agents/skills']) roots.push(base + '/' + name)
  }
  const level = typeof depth === 'number' && depth >= 0 ? depth : 0

  // 来源只影响显示：探测失败就按内置处理，不额外报错，免得一条技能毁掉整页。
  if (locate !== undefined) {
    await Promise.all(entries.map(async entry => {
      if (entry.path !== undefined) return
      const found = await locateSkillPath(locate, sessionId, entry.name, level)
      if (found !== undefined) entry.path = found
    }))
  }
  for (const entry of entries) entry.origin = classifyOrigin(entry.path, roots)

  return {
    ok: true,
    skills: entries.sort((left, right) => left.name < right.name ? -1 : left.name > right.name ? 1 : 0),
  }
}

/**
 * 找一个技能指令文件的实际位置。
 *
 * `remote.skills.list` 只对文件系统 provider 的技能给 `path`；内置技能没有，于是
 * 逐个候选根目录 stat 一次。stat 只认文件，所以路径都指向 SKILL.md。
 * @param stat - 注入的 `(sessionId, path) => Promise<stat 结果>`。
 * @param sessionId - 目标会话。
 * @param name - 技能名。
 * @param depth - 项目根在 cwd 之上几层。
 * @returns 绝对路径，或 undefined（宿主内置，磁盘上没有）。
 */
async function locateSkillPath(stat, sessionId, name, depth) {
  for (const candidate of skillCandidates(name, depth)) {
    try {
      const result = await stat(sessionId, candidate)
      if (result !== undefined && result !== null && result.ok === true) return result.value?.absolutePath
    } catch {
      // 探测失败只说明这里没有这个技能，继续看下一个根。
    }
  }
  return undefined
}


/**
 * 名单里写了、但技能目录里没有的名字。
 *
 * 这是面板上的"双向诊断"：名单有、磁盘没有。反过来（磁盘有、名单没写）在 deny
 * 模式下是常态，不该提示。
 * @param listed - 配置文件里的名单。
 * @param catalog - 实际存在的技能名。
 * @returns 找不到的名字。
 */
export function missingFromCatalog(listed, catalog) {
  const present = new Set(Array.isArray(catalog) ? catalog : [])
  return (Array.isArray(listed) ? listed : []).filter(name => !present.has(name))
}

/**
 * 技能名是否是合法形状。与宿主的校验规则一致：kebab-case。
 * @param name - 待检查的名字。
 * @returns 合法时为 true。
 */
export function isValidSkillName(name) {
  return /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(String(name ?? ''))
}
