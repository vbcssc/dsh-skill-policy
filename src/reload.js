/**
 * 压缩后重载技能。
 *
 * 问题：技能正文进入模型请求的方式有两种——`skill` 工具的结果，和用户手打
 * `/技能名` 的注入手势。两者都只是**普通历史消息**，所以压缩会把它们一起压进摘要。
 * 模型于是"忘了"那个技能怎么做，而摘要里通常只留一句"用了某技能"。
 * 实测确认：压缩后可见 surface 里技能正文消失，但日志里仍在（`tool/call` 可回放）。
 *
 * 做法：观察 `compaction/end`，记下这次压缩涉及的会话；在该会话**下一次**
 * `agent/pre-step` 时，从日志里还原"压缩前加载过、且压缩后已不可见"的技能，重新
 * 取正文并以 `skill-reload` 来源注入一步。
 *
 * 为什么不直接 `agent.inject()`：压缩发生在 `agent/pre-step` 的瀑布中（`next()` 之前），
 * 此刻上下文正在组装，再塞一条会被丢弃或错位。放到下一步注入，位置稳定且可测。
 *
 * 为什么限定"压缩前加载过且已不可见"：全量重载会把压缩刚省下的 token 立刻还回去，
 * 越压越涨。只补真正丢掉的那几份。
 */

import { DEFAULT_RELOAD_LIMIT } from './config.js'


/**
 * 从会话日志里还原"压缩点之前加载过哪些技能"。
 *
 * 只认两种证据，二者都是模型或用户真实的加载动作：
 *   - `tool/call` 且 `name === 'skill'`，参数里带技能名（模型自己加载）；
 *   - `user/message` 且 `source.kind === 'skill-invocation'`（用户手打 `/技能名`）。
 *
 * 按加载顺序去重，后来的覆盖先前的（同一个技能只留最近一次）。
 * @param session - 会话，需支持 `seq` 与 `eventAt(seq)`。
 * @param limit - 压缩点之前不早于这个序号；缺省从头扫。
 * @returns 技能名数组，按最近加载排序（最近的在前）。
 */
export function loadedSkillNames(session, limit) {
  const order = []
  const upto = typeof limit === 'number' ? limit : session.seq
  for (let index = 0; index < upto; index++) {
    const event = session.eventAt(index)
    if (event === undefined || event === null) continue
    const name = skillNameOf(event)
    if (name === undefined) continue
    const seen = order.indexOf(name)
    if (seen !== -1) order.splice(seen, 1)
    order.unshift(name)
  }
  return order
}

/**
 * 从一个事件里读出它加载的技能名。
 * @param event - 会话事件。
 * @returns 技能名，或 undefined。
 */
function skillNameOf(event) {
  if (event.type === 'tool/call') {
    if (event.data?.name !== 'skill') return undefined
    const raw = event.data.arguments
    if (typeof raw !== 'string') return undefined
    try {
      const args = JSON.parse(raw)
      return typeof args?.name === 'string' && args.name !== '' ? args.name : undefined
    } catch {
      // 参数不是合法 JSON：那不是一次成功的加载手势，跳过。
      return undefined
    }
  }
  if (event.type === 'user/message') {
    const source = event.data?.source
    return source?.kind === 'skill-invocation' && typeof source.name === 'string' ? source.name : undefined
  }
  return undefined
}

/**
 * 当前可见历史里还有没有这个技能的正文。
 *
 * 用 `surface.nodes` 而不是整份日志：日志永远保留，压掉的只是可见性。判据是
 * 可见消息里能否找到该技能的 `<skill_content name="...">` 标记。
 * @param session - 会话。
 * @param name - 技能名。
 * @returns 正文仍在可见历史里时为 true。
 */
export function bodyVisible(session, name) {
  const marker = '<skill_content name="' + name + '"'
  for (const seq of session.surface.nodes) {
    const event = session.eventAt(seq)
    if (event === undefined || event === null) continue
    if (event.type !== 'user/message' && event.type !== 'tool/result') continue
    const blocks = event.data?.content
    if (!Array.isArray(blocks)) continue
    for (const block of blocks) {
      if (block?.type === 'text' && typeof block.text === 'string' && block.text.includes(marker)) return true
    }
  }
  return false
}

