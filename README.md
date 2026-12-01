# dsh-skill-policy

按工作区隐藏指定技能。名单写在工作区目录里，同一项目下的所有会话共用一份。

- **只认工作区**：配置文件是 `<项目根>/.dsh/skill-policy/config.yml`。没有这个文件 = 不启用，行为与不装本插件完全一致。
- **默认黑名单**：`mode: deny` 列出要隐藏的技能；`mode: allow` 反过来只保留名单里的。
- **双向诊断**：名单里写了不存在的技能（打错字、被改名、被删）会在日志里点名；配置写坏时只警告、不隐藏任何技能。
- **改完即生效**：不需要重启，也不需要新开会话（约 0.5 秒内）。
- **右侧栏面板**：可视化勾选技能，不用手写 YAML（入口见下）。

## 装好之后从哪进去

面板挂在右侧栏，两个入口：

1. 右侧栏「更多工具」菜单 → **技能遮蔽**。
2. 斜杠命令 `/skill-policy show` 打印当前生效的名单与配置文件路径。

面板里做三件事：选模式（deny / allow）、点选要遮蔽的技能、开关日志诊断。保存与删除都通过 `/skill-policy set|reset` 落到工作区文件。

## 安装

以 link 形式装进桌面版 profile：

```jsonc
// ~/.dsh/profiles/desktop/package.json → dependencies
"dsh-skill-policy": "link:D:/docker_and_big_models/开源仓库-分析区/dsh-skill-policy"
```

```jsonc
// 同一个 package.json → dsh.profile.bundles，与其它 link 插件并列
"dsh-skill-policy",
```

然后重启 dsh。插件不带部署层配置——策略全部写在工作区里（在装配行上写 `config` 会明确报错）。

## 斜杠命令

```
/skill-policy show                     当前配置（JSON）与文件路径
/skill-policy set {"skills":["a"]}     合并写入；只改给出的键
/skill-policy reset                    删除配置文件，等于不启用
```

`set` 只提交你给出的键，其余保持文件里原样；文件开头的注释块会被保留。

## 配置

```yaml
# <项目根>/.dsh/skill-policy/config.yml
mode: deny          # deny（默认）| allow
skills:             # 技能名，kebab-case
  - rk-screenshot
  - rkdeveloptool-flash
diagnose: true      # 是否把名单与实际的差异写进日志
reload: false       # 压缩后是否重新加载已加载过的技能（默认关闭）
reloadSkills:       # 逐个技能覆盖上面的开关，只写要覆盖的
  rk-screenshot: false
  pdf-to-pages: true
reloadLimit: 3      # 每次压缩后最多重载几个
```

| 字段 | 默认 | 含义 |
|---|---|---|
| `mode` | `deny` | `deny` 隐藏名单里的；`allow` 只保留名单里的 |
| `skills` | `[]` | 技能名列表 |
| `diagnose` | `true` | 名单与实际目录不符时是否告警 |
| `reload` | `false` | 压缩把技能正文压掉后是否自动重新加载 |
| `reloadSkills` | `{}` | 逐个技能覆盖 `reload`，只写要覆盖的 |
| `reloadLimit` | `3` | 每次压缩后最多重载几个技能 |

两种模式两种写法都行：

```yaml
skills: [rk-screenshot, pdf-to-pages]   # 流式
skills:                                  # 块序列
  - rk-screenshot
  - pdf-to-pages
```

`reloadSkills` 与 `reload` 的优先级：某个技能在 `reloadSkills` 里写了就用它的值，没写就跟随 `reload`。所以「全局关、个别开」和「全局开、个别关」两种用法都成立：

```yaml
reload: false        # 默认都不重载
reloadSkills:
  pdf-to-pages: true # 只让这一个重载

# 或者反过来
reload: true
reloadSkills:
  rk-screenshot: false  # 除了这一个，其余都重载
```

`skills:` 单独一行表示**空名单**：`deny` 时什么都不隐藏，`allow` 时隐藏全部（模型看不到任何技能）。

