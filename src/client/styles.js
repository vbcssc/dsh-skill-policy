/**
 * 类名表与注入的样式表。
 *
 * 独立插件用不上宿主的 CSS Modules 构建，所以样式表以文本形式随插件走，由插件主体
 * 注入一次。每个类名都带 dsh-sp- 前缀，颜色、圆角、字号全部取自宿主 token，
 * 页面因此跟随当前主题。
 *
 * 选择器一律带 .dsh-sp-page 前缀：右侧栏里同时挂着别的插件的面板，只写类名会
 * 互相污染。
 *
 * 本文件是浏览器半边的源码片段，由 scripts/build-client.mjs 按序内联。
 */

/** 页面用到的类名，按各自扮演的角色取键。 */
export const css = {
  page: 'dsh-sp-page',
  head: 'dsh-sp-head',
  body: 'dsh-sp-body',
  titleRow: 'dsh-sp-title-row',
  icon: 'dsh-sp-icon',
  title: 'dsh-sp-title',
  hint: 'dsh-sp-hint',
  file: 'dsh-sp-file',
  filePath: 'dsh-sp-file-path',
  field: 'dsh-sp-field',
  fieldset: 'dsh-sp-fieldset',
  fieldHead: 'dsh-sp-field-head',
  label: 'dsh-sp-label',
  fieldHint: 'dsh-sp-field-hint',
  count: 'dsh-sp-count',
  radioRow: 'dsh-sp-radio-row',
  radioLabel: 'dsh-sp-radio-label',
  skillList: 'dsh-sp-skill-list',
  skillItem: 'dsh-sp-skill-item',
  skillButton: 'dsh-sp-skill-button',
  skillOn: 'dsh-sp-skill-on',
  skillMark: 'dsh-sp-skill-mark',
  skillName: 'dsh-sp-skill-name',
  skillState: 'dsh-sp-skill-state',
  skillReload: 'dsh-sp-skill-reload',
  skillReloadOn: 'dsh-sp-skill-reload-on',
  skillReloadTrack: 'dsh-sp-skill-reload-track',
  skillReloadThumb: 'dsh-sp-skill-reload-thumb',
  skillOrigin: 'dsh-sp-skill-origin',
  manualRow: 'dsh-sp-manual-row',
  toggle: 'dsh-sp-toggle',
  toggleTrack: 'dsh-sp-toggle-track',
  toggleThumb: 'dsh-sp-toggle-thumb',
  toggleText: 'dsh-sp-toggle-text',
  input: 'dsh-sp-input',
  inlineField: 'dsh-sp-inline-field',
  inlineLabel: 'dsh-sp-inline-label',
  numberInput: 'dsh-sp-number-input',
  actions: 'dsh-sp-actions',
  button: 'dsh-sp-button',
  buttonPrimary: 'dsh-sp-button-primary',
  status: 'dsh-sp-status',
  statusText: 'dsh-sp-status-text',
  warn: 'dsh-sp-warn',
  moreRow: 'dsh-sp-more-row',
  moreGlyph: 'dsh-sp-more-glyph',
  moreLabel: 'dsh-sp-more-label',
}

/**
 * 样式表正文：只有 token，没有字面色值。
 *
 * 技能行用按钮而不是复选框：整行可点比一个 16px 的小方块好按，`aria-pressed`
 * 也已经把状态说清楚了。
 */
