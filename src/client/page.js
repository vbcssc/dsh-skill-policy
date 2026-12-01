/**
 * 「技能遮蔽」右侧栏页：按工作区编辑本插件的名单。
 *
 * 读走 remote（不产生会话事件），写走斜杠命令（宿主没有写文件的 Remote）。
 * 页面只在会话变化时读一次、只在按钮上写一次：没有轮询也没有自动保存，因为配置
 * 是工作区里的实体文件，用户可能在编辑器里同时改它。
 *
 * 本文件是浏览器半边的源码片段，由 scripts/build-client.mjs 按序内联；
 * React 由构建产物的工厂提供，故此处不写 import。
 */
const { useCallback, useEffect, useRef, useState } = React

/** 命令名；与宿主 src/command.js 注册的名字一致。 */
const COMMAND = '/skill-policy'

/**
 * 渲染这一页。
 * @param props.sessionId - 当前会话 id；缺失时页面只说明要先打开对话。
 * @param props.t - 本命名空间的取值函数。
 * @param props.run - 执行一条斜杠命令的注入回调（只用于写）。
 * @param props.readFile - 读文件的注入回调（只用于读）。
 * @param props.statFile - 查文件元数据的注入回调（只用于找项目根）。
 * @param props.listSkills - 取会话技能目录的注入回调（只用于读）。
 * @returns 页面主体。
 */