/**
 * 渲染一个技能的正文块。
 *
 * 逐字复刻宿主的 `renderSkillContent`：外仓插件不能 import harness 包（link 安装下
 * 它的依赖解析不到，实测 `ERR_MODULE_NOT_FOUND`），所以只能自己拼。形状必须一致——
 * 模型是按这个包装识别"这是技能正文"的。
 * @param skill - 至少含 name、provider、content。
 * @returns 完整的 `<skill_content>` 块。
 */
export function renderSkillBlock(skill) {
  const base = skill.resourceBase
  let hints
  if (base === undefined) {
    hints = [
      'Resources for this skill are managed by provider "' + escapeText(skill.provider) + '".',
      'Load referenced resources only as needed.',
    ]
  } else if (base.kind === 'directory') {
    hints = [
      'Base directory for this skill: ' + escapeText(base.path),
      'Resolve relative paths mentioned by this skill against the base directory before using them. Load referenced resources only as needed.',
    ]
  } else if (base.kind === 'url') {
    hints = [
      'Base URL for this skill: ' + escapeText(base.url),
      'Resolve relative URLs mentioned by this skill against the base URL before using them. Load referenced resources only as needed.',
    ]
  } else {
    hints = [
      'Resources for this skill are managed by provider "' + escapeText(skill.provider) + '".',
      'Load referenced resources only as needed.',
    ]
  }
  return [
    '<skill_content name="' + escapeAttr(skill.name) + '">',
    '<skill_resources>',
    ...hints,
    '</skill_resources>',
    '',
    '<skill_instructions>',
    skill.content,
    '</skill_instructions>',
    '</skill_content>',
  ].join('\n')
}

/**
 * 转义属性值。
 * @param value - 原始文本。
 * @returns 转义后的文本。
 */
function escapeAttr(value) {
  return String(value).replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;')
}

/**
 * 转义落在正文里的文本。
 * @param value - 原始文本。
 * @returns 转义后的文本。
 */
function escapeText(value) {
  return String(value).replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
}

/**
 * 造一条注入消息。
 *
 * 与宿主的 `createUserMessage` 同形：`{ id, role: 'user', content, source }`。
 * `source.kind` 用自有值 `skill-reload`，这样重载内容在历史里可辨识，也不会被
 * `tool-skill` 的 catalog 逻辑误认成用户手势。
 * @param text - 正文。
 * @param names - 本条消息重载的技能名。
 * @returns 可交给 `agent.inject()` 的消息。
 */
export function reloadMessage(text, names, randomUUID) {
  return {
    id: randomUUID(),
    role: 'user',
    content: [{ type: 'text', text }],
    source: { kind: 'skill-reload', names },
  }
}

/**
 * 把若干个技能正文拼成一条注入消息的文本。
 * @param skills - 已取到正文的技能（含 name/provider/content）。
 * @returns 完整文本。
 */
export function reloadText(skills) {
  return [
    '<system-reminder>',
    'Context compaction replaced earlier history, including instruction bodies you had loaded.',
    'These skill instructions were loaded before compaction and are still in effect; reload them here so their details are not lost:',
    '',
    ...skills.map(skill => renderSkillBlock(skill)),
    '</system-reminder>',
  ].join('\n')
}

/**
 * 决定这次压缩后要重载哪些技能。
 *
 * @param options - `{ session, load, limit, isHidden, shouldReload }`。
 *   `shouldReload(name)` 给出该技能是否允许重载（全局开关与逐技能覆盖合起来的结果）；
 *   缺省视为全部允许。`isHidden(name)` 判断它是否被本插件隐藏。
 * @returns 待注入的技能定义数组（已排除仍可见、取不到正文、以及被策略隐藏的）。
 */
export async function collectReloads(options) {
  const { session, load, limit = DEFAULT_RELOAD_LIMIT, isHidden, shouldReload } = options
  const candidates = loadedSkillNames(session)
  const picked = []
  for (const name of candidates) {
    if (picked.length >= limit) break
    // 正文仍在可见历史里：没被压掉，不必重复注入。
    if (bodyVisible(session, name)) continue
    // 被本插件遮蔽的技能不该悄悄复活——用户隐藏它是有意的。
    if (isHidden !== undefined && isHidden(name)) continue
    // 逐技能的开关在这里生效：关掉的技能即使被压掉也不补。
    if (shouldReload !== undefined && !shouldReload(name)) continue
    let skill
    try {
      skill = await load(name)
    } catch {
      // 技能可能已被删除或改名：跳过，不影响其它重载。
      continue
    }
    if (skill === undefined || skill === null || typeof skill.content !== 'string') continue
    picked.push(skill)
  }
  return picked
}

