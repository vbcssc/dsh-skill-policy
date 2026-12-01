/**
 * 右侧栏面板与「更多工具」行文案。只提供中文与英文两套；取值顺序是
 * 宿主字典 → 下面的 zh → 键名本身，所以没装对应语种时看到的是中文。
 * 不从宿主字典里借键：独立插件不该依赖别人的命名空间。
 *
 * 本文件是浏览器半边的源码片段，由 scripts/build-client.mjs 按序内联。
 */

/** 字典命名空间。 */
export const NS = 'skillPolicy'

/** 简体中文，同时也是键集的事实来源。 */
export const zh = {
  'type.label': '技能遮蔽',
  'more.row': '技能遮蔽',
  'more.rowHint': '打开技能遮蔽策略面板',
  'page.title': '技能遮蔽',
  'page.hint': '名单里的技能对这个工作区的模型和斜杠命令都不可见。策略写在项目根的配置文件里，同一项目的所有会话共用。',
  'file.label': '配置文件',
  'file.unknown': '（会话还没有工作目录）',
  'file.exists': '文件存在，下面的名单就是它当前的内容。',
  'file.missing': '文件还不存在：等同于不启用，没有任何技能被遮蔽。保存后才会创建它。',
  'config.broken': '配置文件读不懂，策略当前没有生效。修好之后才恢复：',

  'mode.label': '模式',
  'mode.deny': '遮蔽名单里的（deny）',
  'mode.allow': '只保留名单里的（allow）',
  'mode.hint.deny': '只有名单里的技能会被遮蔽，其余全部保留。新装的技能默认可用。',
  'mode.hint.allow': '名单是白名单：名单之外的一切都被遮蔽。新装的技能默认不可用。',
  'mode.missing': 'allow 模式下名单为空会让模型看不到任何技能。',

  'skills.label': '名单',
  'skills.hint': '从本工作区里实际存在的技能中挑选。点一下切换遮蔽状态。',
  'skills.empty': '这个工作区里没有发现任何技能。',
  'skills.unavailable': '技能目录读不到（会话可能还没就绪）。可以手动输入技能名。',
  'skills.hidden': '已遮蔽',
  'skills.visible': '可见',
  'origin.project': '工作区',
  'origin.user': '用户',
  'origin.bundled': '内置',
  'skills.originTitle': '来源：',
  'skills.listedMissing': '名单里有、但这里找不到（可能打错字、改名或已删除）：',
  'skills.manual': '手动添加技能名',
  'skills.manualHint': '技能名是 kebab-case，例如 rk-screenshot。',
  'skills.manualPlaceholder': '技能名',
  'skills.add': '添加',
  'skills.remove': '移除',
  'skills.count': '名单共',
  'skills.countUnit': '项',

  'diagnose.label': '把诊断写进日志',
  'diagnose.hint': '名单里的名字在磁盘上找不到时，在插件日志里点名。',
  'reload.label': '压缩后重新加载技能',
  'reload.hint': '上下文压缩会把已加载的技能正文压成摘要，模型随后可能忘记细节。开启后，压缩完成的下一步会重新加载这些技能。',
  'reload.limitLabel': '每次最多重载',
  'reload.perSkill': '压缩后重载技能：',
  'reload.onTitle': '压缩后会重新加载这个技能（点一下关掉）',
  'reload.offTitle': '压缩后不会重新加载这个技能（点一下打开）',

  'action.save': '保存',
  'action.reset': '删除配置文件',
  'status.saving': '保存中…',
  'status.saved': '已保存。',
  'status.reset': '配置文件已删除，策略不再生效。',
  'status.unchanged': '没有改动，未保存。',
  'status.loaded': '已读取。',

  'error.unreachable': '连不上宿主',
  'error.commandFailed': '保存没有成功',
  'error.noSession': '先打开一个对话，才能判断是哪个工作区。',
  'error.badName': '技能名只能用 kebab-case（小写字母、数字、连字符）。',
  'error.duplicate': '这个技能已经在名单里了。',
}

/** English. */
export const en = {
  'type.label': 'Skill policy',
  'more.row': 'Skill policy',
  'more.rowHint': 'Open the skill policy panel',
  'page.title': 'Skill policy',
  'page.hint': 'Listed skills are hidden from this workspace\u2019s model and slash commands. The policy lives in a file at the project root, shared by every session in the project.',
  'file.label': 'Config file',
  'file.unknown': '(session has no working directory yet)',
  'file.exists': 'The file exists; the list below is its current content.',
  'file.missing': 'The file does not exist yet: nothing is hidden. Saving creates it.',
  'config.broken': 'The config file cannot be read, so no policy is in effect. It resumes once fixed:',

  'mode.label': 'Mode',
  'mode.deny': 'Hide listed (deny)',
  'mode.allow': 'Keep only listed (allow)',
  'mode.hint.deny': 'Only listed skills are hidden; everything else stays available. Newly installed skills are usable by default.',
  'mode.hint.allow': 'The list is an allowlist: everything outside it is hidden. Newly installed skills are unusable by default.',
  'mode.missing': 'An empty list in allow mode hides every skill from the model.',

  'skills.label': 'List',
  'skills.hint': 'Pick from skills that actually exist in this workspace. Click to toggle.',
  'skills.empty': 'No skills found in this workspace.',
  'skills.unavailable': 'The skill catalog is unavailable (the session may not be ready). You can type skill names instead.',
  'skills.hidden': 'hidden',
  'skills.visible': 'visible',
  'origin.project': 'workspace',
  'origin.user': 'user',
  'origin.bundled': 'built-in',
  'skills.originTitle': 'Source: ',
  'skills.listedMissing': 'Listed but not found here (typo, renamed, or deleted):',
  'skills.manual': 'Add a skill name',
  'skills.manualHint': 'Skill names are kebab-case, for example rk-screenshot.',
  'skills.manualPlaceholder': 'skill-name',
  'skills.add': 'Add',
  'skills.remove': 'Remove',
  'skills.count': 'Listed:',
  'skills.countUnit': '',

  'diagnose.label': 'Write diagnostics to the log',
  'diagnose.hint': 'Name listed skills that do not exist on disk in the plugin log.',
  'reload.label': 'Reload skills after compaction',
  'reload.hint': 'Compaction folds loaded skill bodies into a summary, so the model can lose their details. When on, the step after compaction reloads them.',
  'reload.limitLabel': 'Max per compaction',
  'reload.perSkill': 'Reload after compaction: ',
  'reload.onTitle': 'This skill reloads after compaction (click to turn off)',
  'reload.offTitle': 'This skill does not reload after compaction (click to turn on)',

  'action.save': 'Save',
  'action.reset': 'Delete config file',
  'status.saving': 'Saving…',
  'status.saved': 'Saved.',
  'status.reset': 'Config file deleted; the policy no longer applies.',
  'status.unchanged': 'Nothing changed; not saved.',
  'status.loaded': 'Loaded.',

  'error.unreachable': 'Cannot reach the host',
  'error.commandFailed': 'The save did not go through',
  'error.noSession': 'Open a conversation first so the workspace is known.',
  'error.badName': 'Skill names use kebab-case (lowercase letters, digits, hyphens).',
  'error.duplicate': 'That skill is already in the list.',
}