## 被隐藏意味着什么

技能对**模型**与**用户命令**都不可见：它不出现在会话的技能目录里，`skill` 工具加载不到它，`/技能名` 也不会被当作有效的调用手势。直接 `ctx.skills.get()` 只会拿到一句占位正文，不会拿到真实内容。

## 压缩后重新加载技能

长会话压缩时，被压掉的那段历史里常常包含**已经加载的技能正文**。技能正文是以普通消息进入对话的——模型调 `skill` 工具拿到的工具结果，或用户手打 `/技能名` 注入的那条消息——所以压缩会把它一起折进摘要。模型随后记得"我用过某个技能"，却不记得里面的步骤。

这个功能**默认关闭**：重载要花 token，只有你显式打开才会生效。开启 `reload` 后，压缩完成的那一步会把丢掉正文的技能重新加载一遍；再用 `reloadSkills` 逐个技能调整个别例外。

### 它怎么判断该重载哪些

只补**真正被压掉**的那些，不做全量重载——全量会让压缩刚省下的 token 立刻还回去，越压越涨。

判据全部来自会话日志，不依赖任何 harness 内部模块：

1. 日志里出现过加载动作：`tool/call` 且工具名是 `skill`（取参数里的技能名），或 `user/message` 且来源是 `skill-invocation`（用户手打 `/技能名`）。
2. 该技能的 `<skill_content name="...">` 已经不在**可见历史**里（`session.surface.nodes`）。
3. 它没有被本插件隐藏——被 deny 掉的技能不该在压缩后悄悄复活。

满足三条的按"最近加载优先"取前 `reloadLimit` 个，拼成一条 `skill-reload` 来源的注入消息进入下一步。

### 为什么分两步

压缩本身发生在 `agent/pre-step` 的瀑布里（`next()` 之前），那一刻上下文正在组装，往那里塞消息会错位。所以插件在 `compaction/end` 时只记一个待办，等**该会话下一次** `agent/pre-step` 再注入。标记用完即清，注入失败也不会每步重试。

### 局限

- **只认本会话日志里的加载动作。** 别的会话加载过什么，这里看不到。
- **正文里引用的资源不会跟着重载。** 重载的是 `SKILL.md` 正文与来源提示；技能自带的脚本、模板仍在磁盘上，模型需要时另行读取。
- **重载的正文是当前版本。** 压缩期间技能被改过，进来的是改后的内容。
- **上限按条数算，不按 token。** 正文特别长的技能，`reloadLimit: 3` 也可能抵掉压缩的收益。觉得不划算就调小或关掉。
- **失败时静默跳过。** 技能已删除、改名、或取不到正文时不报错也不打断对话，只在插件日志里留一行。

## 生效范围与局限

- **项目根取最近的含 `.git` 的祖先**，与 `skill-filesystem` 的判据一致；深层子目录开会话读同一份配置。
- **只作用于根层注册的技能。** 如果某个 agent preset 自己在预设层挂了一个 `skill-filesystem`（例如 creator 那套把包内技能挂进预设层），那一层的同名技能按"近层优先"压过本插件的占位——即预设层挂的技能不受本插件约束。已在测试里固定这个行为。
- **诊断只在状态变化时报一次**，不会每次查询都刷日志。
- **配置文件路径不能移动**：改名或挪到别处就等于关闭策略。

## 面板样式是照抄宿主的，会随它漂移

外仓插件的客户端产物只允许 `require('react')` 与 `require('react-dom')`，所以**用不了**
宿主的 `Switch` / `Button` 组件，只能把它们 CSS 里的取值复制到 `src/client/styles.js`。

- **能自动守住的**：`test/tokens.test.mjs` 逐字比对每个 `--dsw-*` 是否由宿主
  `packages/client` 真实定义过。拼错的变量名不会报错，只会静默回退成继承色
  （症状：主按钮白底白字、开关变成一块无法辨认的白矩形）。
