/**
 * 设计 token 的存在性检查。
 *
 * 为什么值得单列一份：这些 CSS 变量由宿主的 ui-theme 包定义，拼错一个名字**不会**
 * 报错——`var(--dsw-alias-label-on-primary)` 只是回退成继承色。于是错误以视觉形式
 * 出现：深色主题下白字压在白色主按钮上，整块看不见；开关的轨道与滑块取了同一个
 * 白色，变成一块无法辨认的白矩形。两种症状看起来像"样式没生效"，实际是名字写错。
 *
 * 判据是逐字比对宿主真实定义过的名字，而不是"看起来合理"。
 */
import assert from 'node:assert/strict'
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)))
/** 插件与 dsh 源码树是同级目录，token 定义在它的 client 包里。 */
const HOST_CLIENT = join(dirname(ROOT), 'deepseek-harness', 'packages', 'client')

/**
 * 递归收集宿主 CSS 里定义过的 token 名。
 * @param dir - 起始目录。
 * @param found - 累积结果。
 * @returns 定义名集合，形如 `--dsw-alias-label-primary`。
 */
function collectDefined(dir, found = new Set()) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name)
    if (entry.isDirectory()) {
      collectDefined(path, found)
      continue
    }
    if (!entry.name.endsWith('.css')) continue
    for (const match of readFileSync(path, 'utf8').matchAll(/(--dsw-[a-z0-9-]+)\s*:/g)) found.add(match[1])
  }
  return found
}

/**
 * 收集本插件样式表里使用过的 token 名。
 * @param text - 样式表正文。
 * @returns 使用名集合。
 */
function collectUsed(text) {
  return new Set([...text.matchAll(/var\((--dsw-[a-z0-9-]+)/g)].map(match => match[1]))
}

test('样式表里的每个 --dsw-* token 都由宿主定义过', () => {
  if (!existsSync(HOST_CLIENT)) {
    // 源码树不在就跳过：这条检查没有第二来源，硬编码一份名单会立刻过期。
    assert.ok(true, '未找到 dsh 源码树，跳过 token 检查')
    return
  }
  const used = collectUsed(readFileSync(join(ROOT, 'src', 'client', 'styles.js'), 'utf8'))
  assert.ok(used.size > 0, '样式表应当用到设计 token')
  const defined = collectDefined(HOST_CLIENT)
  const missing = [...used].filter(token => !defined.has(token)).sort()
  assert.deepEqual(missing, [], '这些 token 宿主里没有定义，会静默回退成继承色：' + missing.join(', '))
})

test('样式表模板字符串没有被反引号提前截断', async () => {
  // 样式正文写在模板字符串里，注释里出现一对方括号式反引号就会终止它，剩下的 CSS
  // 变成 JS 源码。症状不是"样式没生效"而是打包产物整个语法错误
  // （`SyntaxError: Unexpected identifier`），且只有加载产物时才暴露。
  // Windows 绝对路径必须转成 file:// —— 默认 ESM 加载器不接受裸盘符。
  const { STYLE_TEXT } = await import(pathToFileURL(join(ROOT, 'src', 'client', 'styles.js')).href)
  const open = (STYLE_TEXT.match(/\{/g) ?? []).length
  const close = (STYLE_TEXT.match(/\}/g) ?? []).length
  assert.equal(open, close, '花括号应成对：不配对说明模板字符串被截断在中间')
  assert.ok(!/\bconst \w+ =|=>|\bexport\s/.test(STYLE_TEXT), '样式正文里不应混进 JS 片段')
})