export function SkillPolicyPage(props) {
  const { sessionId, t, run, readFile, statFile, listSkills } = props
  const [snapshot, setSnapshot] = useState(undefined)
  const [catalog, setCatalog] = useState(undefined)
  const [catalogError, setCatalogError] = useState(undefined)
  const [form, setForm] = useState(() => ({ mode: 'deny', skills: [], diagnose: true, reload: false, reloadLimit: 3, reloadSkills: {} }))
  const [dirty, setDirty] = useState({})
  const [status, setStatus] = useState(undefined)
  const [busy, setBusy] = useState(false)
  const [manual, setManual] = useState('')
  // 自增请求序号：切会话或连点保存时，只有最后一次请求有资格改状态。
  const attempt = useRef(0)

  // 注入的回调与取值函数每次渲染都可能是新身份（宿主每次渲染都重新注入）。把它们
  // 放进缓存依赖会让 effect 每轮重跑——表现为反复重读配置，并把用户刚做的改动清掉。
  // 用 ref 只读最新值，回调的身份就与渲染无关了。
  const latest = useRef({ t, run, readFile, statFile, listSkills })
  latest.current = { t, run, readFile, statFile, listSkills }

  const say = useCallback((kind, key, detail) => {
    const base = copy(latest.current.t, zh, key)
    setStatus({ kind, text: detail === undefined || detail === '' ? base : base + '：' + detail })
  }, [])

  /** 读一次配置与技能目录。 */
  const reload = useCallback(async (session, okKey) => {
    attempt.current += 1
    const ticket = attempt.current
    setBusy(true)
    const { readFile: doRead, statFile: doStat, listSkills: doList, t: translate } = latest.current
    const read = await readPolicySnapshot(doRead, doStat, session)
    if (attempt.current !== ticket) return
    if (!read.ok) {
      setBusy(false)
      say('error', read.key, read.detail)
      return
    }
    // 技能目录读不到不影响编辑名单：退化成只能手输。
    // 顺手把每个技能的落点 stat 出来，好在行末标出「工作区 / 用户 / 内置」。
    const listed = await readSkillCatalog(doList, session, doStat, read.snapshot.root, read.snapshot.depth)
    if (attempt.current !== ticket) return
    setBusy(false)
    setSnapshot(read.snapshot)
    setForm({ ...read.snapshot.config })
    setDirty({})
    if (listed.ok) {
      setCatalog(listed.skills)
      setCatalogError(undefined)
    } else {
      setCatalog(undefined)
      setCatalogError(listed.detail)
    }
    setStatus(okKey === undefined ? undefined : { kind: 'ok', text: copy(translate, zh, okKey) })
  }, [say])

  /**
   * 跑一条写命令。
   *
   * 成功后不用答复里的配置：读通道是另一条来源，统一再读一次，界面只有一条真值。
   * @param session - 目标会话 id。
   * @param line - 完整命令行。
   * @param okKey - 成功后要显示的提示键。
   */
  const invoke = useCallback(async (session, line, okKey) => {
    attempt.current += 1
    const ticket = attempt.current
    setBusy(true)
    let result
    try {
      result = await latest.current.run(session, line)
    } catch (error) {
      if (attempt.current === ticket) {
        setBusy(false)
        say('error', 'error.unreachable', String(error?.message ?? error))
      }
      return
    }
    if (attempt.current !== ticket) return
    const outcome = outcomeOf(result)
    if (!outcome.ok) {
      setBusy(false)
      say('error', outcome.key, outcome.detail)
      return
    }
    await reload(session, okKey)
  }, [reload, say])

  // 换会话就重读：配置按工作区存，两个工作区不是同一份。
  useEffect(() => {
    if (sessionId === undefined) {
      attempt.current += 1
      setBusy(false)
      setSnapshot(undefined)
      setCatalog(undefined)
      setStatus(undefined)
      return
    }
    void reload(sessionId)
  }, [sessionId, reload])

  const setField = useCallback((key, value) => {
    setForm(previous => ({ ...previous, [key]: value }))
    setDirty(previous => previous[key] === true ? previous : { ...previous, [key]: true })
  }, [])

  /** 点一个技能：名单里没有就加，有就删。 */
  const toggleSkill = useCallback((name) => {
    setForm(previous => {
      const present = previous.skills.includes(name)
      return {
        ...previous,
        skills: present ? previous.skills.filter(item => item !== name) : [...previous.skills, name],
      }
    })
    setDirty(previous => ({ ...previous, skills: true }))
  }, [])

  /**
   * 切换某个技能「压缩后是否重载」。
   *
   * 切到与全局 `reload` 相同的值时，删掉这一项而不是写进显式值——配置里只留真正
   * 与全局不同的技能，人读起来一眼能看出哪些是特例。
   */
  const toggleReload = useCallback((name, currentlyOn) => {
    setForm(previous => {
      const overrides = { ...(previous.reloadSkills ?? {}) }
      const next = currentlyOn !== true
      if (next === (previous.reload === true)) delete overrides[name]
      else overrides[name] = next
      return { ...previous, reloadSkills: overrides }
    })
    setDirty(previous => ({ ...previous, reloadSkills: true }))
  }, [])

  const addManual = useCallback(() => {
    const name = manual.trim()
    if (name === '') return
    if (!isValidSkillName(name)) {
      say('error', 'error.badName')
      return
    }
    if (form.skills.includes(name)) {
      say('error', 'error.duplicate')
      return
    }
    setForm(previous => ({ ...previous, skills: [...previous.skills, name] }))
    setDirty(previous => ({ ...previous, skills: true }))
    setManual('')
    setStatus(undefined)
  }, [form.skills, manual, say])

  const save = useCallback(() => {
    if (sessionId === undefined) return
    const keys = Object.keys(dirty).filter(key => dirty[key] === true)
    if (keys.length === 0) {
      setStatus({ kind: 'ok', text: copy(latest.current.t, zh, 'status.unchanged') })
      return
    }
    const payload = {}
    for (const key of keys) payload[key] = form[key]
    let line
    try {
      line = COMMAND + ' set ' + JSON.stringify(payload)
    } catch (error) {
      say('error', 'error.commandFailed', String(error?.message ?? error))
      return
    }
    void invoke(sessionId, line, 'status.saved')
  }, [dirty, form, invoke, say, sessionId])

  const reset = useCallback(() => {
    if (sessionId === undefined) return
    void invoke(sessionId, COMMAND + ' reset', 'status.reset')
  }, [invoke, sessionId])

  const ready = sessionId !== undefined
  const locked = busy || !ready
  const known = new Set((catalog === undefined ? [] : catalog).map(entry => entry.name))
  const chosen = new Set(form.skills)
  const missing = catalog === undefined ? [] : missingFromCatalog(form.skills, known)

  const glyph = React.createElement('svg', {
    viewBox: '0 0 16 16',
    width: '16',
    height: '16',
    fill: 'none',
    stroke: 'currentColor',
    strokeWidth: '1.5',
    strokeLinecap: 'round',
    strokeLinejoin: 'round',
    'aria-hidden': 'true',
  },
    React.createElement('path', { d: 'M2.2 8s2.1-4 5.8-4 5.8 4 5.8 4-2.1 4-5.8 4S2.2 8 2.2 8z' }),
    React.createElement('path', { d: 'M2.2 8 13.8 8' }),
    React.createElement('circle', { cx: '8', cy: '8', r: '1.6', fill: 'currentColor', stroke: 'none' }),
  )

  const head = React.createElement('header', { className: css.head },
    React.createElement('div', { className: css.titleRow },
      React.createElement('span', { className: css.icon }, glyph),
      React.createElement('h2', { className: css.title }, copy(t, zh, 'page.title')),
    ),
    React.createElement('p', { className: css.hint }, copy(t, zh, 'page.hint')),
  )

  const location = snapshot === undefined
    ? null
    : React.createElement('div', { className: css.file },
        React.createElement('p', { className: css.hint }, copy(t, zh, 'file.label')),
        React.createElement('p', { className: css.filePath, 'data-skill-policy-file': 'true' }, snapshot.file),
        React.createElement('p', { className: css.hint },
          copy(t, zh, snapshot.exists ? 'file.exists' : 'file.missing')),
        snapshot.error === undefined
          ? null
          : React.createElement('p', { className: css.fieldHint, 'data-skill-policy-broken': 'true' },
              copy(t, zh, 'config.broken') + ' ' + snapshot.error),
      )

  // 模式选择：两项，用 radio 而不是下拉——只有两个选项时下拉要多一次点击。
  const modeBlock = React.createElement('fieldset', { className: css.fieldset },
    React.createElement('legend', { className: css.label }, copy(t, zh, 'mode.label')),
    ['deny', 'allow'].map(mode => React.createElement('label', {
      key: mode,
      className: css.radioRow,
      'data-skill-policy-mode': mode,
    },
      React.createElement('input', {
        type: 'radio',
        name: 'dsh-sp-mode',
        value: mode,
        checked: form.mode === mode,
        disabled: locked,
        onChange: () => { setField('mode', mode) },
      }),
      React.createElement('span', { className: css.radioLabel }, copy(t, zh, 'mode.' + mode)),
    )),
    React.createElement('p', { className: css.fieldHint }, copy(t, zh, 'mode.hint.' + form.mode)),
    form.mode === 'allow' && form.skills.length === 0
      ? React.createElement('p', { className: css.warn, 'data-skill-policy-emptyallow': 'true' },
          copy(t, zh, 'mode.missing'))
      : null,
  )

  // 技能列表：已选的排前面，其余按目录顺序。已选的一律可点掉，即使目录里没有它
  // （那种名字单独在下面点出来，但也要能在这里删掉）。
  // 顺序固定：不在目录里的名字在前，其余按目录原序。
  //
  // 曾经把"已勾选的"排到最前。后果是点一下列表靠后的技能，它立刻跳到顶部，
  // 下面的条目整体上移，用户看到的是"视野弹回最上面"——要连选几项就得反复找
  // 位置、反复拉滚动条。勾选状态本来就由左侧的勾和右侧的「已遮蔽／可见」表达，
  // 不需要再靠位置表达一遍。
  const ordered = catalog === undefined
    ? form.skills.map(name => ({ name, description: '', modelInvocable: true }))
    : [
        ...form.skills
          .filter(name => !known.has(name))
          .map(name => ({ name, description: '', modelInvocable: true, absent: true })),
        ...catalog,
      ]

  const skillRows = ordered.length === 0
    ? React.createElement('p', { className: css.fieldHint },
        copy(t, zh, catalog === undefined ? 'skills.unavailable' : 'skills.empty'))
    : React.createElement('ul', { className: css.skillList },
        ordered.map(entry => {
          const on = chosen.has(entry.name)
          // 该技能压缩后是否重载：写了覆盖就用覆盖，否则跟随全局开关。
          const override = form.reloadSkills?.[entry.name]
          const reloadOn = typeof override === 'boolean' ? override : form.reload === true
          return React.createElement('li', { key: entry.name, className: css.skillItem },
            React.createElement('button', {
              type: 'button',
              className: css.skillButton + (on ? ' ' + css.skillOn : ''),
              'aria-pressed': on ? 'true' : 'false',
              disabled: locked,
              title: entry.description,
              'data-skill-policy-skill': entry.name,
              'data-on': on ? 'true' : 'false',
              onClick: () => { toggleSkill(entry.name) },
            },
              React.createElement('span', { className: css.skillMark, 'aria-hidden': 'true' }, on ? '\u2713' : ''),
              React.createElement('span', { className: css.skillName }, entry.name),
              // 来源单独一格：内置技能在磁盘上没有工作区文件，只看名字会像幽灵条目。
              React.createElement('span', {
                className: css.skillOrigin,
                title: copy(t, zh, 'skills.originTitle') + copy(t, zh, 'origin.' + (entry.origin ?? 'bundled')),
                'data-skill-policy-origin': entry.origin ?? 'bundled',
              }, copy(t, zh, 'origin.' + (entry.origin ?? 'bundled'))),
              React.createElement('span', { className: css.skillState },
                copy(t, zh, on ? 'skills.hidden' : 'skills.visible')),
            ),
            // 行内的重载开关：只切换"与该技能的默认值相反"的状态，并保持配置干净——
            // 切回与全局相同的值就把这一项删掉，不让 reloadSkills 里堆满无意义的显式值。
            React.createElement('button', {
              type: 'button',
              className: css.skillReload + (reloadOn ? ' ' + css.skillReloadOn : ''),
              role: 'switch',
              'aria-checked': reloadOn ? 'true' : 'false',
              'aria-label': copy(t, zh, 'reload.perSkill') + entry.name,
              title: copy(t, zh, reloadOn ? 'reload.onTitle' : 'reload.offTitle'),
              disabled: locked,
              'data-skill-policy-skill-reload': entry.name,
              'data-on': reloadOn ? 'true' : 'false',
              onClick: () => { toggleReload(entry.name, reloadOn) },
            },
              React.createElement('span', { className: css.skillReloadTrack, 'aria-hidden': 'true' },
                React.createElement('span', { className: css.skillReloadThumb }),
              ),
            ),
          )
        }),
      )

  const missingNote = missing.length === 0
    ? null
    : React.createElement('p', { className: css.warn, 'data-skill-policy-missing': 'true' },
        copy(t, zh, 'skills.listedMissing') + ' ' + missing.join(', '))

  const manualRow = React.createElement('div', { className: css.manualRow },
    React.createElement('input', {
      type: 'text',
      className: css.input,
      value: manual,
      placeholder: copy(t, zh, 'skills.manualPlaceholder'),
      disabled: locked,
      'aria-label': copy(t, zh, 'skills.manual'),
      'data-skill-policy-manual': 'true',
      onChange: event => { setManual(event.target.value) },
      onKeyDown: event => { if (event.key === 'Enter') { event.preventDefault(); addManual() } },
    }),
    React.createElement('button', {
      type: 'button',
      className: css.button,
      disabled: locked || manual.trim() === '',
      onClick: addManual,
      'data-skill-policy-add': 'true',
    }, copy(t, zh, 'skills.add')),
  )

  const skillsBlock = React.createElement('div', { className: css.field },
    React.createElement('div', { className: css.fieldHead },
      React.createElement('span', { className: css.label }, copy(t, zh, 'skills.label')),
      React.createElement('span', { className: css.count },
        copy(t, zh, 'skills.count') + ' ' + form.skills.length + copy(t, zh, 'skills.countUnit')),
    ),
    React.createElement('p', { className: css.fieldHint }, copy(t, zh, 'skills.hint')),
    catalogError === undefined
      ? null
      : React.createElement('p', { className: css.fieldHint, 'data-skill-policy-catalogerror': 'true' },
          copy(t, zh, 'skills.unavailable') + ' ' + catalogError),
    skillRows,
    missingNote,
    React.createElement('p', { className: css.fieldHint }, copy(t, zh, 'skills.manualHint')),
    manualRow,
  )

  const diagnoseBlock = React.createElement('div', { className: css.field },
    React.createElement('button', {
      type: 'button',
      id: 'dsh-sp-diagnose',
      className: css.toggle,
      role: 'switch',
      'aria-checked': form.diagnose === true ? 'true' : 'false',
      disabled: locked,
      'data-skill-policy-diagnose': 'true',
      onClick: () => { setField('diagnose', form.diagnose !== true) },
    },
      React.createElement('span', { className: css.toggleTrack, 'aria-hidden': 'true' },
        React.createElement('span', { className: css.toggleThumb }),
      ),
      React.createElement('span', { className: css.toggleText }, copy(t, zh, 'diagnose.label')),
    ),
    React.createElement('p', { className: css.fieldHint }, copy(t, zh, 'diagnose.hint')),
  )

  // 压缩后重载：开关加一个上限。上限用数字输入而不是滑杆——只有 1~5 这几档有意义，
  // 而超出范围的输入会被服务端校验拒掉，所以这里只做整数与下限过滤。
  const reloadBlock = React.createElement('div', { className: css.field },
    React.createElement('button', {
      type: 'button',
      id: 'dsh-sp-reload',
      className: css.toggle,
      role: 'switch',
      'aria-checked': form.reload === true ? 'true' : 'false',
      disabled: locked,
      'data-skill-policy-reload': 'true',
      onClick: () => { setField('reload', form.reload !== true) },
    },
      React.createElement('span', { className: css.toggleTrack, 'aria-hidden': 'true' },
        React.createElement('span', { className: css.toggleThumb }),
      ),
      React.createElement('span', { className: css.toggleText }, copy(t, zh, 'reload.label')),
    ),
    React.createElement('p', { className: css.fieldHint }, copy(t, zh, 'reload.hint')),
    React.createElement('label', { className: css.inlineField, htmlFor: 'dsh-sp-reload-limit' },
      React.createElement('span', { className: css.inlineLabel }, copy(t, zh, 'reload.limitLabel')),
      React.createElement('input', {
        id: 'dsh-sp-reload-limit',
        className: css.numberInput,
        type: 'number',
        min: 0,
        max: 5,
        step: 1,
        value: String(form.reloadLimit),
        disabled: locked || form.reload !== true,
        'data-skill-policy-reload-limit': 'true',
        onChange: event => {
          const next = Number.parseInt(event.target.value, 10)
          // 空白或非数字时不改状态：让输入框保持用户正在敲的中间态，提交前再校验。
          if (Number.isInteger(next) && next >= 0) setField('reloadLimit', next)
        },
      }),
    ),
  )

  const actions = React.createElement('footer', { className: css.actions },
    React.createElement('button', {
      type: 'button',
      className: css.button,
      disabled: locked,
      'data-skill-policy-reset': 'true',
      onClick: reset,
    }, copy(t, zh, 'action.reset')),
    React.createElement('button', {
      type: 'button',
      className: css.button + ' ' + css.buttonPrimary,
      disabled: locked,
      'data-skill-policy-save': 'true',
      onClick: save,
    }, copy(t, zh, busy ? 'status.saving' : 'action.save')),
  )

  const notice = status === undefined
    ? null
    : React.createElement('p', {
        className: css.status,
        'data-kind': status.kind,
        'data-skill-policy-status': status.kind,
        'aria-live': 'polite',
      }, React.createElement('span', { className: css.statusText }, status.text))

  // 三段式：固定头部、可滚动正文、固定页脚。
  //
  // 面板正文是长列表（二三十个技能），若全部摊在页面里、由页面整体撑高，页脚与状态
  // 提示会被推到可视区之外——用户看不到保存按钮，也看不到保存失败的说明，症状就是
  // "点了保存没反应、重开又回到原样"。所以只让列表区滚动。
  return React.createElement('div', { className: css.page, 'data-skill-policy-page': 'true' },
    head,
    ready ? null : React.createElement('p', { className: css.hint }, copy(t, zh, 'error.noSession')),
    React.createElement('div', { className: css.body },
      location,
      modeBlock,
      skillsBlock,
      diagnoseBlock,
      reloadBlock,
    ),
    actions,
    notice,
  )
}