export const STYLE_TEXT = `
.dsh-sp-page {
  display: flex;
  flex-direction: column;
  gap: 14px;
  /* tab 正文外面套了显示为 contents 的容器，百分比高度会按 pane 而非内容盒解析。
     所以这里明确要求填满可用高度，并把溢出推给下面那个 body：页脚与状态提示必须
     始终可见，否则用户看不到保存按钮，也看不到保存失败的说明。 */
  height: 100%;
  max-height: 100%;
  overflow: hidden;
  min-height: 0;
  min-width: 0;
  padding: 12px;
  box-sizing: border-box;
  color: var(--dsw-alias-label-primary);
  font-size: 13px;
  line-height: 1.55;
}
.dsh-sp-head { display: flex; flex-direction: column; gap: 4px; flex: 0 0 auto; }
/* 只有这一块滚动：技能列表可以很长，其余（模式、诊断开关）跟着它一起滚也无妨。 */
.dsh-sp-body {
  display: flex;
  flex-direction: column;
  gap: 14px;
  flex: 1 1 auto;
  min-height: 0;
  min-width: 0;
  overflow-y: auto;
  overscroll-behavior: contain;
}
.dsh-sp-title-row { display: flex; align-items: center; gap: 6px; }
.dsh-sp-icon { display: inline-flex; color: var(--dsw-alias-label-secondary); }
.dsh-sp-title { margin: 0; font-size: 14px; font-weight: 600; }
.dsh-sp-hint { margin: 0; color: var(--dsw-alias-label-secondary); font-size: 12px; }
.dsh-sp-file {
  display: flex; flex-direction: column; gap: 2px;
  padding: 8px 10px;
  background: var(--dsw-alias-bg-layer-1);
  border: 1px solid var(--dsw-alias-border-l3);
  border-radius: var(--dsw-radius-md);
}
.dsh-sp-file-path {
  margin: 0;
  font-family: var(--dsw-font-markdown-code-font-family);
  font-size: 11px;
  word-break: break-all;
}
.dsh-sp-field { display: flex; flex-direction: column; gap: 6px; }
.dsh-sp-fieldset {
  display: flex; flex-direction: column; gap: 6px;
  margin: 0; padding: 0; border: 0;
}
.dsh-sp-field-head { display: flex; align-items: baseline; justify-content: space-between; gap: 8px; }
.dsh-sp-label { font-weight: 600; font-size: 12px; padding: 0; }
.dsh-sp-field-hint { margin: 0; color: var(--dsw-alias-label-secondary); font-size: 11px; }
.dsh-sp-inline-field { display: flex; align-items: center; gap: 8px; }
.dsh-sp-inline-label { color: var(--dsw-alias-label-secondary); font-size: 11px; }
.dsh-sp-number-input { width: 56px; padding: 4px 6px; border-radius: 6px; border: 1px solid var(--dsw-alias-border-l3); background: var(--dsw-alias-bg-layer-1); color: var(--dsw-alias-label-primary); font: inherit; font-size: 12px; }
.dsh-sp-count { color: var(--dsw-alias-label-secondary); font-size: 11px; }
.dsh-sp-radio-row {
  display: flex; align-items: center; gap: 6px;
  cursor: pointer;
}
.dsh-sp-radio-label { font-size: 12px; }
.dsh-sp-skill-list {
  display: flex; flex-direction: column; gap: 2px;
  margin: 0; padding: 0; list-style: none;
}
.dsh-sp-skill-item { margin: 0; display: flex; align-items: center; gap: 4px; }
.dsh-sp-skill-reload {
  flex: none; padding: 4px; margin: 0; line-height: 0;
  background: transparent; border: none; cursor: pointer;
  border-radius: var(--dsw-radius-sm);
}
.dsh-sp-skill-reload:focus-visible {
  outline: 2px solid var(--dsw-alias-state-business-primary);
  outline-offset: 1px;
}
.dsh-sp-skill-reload:disabled { cursor: default; opacity: 0.5; }
.dsh-sp-skill-reload-track {
  display: block; width: 26px; height: 14px; border-radius: 999px; position: relative;
  background: var(--dsw-alias-border-l3);
  transition: background 120ms ease;
}
.dsh-sp-skill-reload-on .dsh-sp-skill-reload-track {
  background: var(--dsw-alias-button-primary-fill, var(--dsw-alias-state-business-primary));
}
.dsh-sp-skill-reload-thumb {
  position: absolute; top: 2px; left: 2px; width: 10px; height: 10px; border-radius: 50%;
  background: var(--dsw-alias-bg-layer-1);
  transition: transform 120ms ease;
}
.dsh-sp-skill-reload-on .dsh-sp-skill-reload-thumb { transform: translateX(12px); }

.dsh-sp-skill-button {
  display: flex; align-items: center; gap: 8px; flex: 1; min-width: 0;
  padding: 6px 8px;
  font: inherit; text-align: left;
  color: inherit;
  background: transparent;
  border: 1px solid transparent;
  border-radius: var(--dsw-radius-sm);
  cursor: pointer;
}
.dsh-sp-skill-button:hover:not(:disabled) { background: var(--dsw-alias-bg-layer-1); }
.dsh-sp-skill-button:focus-visible {
  outline: 2px solid var(--dsw-alias-state-business-primary);
  outline-offset: 1px;
}
.dsh-sp-skill-button:disabled { cursor: default; opacity: 0.6; }
.dsh-sp-skill-on {
  background: var(--dsw-alias-bg-layer-1);
  border-color: var(--dsw-alias-border-l3);
}
.dsh-sp-skill-mark {
  width: 12px; flex: none;
  font-size: 11px; color: var(--dsw-alias-label-primary);
}
.dsh-sp-skill-name {
  flex: 1 1 auto; min-width: 0;
  font-family: var(--dsw-font-markdown-code-font-family);
  font-size: 12px;
  overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
}
.dsh-sp-skill-state { flex: none; font-size: 11px; color: var(--dsw-alias-label-secondary); }
/* 来源标签：淡、窄、不参与伸缩，让名字仍是每一行的主体。 */
.dsh-sp-skill-origin {
  flex: none; font-size: 10px;
  padding: 0 5px;
  color: var(--dsw-alias-label-tertiary);
  border: 1px solid var(--dsw-alias-border-l3);
  border-radius: var(--dsw-radius-sm);
  white-space: nowrap;
}
.dsh-sp-manual-row { display: flex; gap: 6px; }
.dsh-sp-input {
  flex: 1 1 auto; min-width: 0;
  padding: 5px 8px;
  font: inherit; font-size: 12px;
  color: inherit;
  background: var(--dsw-alias-bg-layer-1);
  border: 1px solid var(--dsw-alias-border-l3);
  border-radius: var(--dsw-radius-sm);
}
.dsh-sp-input:focus-visible {
  outline: 2px solid var(--dsw-alias-state-business-primary);
  outline-offset: 1px;
}
.dsh-sp-toggle {
  display: inline-flex; align-items: center; gap: 8px;
  padding: 0; font: inherit; color: inherit;
  background: transparent; border: 0; cursor: pointer;
  flex: 0 0 auto;
}
.dsh-sp-toggle:disabled { cursor: default; opacity: 0.5; }
/* 与宿主的 Switch 组件逐项对齐：外仓插件无法 import 它的 CSS，只能照抄取值。
   开关的开/关外观只认 aria-checked，视觉状态不会与读屏状态不一致。 */
.dsh-sp-toggle-track {
  box-sizing: border-box;
  position: relative;
  display: inline-flex; align-items: center;
  flex: 0 0 auto;
  width: 36px; height: 20px; padding: 2px;
  border-radius: 999px;
  corner-shape: round;
  background: var(--dsw-alias-border-l3);
  transition: background 120ms ease;
}
.dsh-sp-toggle[aria-checked='true'] .dsh-sp-toggle-track {
  background: var(--dsw-alias-brand-primary);
}
.dsh-sp-toggle-thumb {
  display: block;
  width: 16px; height: 16px;
  border-radius: 50%;
  corner-shape: round;
  background: var(--dsw-alias-switch-thumb);
  transition: transform 120ms ease;
}
.dsh-sp-toggle[aria-checked='true'] .dsh-sp-toggle-thumb {
  transform: translateX(16px);
  background: var(--dsw-alias-label-primary-foreground);
}
.dsh-sp-toggle:focus-visible {
  outline: var(--dsw-focus-ring-width) solid var(--dsw-focus-ring-color, var(--dsw-alias-state-business-primary));
  outline-offset: 2px;
  border-radius: var(--dsw-radius-sm);
}
.dsh-sp-toggle-text { font-size: 12px; }
.dsh-sp-warn {
  margin: 0; padding: 6px 8px;
  font-size: 11px;
  color: var(--dsw-alias-label-primary);
  background: var(--dsw-alias-bg-layer-1);
  border-left: 2px solid var(--dsw-alias-border-l4);
  border-radius: var(--dsw-radius-sm);
}
.dsh-sp-actions {
  display: flex; gap: 8px; justify-content: flex-end;
  padding-top: 8px;
  border-top: 1px solid var(--dsw-alias-border-l3);
  /* 页脚不参与收缩：滚动的是 body，保存按钮必须一直在。 */
  flex: 0 0 auto;
}
.dsh-sp-button {
  padding: 5px 12px;
  font: inherit; font-size: 12px;
  color: var(--dsw-alias-label-primary);
  background: var(--dsw-alias-bg-layer-1);
  border: 1px solid var(--dsw-alias-border-l3);
  border-radius: var(--dsw-radius-sm);
  cursor: pointer;
}
.dsh-sp-button:hover:not(:disabled) { background: var(--dsw-alias-interactive-bg-hover); }
.dsh-sp-button:focus-visible {
  outline: 2px solid var(--dsw-alias-state-business-primary);
  outline-offset: 1px;
}
.dsh-sp-button:disabled { cursor: default; opacity: 0.4; }
/* 与宿主 Button.primary 取同一对 token。写成 label-on-primary 曾让整块变白：
   那个名字宿主里没有，color 回退成继承色（深色主题下就是白字），压在白色底上。 */
.dsh-sp-button-primary {
  color: var(--dsw-alias-label-primary-foreground);
  background: var(--dsw-alias-button-primary-fill);
  border-color: transparent;
}
.dsh-sp-button-primary:hover:not(:disabled) {
  background: var(--dsw-alias-button-primary-hover);
}
.dsh-sp-status { margin: 0; font-size: 11px; flex: 0 0 auto; }
.dsh-sp-status[data-kind='error'] { color: var(--dsw-alias-state-error-primary); }
.dsh-sp-status-text { word-break: break-word; }

/* 「更多工具」菜单里的一行：与宿主的菜单项同高同宽。 */
.dsh-sp-more-row {
  display: flex; align-items: center; gap: 8px; width: 100%;
  padding: 6px 10px;
  font: inherit; font-size: 12px; text-align: left;
  color: inherit;
  background: transparent;
  border: 0;
  border-radius: var(--dsw-radius-sm);
  cursor: pointer;
}
.dsh-sp-more-row:hover { background: var(--dsw-alias-bg-layer-1); }
.dsh-sp-more-row:focus-visible {
  outline: 2px solid var(--dsw-alias-state-business-primary);
  outline-offset: 1px;
}
.dsh-sp-more-glyph { display: inline-flex; color: var(--dsw-alias-label-secondary); }
.dsh-sp-more-label { flex: 1 1 auto; }

@media (prefers-reduced-motion: reduce) {
  .dsh-sp-toggle-track, .dsh-sp-toggle-thumb { transition: none; }
}
`

