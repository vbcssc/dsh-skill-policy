/**
 * 浏览器半边：把「技能遮蔽」注册成右侧栏的一个 tab 类型，并把正文挂到 keyed 席位。
 *
 * 右侧栏的类型注册是两段式，缺一不可：
 *   1. ctx.sidebarRightTabs.register —— 声明类型本身（id、kind、标题）；
 *   2. ctx.slots.register({ name: 'sidebar.right.pane.tab', key: <类型 id> }) —— 正文。
 * 第二步的 key 是「类型 id」而不是 kind：一个 kind 可能被外部 extension 接管，
 * id 才唯一。两段都放进 ctx.effect，注册就与这个插件的生命周期一致。
 *
 * 通道函数在 apply 的闭包里建一次，不在 inject 里现造：inject 每次渲染都会被调用，
 * 在里面写箭头函数等于每次都给出新的函数身份，页面把它放进了 useEffect 依赖数组，
 * 身份一变就重跑——每渲染一次就重读一遍配置。
 *
 * 本文件是浏览器半边的源码片段，由 scripts/build-client.mjs 按序内联。
 */

/** 类型 id：也是 keyed 席位的分派键，必须等于包名。 */
const TYPE_ID = 'dsh-skill-policy'

/** tab kind：openTab 时用它命名。 */
const TAB_KIND = 'skill-policy'

/**
 * 需要的服务：两个注册表、字典、命令通道（remote + remote.commands）、
 * 技能目录 Remote、文件读取 Remote，以及右侧栏导航控制器。
 */
export const inject = [
  'slots', 'locale', 'remote', 'remote.commands', 'remote.skills', 'remote.workspaceFiles',
  'sidebarRight', 'sidebarRightTabs',
]

/**
 * 引导页与菜单行上的字形：一只眼睛，取「可见 / 遮蔽」的意思。
 *
 * 内联 SVG 而不是 require 宿主的图标包：这个插件的运行时只允许 react / react-dom
 * 两个外部模块，其余全部内联。currentColor 让它跟着主题走。
 * @param props.size - 方形边长。
 * @returns 一个眼睛图标。
 */
function SkillPolicyGlyph(props) {
  const size = props !== null && props !== undefined && typeof props.size === 'number' ? props.size : 16
  return React.createElement('svg', {
    viewBox: '0 0 16 16',
    width: size,
    height: size,
    fill: 'none',
    stroke: 'currentColor',
    strokeWidth: '1.5',
    strokeLinecap: 'round',
    strokeLinejoin: 'round',
    'aria-hidden': 'true',
  },
    React.createElement('path', { d: 'M2.2 8s2.1-4 5.8-4 5.8 4 5.8 4-2.1 4-5.8 4S2.2 8 2.2 8z' }),
    React.createElement('circle', { cx: '8', cy: '8', r: '1.8' }),
  )
}

/**
 * 「更多工具」菜单里的一行：点开就是本插件的面板。
 *
 * 这个菜单是宿主的 `sidebar.right.tab.guide.actions` 列表席位。行自己画而不借
 * 宿主的 MenuItemButton：本插件的运行时只允许 react / react-dom。
 * @param props.label - 行文本。
 * @param props.hint - 辅助说明，作为 title 提示。
 * @param props.onSelect - 选中时执行；宿主约定行要先关菜单再动作。
 * @param props.onDismiss - 关闭菜单。
 * @returns 一行菜单项。
 */
function SkillPolicyMoreRow(props) {
  const { label, hint, onSelect, onDismiss } = props
  return React.createElement('button', {
    type: 'button',
    role: 'menuitem',
    className: css.moreRow,
    title: hint,
    'data-skill-policy-more-row': 'true',
    onClick: () => { onDismiss(); onSelect() },
  },
    React.createElement('span', { className: css.moreGlyph, 'aria-hidden': 'true' },
      React.createElement(SkillPolicyGlyph, { size: 14 })),
    React.createElement('span', { className: css.moreLabel }, label),
  )
}

/**
 * 插件主体。
 * @param ctx - 客户端根上下文。
 * @returns {void}
 */
export function apply(ctx) {
  const t = ctx.locale.bind(NS)

  // 四条通道在这里建一次，理由见文件头。
  //
  // workspaceFiles 的第一个参数是会话 id：宿主用它查出这个会话的 cwd 作为相对
  // 路径的解析基准，所以每次读都要带上 sessionId。
  const channels = {
    run: (sessionId, line) => ctx.remote.commands.execute(sessionId, line, []),
    // 读路径刻意不走命令通道：它会写会话日志，而每次切会话都要重读一次。
    readFile: (sessionId, path) => ctx.remote.workspaceFiles.read(
      sessionId,
      path,
      { limit: CONFIG_READ_LIMIT },
      new AbortController().signal,
    ),
    statFile: (sessionId, path) => ctx.remote.workspaceFiles.stat(
      sessionId,
      path,
      new AbortController().signal,
    ),
    listSkills: (sessionId) => ctx.remote.skills.list({ sessionId }),
  }

  ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'skill-policy: dictionaries')
  ctx.effect(() => injectStyles(), 'skill-policy: stylesheet')

  // 不注册引导页卡片（guide 字段整个省略）：入口在「更多工具」菜单里，再放一张
  // 卡片就成了两个入口。省略 guide 只让它不上引导页，类型与 tab 照常可用。
  ctx.effect(() => ctx.sidebarRightTabs.register({
    id: TYPE_ID,
    kind: TAB_KIND,
    title: () => t('type.label'),
  }), 'skill-policy: tab type')

  // 这一段是业务面工厂不是服务表；服务表是上面那个 inject。
  ctx.effect(() => ctx.slots.inject('sidebar.right.pane.tab', () => ctx.slots.register({
    name: 'sidebar.right.pane.tab',
    key: TYPE_ID,
    locale: NS,
    inject: () => channels,
  }, SkillPolicyPage)), 'skill-policy: page')

  // 「更多工具」里的一行。slots.inject 等的是那个席位被声明出来——它属于宿主的
  // guide 页，本插件没装或顺序不同都不会报错，声明到了再挂上。
  ctx.effect(() => ctx.slots.inject('sidebar.right.tab.guide.actions', () => ctx.slots.register({
    name: 'sidebar.right.tab.guide.actions',
    id: TYPE_ID,
    locale: NS,
    inject: () => ({
      label: t('more.row'),
      hint: t('more.rowHint'),
      onSelect: () => ctx.sidebarRight.openTab(TAB_KIND),
    }),
  }, SkillPolicyMoreRow)), 'skill-policy: more row')
}
