/**
 * 把 src/client/*.js 拼成一个浏览器可执行的 loader 闭包（lib/client.js）。
 *
 * 为什么不用打包器：宿主的模块加载器只认一种形状——
 *   window.__ModuleLoader__.load({ id: "<包名>", factory: (require) => exports })
 * 以经典 <script> 执行；factory 的 require 走宿主模块表，只有基线模块
 * （react、react-dom、cordis 等）能解析到，其余必须内联。本插件的客户端只有
 * 五个小模块，按依赖序拼接即可，省掉一整套构建依赖。
 *
 * 产物里 id 必须严格等于 package.json 的 name，否则宿主加载后在图里查不到该行。
 *   node scripts/build-client.mjs
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)))
const manifest = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'))

/**
 * 内联顺序 = 依赖顺序：被依赖的在前。
 *
 * yaml.js 与宿主侧共用同一份：浏览器要解析工作区里的同一份配置文件，不能各写一套
 * 解析器——那样改了一边忘了另一边，面板显示的就不是实际生效的东西。
 */
const SHARED = ['yaml.js']
const MODULES = ['locales.js', 'styles.js', 'remote-read.js', 'page.js', 'index.js']

/**
 * 去掉模块语法：本文件只做拼接，不做作用域隔离，所以每个模块的顶层声明直接落进
 * factory 的同一个作用域。重复的声明名会在拼装后立刻抛错，比静默覆盖好。
 * @param source - 一个模块的源码。
 * @returns 去掉 import/export 之后的源码。
 */
function strip(source) {
  return source
    .replace(/^import[^\n]*\n/gm, '')
    // async function 也要认：漏掉它，导出的函数会带着 export 进产物而语法错误。
    .replace(/^export\s+(?=(?:async\s+)?(?:const|let|var|function|class)\b)/gm, '')
    .replace(/^export\s*\{[^}]*\}\s*$/gm, '')
    .trim()
}

const parts = []
for (const name of SHARED) {
  parts.push('// ==== src/' + name + ' ====\n' + strip(readFileSync(join(ROOT, 'src', name), 'utf8')))
}
for (const name of MODULES) {
  parts.push('// ==== src/client/' + name + ' ====\n' + strip(readFileSync(join(ROOT, 'src', 'client', name), 'utf8')))
}
const body = parts.join('\n\n')

const bundle = [
  'window.__ModuleLoader__.load({',
  '  id: ' + JSON.stringify(manifest.name) + ',',
  '  factory: (require) => {',
  '    var module = { exports: {} };',
  '    var exports = module.exports;',
  '    var React = require("react");',
  '',
  body,
  '',
  '    exports.apply = apply;',
  '    exports.inject = inject;',
  '    return module.exports;',
  '  },',
  '});',
''].join('\n')

mkdirSync(join(ROOT, 'lib'), { recursive: true })
writeFileSync(join(ROOT, 'lib', 'client.js'), bundle, 'utf8')
console.log('lib/client.js', Buffer.byteLength(bundle), 'bytes, id =', manifest.name)