/**
 * 读一条命令答复的成功／失败。
 *
 * `remote.commands.execute` 在命令没被接纳时返回 undefined，生效时返回执行结果。
 * @param result - 命令通道的返回值。
 * @returns `{ok: true}` 或 `{ok: false, key, detail}`。
 */
function outcomeOf(result) {
  if (result === undefined || result === null) {
    // 命令没被接纳（名字没注册、或这个会话不可达）。这不是成功。
    return { ok: false, key: 'error.commandFailed' }
  }
  if (result.ok !== true) {
    const message = result.error === undefined ? '' : String(result.error.message ?? result.error.code ?? '')
    return { ok: false, key: 'error.unreachable', detail: message }
  }
  // 宿主的 CommandExecution 是 `{ commandId, result: { kind, text } }`：处理器的答复在
  // `result.result` 里，不在 `result` 本身。读错这一层会把每次失败都当成成功，
  // 界面于是静默丢改动——这正是"屏蔽了技能、重开又没屏蔽"的原因。
  const execution = result.value
  if (execution === undefined || execution === null) {
    return { ok: false, key: 'error.commandFailed' }
  }
  const outcome = execution.result
  if (outcome === undefined || outcome === null) {
    return { ok: false, key: 'error.commandFailed' }
  }
  const text = typeof outcome.text === 'string' ? outcome.text : ''
  if (outcome.kind === 'error') {
    return { ok: false, key: 'error.commandFailed', detail: text }
  }
  return { ok: true }
}