- **守不住的**：**取值本身仍然正确**。宿主把 `--dsw-alias-brand-primary` 换成别的颜色，
  或者改掉开关的 36×20 / 16px 尺寸，这里不会报警，只会颜色与手感慢慢偏掉。

想核对时，逐项比对这三个文件：

| 本插件 | 宿主 |
|---|---|
| `.dsh-sp-toggle-track` / `-thumb` | `packages/client/ui-primitives/src/Switch.module.css` |
| `.dsh-sp-button` / `.dsh-sp-button-primary` | `packages/client/ui-primitives/src/Button.module.css` |
| 其余 token 取值 | `packages/client/ui-theme/src/styles/*.css` 与 `ui-primitives/**/*.module.css` |

想彻底消掉这份漂移，只有上游提供一个允许外仓插件 import 的组件入口；在它出现之前，
「逐字比对定义」是能自动化的极限。

## 为什么不是工作区级"官方配置"

dsh 的配置面（`settings.yaml`、profile 的 `cordis.patch.yml`）只挂在 `$DSH_HOME` 下，没有按工作区读取配置的插件层。本插件自己定义这一层，代价是它读的路径由它自己约定。

## 测试

```sh
npm test
```

70 项，不联网也不起完整 dsh：

- `test/config.test.mjs` —— 配置校验、项目根定位、YAML 往返。
- `test/policy.integration.mjs` —— 用一个与真实注册表同规则的替身覆盖隐藏、allow 模式、双向诊断、跨工作区隔离、预设层覆盖。替身**带合并结果缓存**，否则"改配置生效"那条会自动通过。
- `test/command.test.mjs` —— 斜杠命令的读、合并写、拒绝非法输入、保留注释。
- `test/client.test.mjs` —— 真跑构建产物：替身 React 按真实规则实现 `useState`/`useCallback`/`useEffect`，断言读只走 read 通道、写只走命令通道、切换选择不发命令。

另有一组装配测试 `test/mount.integration.mjs`，把插件装进**真实 Cordis Context**（含真实的
`dsh-skill`、`dsh-skill-filesystem`、`dsh-commands`）。它挡的是手写 ctx 替身挡不住的一类错：
Cordis 对未声明 `inject` 的服务属性读取会直接抛错，而替身 ctx 里那些属性是普通字段，永远不抛。
这组测试要用 dsh 源码树的依赖，在 deepseek-harness 目录下跑：

```sh
node --import tsx/esm --test "D:/docker_and_big_models/开源仓库-分析区/dsh-skill-policy/test/mount.integration.mjs"
```

---

## 面板的两条通道（以及为什么不对称）

读和写走两条不同的路，这不是疏忽：

| | 通道 | 原因 |
|---|---|---|
| 读配置 | `remote.workspaceFiles.read/stat` | 宿主把**每个被接纳的命令**都写进接收方会话日志（`command/run` + `command/done`）。面板每切一次会话就要重读，走命令会在每个会话里各留一行记录。 |
| 读技能目录 | `remote.skills.list` | 宿主按这个会话的 cwd 与预设作用域组装出的目录，与模型看到的同源，且不产生会话事件。 |
| 写 | `/skill-policy set\|reset` | 宿主没有写文件的 Remote（`workspaceFiles` 只有 read/readBytes/stat/list/changes），外仓插件也无法注册自定义 Remote（要仓库内的 typert 生成器）。保存那一条记录本来也该留。 |

面板不轮询、不自动保存：配置是工作区里的实体文件，你可能同时在编辑器里改它。

面板找项目根与插件同判据：用 `.`、`..`、`../..` 逐层探测 `.git/HEAD`，不必知道 cwd 的绝对值。

客户端产物由 `node scripts/build-client.mjs` 生成（`npm test` 会先跑它）。它按依赖序拼接 `src/client/*.js` 成宿主加载器认的闭包，不用打包器；`test/client.test.mjs` 会把这个产物真的加载一遍，并用按真实 React 规则实现的替身跑页面交互。