/**
 * 把样式表注入文档一次。
 *
 * 同一个页签可能被开多次，样式表只能有一份；用 data 属性认领自己插的那一个。
 * @returns 卸载时移除样式的函数。
 */
export function injectStyles() {
  if (typeof document === 'undefined') return () => {}
  const existing = document.querySelector('style[data-dsh-skill-policy-style]')
  if (existing !== null) return () => {}
  const element = document.createElement('style')
  element.setAttribute('data-dsh-skill-policy-style', 'true')
  element.textContent = STYLE_TEXT
  document.head.appendChild(element)
  return () => { element.remove() }
}

/**
 * 取一条文案：宿主字典 → 本插件中文 → 键名本身。
 *
 * 第三个兜底是有意的：漏翻一个键时界面上出现的是键名而不是空白，能一眼看出漏了。
 * @param t - 宿主的取值函数。
 * @param fallback - 本插件的中文字典。
 * @param key - 文案键。
 * @param vars - 可选的替换变量，`{name}` 形式。
 * @returns 文案。
 */
export function copy(t, fallback, key, vars) {
  let text
  if (typeof t === 'function') {
    try {
      const value = t(key)
      // 宿主找不到键时会把键名原样返回；那种情况也算没命中。
      if (typeof value === 'string' && value !== '' && value !== key) text = value
    } catch {
      // 字典还没就绪：退回本插件的中文。这不是错误路径。
    }
  }
  if (text === undefined) text = fallback[key]
  if (text === undefined) text = key
  if (vars === undefined) return text
  return text.replace(/\{(\w+)\}/g, (whole, name) => {
    const value = vars[name]
    return value === undefined ? whole : String(value)
  })
}
