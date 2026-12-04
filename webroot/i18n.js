/* meta-bindmount WebUI 国际化词典
 * 键名按界面区域分组: app.* 顶栏/横幅, doc.* 使用说明与文档视图, engine.* 引擎设置,
 * pair.* 挂载对编辑, status.* 挂载状态, mounts.* 当前生效挂载, modal.* 保存对话框,
 * msg.* 提示与错误文案。
 * 参数占位符用 {name}, 由 t(key, {name: value}) 替换。
 */
(function (global) {
  'use strict';

  var zh = {
    'app.title': '自定义挂载对',
    'app.subtitle': 'meta-bindmount 元模块',
    'app.pairCountTitle': '已配置的挂载对数量',
    'app.langLabel': '语言',

    'app.savedPrefix': '已保存',
    'app.savedSuffix': '对 · ',
    'app.savedReboot': '重启设备后生效',
    'app.closeLabel': '关闭',

    'app.envDemo': '⚠ 演示模式: 未检测到 KernelSU WebUI 环境(ksu), 改动仅保存在本地存储',
    'app.envReadFailed': '⚠ 配置读取失败: {msg}——页面仍可编辑, 但保存前请排查',

    'doc.cardTitle': '使用说明',
    'doc.cardBadge': '操作文档',
    'doc.liRebootTitle': '重启生效：',
    'doc.liRebootBody': '挂载对由开机时的 <code>metamount.sh</code> 应用，保存后需重启设备。',
    'doc.liPartitionsTitle': '六分区无需配置：',
    'doc.liPartitionsBody': '普通模块的 <code>system / vendor / product / system_ext / odm / oem</code> 由引擎自动挂载，<u>不要</u>为它们添加自定义对（会双重挂载）；自定义对用于其他路径（如 <code>/apex</code>）。',
    'doc.liPathTitle': '路径规则：',
    'doc.liPathBody': '源与目标均为绝对路径，不能含空格或特殊字符；文件级覆盖、保留源目录结构。',
    'doc.liSwitchTitle': '模块开关：',
    'doc.liSwitchBody': '「挂载状态」中可针对模块开启/关闭下次开机挂载；手动关闭不会被自动打开，冲突自动关闭则在冲突消失后自动恢复。',
    'doc.exampleTitle': '自定义配置示例',
    'doc.exampleBody': '# 配置文件格式: 每行一个挂载对 "源目录:目标目录", # 开头为注释\n# 也可经下方UI界面直接设置\n# 示例: 把本元模块 apex/ 目录的内容覆盖到 /apex\n/data/adb/modules/meta-bindmount/apex:/apex\n\n# 例: 用设备上的目录替换系统路径(目标需为绝对路径)\n/data/local/tmp/my-hosts:/system/etc/hosts',
    'doc.confBody': '配置写入 <code>/data/adb/modules/meta-bindmount/mount_pairs.conf</code>；注释会统一移到文件顶部并原样保留，空行保存时清理，行内 <code>#</code> 注释不保留（请用整行注释）。挂载目标路径必须预先存在，对后解密/挂载的目标路径开机时最多等待 10 秒出现，超时则该对挂载跳过；挂载保留目录结构，目标下的子目录可由本模块创建，无需预先存在。',
    'doc.linkText': '完整文档（工作原理 / 文件级语义 / 冲突规则 / 排障）→',

    'doc.viewLabel': '完整文档',
    'doc.back': '← 返回',
    'doc.whatTitle': '它做什么',
    'doc.whatBody': '本元模块接管 KernelSU / APatch 的模块挂载：开机时扫描全部已启用模块，把模块文件以<strong>文件级覆盖</strong>方式挂进系统分区（不实际修改任何分区，取消挂载重启后还原）。同时支持把任意源目录覆盖到任意目标路径（自定义挂载对），以及用 WebUI 可视化管理。',
    'doc.howTitle': '工作原理',
    'doc.howBody': 'post-fs-data 阶段\n└─ metamount.sh\n   ├─ 预扫描普通模块的重复目标文件, 自动停用全部涉事模块\n   ├─ 收集启用模块的分区目录与自定义挂载对, 逐条目分类\n   │   (文件替换 / 目录删除 / 目录替换 / 文件删除 / 新增)\n   ├─ 按目标父目录分桶, 三路执行:\n   │   ├─ 纯替换桶 → 逐文件: 复制进环境 tmpfs → bind 到目标\n   │   ├─ 目录删除/替换桶 → staged 构造(空目录/模块内容)\n   │   │   → bind 到目标\n   │   └─ 混合桶(含新增/文件删除) → tmpfs 组: 复制原目录 → 应用增删改\n   │        → bind 回父目录\n   └─ 同步 SELinux 上下文',
    'doc.memTitle': '内存模型',
    'doc.memIntro': '按操作类型分流，代价差别很大：',
    'doc.memReplaceTitle': '替换已有文件：',
    'doc.memReplaceBody': '只复制该文件，内存代价仅为该文件本身',
    'doc.memDirTitle': '删除 / 替换目录：',
    'doc.memDirBody': '构造空目录或模块内容目录，删除预装 App 不会复制整个 app 目录',
    'doc.memMixedTitle': '同一目录内混合增删改：',
    'doc.memMixedBody': '整目录复制',
    'doc.memNewTitle': '新增路径：',
    'doc.memNewBody': 'bind 无法凭空创造路径，引擎把最近的已存在目标祖先整树复制进 tmpfs(=内存)；超过复制上限（引擎设置可调，默认 64MB）时默认整组不挂载并记失败（宁可不挂也不吃内存），开启「大目录组 overlayfs 回退」后改用 overlayfs 增量挂载——内存只耗模块内容',
    'doc.semTitle': '文件级语义（对齐 Magisk/KSU 约定）',
    'doc.semHeadIntent': '意图',
    'doc.semHeadHow': '模块内做法',
    'doc.semHeadWhy': '原理',
    'doc.semAddIntent': '新增/替换文件',
    'doc.semAddHow': '放同名文件',
    'doc.semAddWhy': '挂载时覆盖原文件',
    'doc.semDelIntent': '删除系统文件',
    'doc.semDelHow': '<code>mknod &lt;同名路径&gt; c 0 0</code>（安装器 <code>REMOVE</code> 列表自动生成）',
    'doc.semDelWhy': '引擎在 bind 副本中剔除对应文件',
    'doc.semDelDirIntent': '删除目录（如预装 App）',
    'doc.semDelDirHow': '同上，或在该目录内放普通文件 <code>.remove</code>',
    'doc.semDelDirWhy': '引擎 bind 一个空目录到目标，遮蔽整棵子树；.remove 后代不收集、优先于 .replace，分区根标记无效',
    'doc.semReplIntent': '目录整体替换',
    'doc.semReplHow': '<code>setfattr -n trusted.overlay.opaque -v y &lt;目录&gt;</code>（<code>REPLACE</code> 列表自动处理）',
    'doc.semReplWhy': '引擎 bind 只含模块内容的目录',
    'doc.semNote': '删除/替换只作用于<strong>内存中的挂载视图</strong>，重启后系统分区原样。目录删除/替换是 bind 遮蔽：视图是空目录或仅含模块内容的目录（目录仍存在但为空），而非条目完全消失。opaque 检测依赖 <code>getfattr</code>，不可用时自动降级为普通目录，其余挂载不受影响。',
    'doc.conflictTitle': '模块冲突与开关',
    'doc.conflictBody': '多个普通模块挂载同一目标内容时会产生冲突，涉事模块开机会跳过均不挂载。多个模块删除同一路径则合并为一次删除（0:0 与 .remove 同义），不判冲突。共同经过目录不算冲突；自定义挂载对不参与该判定。',
    'doc.conflictSwitchBody': '冲突自动关闭与手动 <code>skip_mount</code> 分开记录：每次开机重新检测，冲突消失后自动恢复。开关可手动重新打开；若下次开机冲突仍在会再次自动关闭。手动关闭则保持关闭，不会被自动打开。',
    'doc.relTitle': '与 KernelSU / APatch 的关系',
    'doc.relOneTitle': '同时只能有一个：',
    'doc.relOneBody': '本引擎不搬移模块文件，安装与卸载不影响普通模块；从其它元模块切换时，普通模块的挂载文件可能已经被对方搬移，普通模块异常时请重装对应模块。',
    'doc.relSourceBody': '挂载 source 支持环境为 <code>KSU</code> 或 <code>APatch</code>，与对应 root 管理器一致。',
    'doc.relFlagsBody': '模块级标记 <code>disable</code> / <code>remove</code> / <code>skip_mount</code> 的行为与 KernelSU / APatch 内置逻辑一致。',
    'doc.troubleTitle': '排障',
    'doc.troubleVerify': '验证挂载是否生效：<code>grep -E \' (KSU|APatch) \' /proc/mounts</code>',
    'doc.troubleStatus': '查看本次开机引擎处理结果：WebUI 的「挂载状态」卡（按模块与挂载对分组，可展开看逐条路径与失败原因）',
    'doc.troubleLog': '需要引擎日志时，取消 <code>metamount.sh</code> 顶部两行 <code>exec &gt; /data/local/tmp/metamount.log 2&gt;&amp;1</code> 的注释后重启',

    'engine.cardLabel': '引擎设置',
    'engine.cardTitle': '引擎设置',
    'engine.cardSubtitle': '写入 engine.conf，重启后生效',
    'engine.confLabel': '引擎配置',
    'engine.emptyTitle': '文件删除显示为空文件',
    'engine.emptyOff': '文件删除实现为移除文件',
    'engine.emptyDesc': '开启后，模块用 whiteout（<code>REMOVE</code>）删除的<strong>文件</strong>显示为 0 字节空文件而非从视图中消失，可避免为删除文件复制整个父目录（内存 O(1)）。默认关闭（与 Magisk/KSU 的"消失"语义一致）。目录删除/目录替换不受影响。',
    'engine.overlayTitle': '大目录组 overlayfs 回退',
    'engine.overlayOff': '大目录组超限跳过挂载',
    'engine.overlayDesc': '开启后，需要目录视图的组在祖先目录超过下方复制上限时不再整组失败，改用 overlayfs 增量挂载（原目录为 lower，仅新增内容占内存，source 随环境为 KSU / APatch）。默认关闭（超限组如实记失败，宁可不挂也不吃内存）。',
    'engine.limitTitle': 'tmpfs 组复制上限（MB）',
    'engine.limitDesc': '新增路径需要目录视图时，最近已存在祖先目录整树复制进 tmpfs（内存）的上限，单位 MB，支持小数。超过后按上面的开关整组失败或回退 overlayfs。留空恢复默认 64MB。',
    'engine.limitAria': 'tmpfs 组复制上限，单位 MB',

    'pair.listLabel': '挂载对列表',
    'pair.add': '＋ 添加挂载对',
    'pair.srcField': '源目录',
    'pair.tgtField': '目标路径',
    'pair.confLabel': '配置',
    'pair.srcLabel': '源目录(模块内容或任意可读目录)',
    'pair.tgtLabel': '目标路径(文件按原目录结构覆盖到此)',
    'pair.check': '检查',
    'pair.recheck': '重新检查',
    'pair.deleteTitle': '删除此挂载对',
    'pair.deleteAria': '删除第 {n} 行挂载对',
    'pair.srcAria': '第 {n} 行的源目录',
    'pair.tgtAria': '第 {n} 行的目标路径',
    'pair.unsetSrc': '未填写源目录',
    'pair.unsetTgt': '未填写目标',
    'pair.notConfigured': '未配置挂载对',
    'pair.emptyHint': '待填写(完全为空的行不会保存)',
    'pair.srcExists': '源目录存在',
    'pair.tgtExists': '目标路径已存在',
    'pair.formatOk': '格式有效',
    'pair.countChip': '{n} 对',
    'pair.countChipErr': '{n} 对 · {e} 错',
    'pair.errSummary': '有 {n} 处错误',
    'pair.unsavedHint': '共 {n} 对 · 未保存',
    'pair.totalHint': '共 {n} 对',

    'status.cardLabel': '挂载状态',
    'status.cardTitle': '挂载状态',
    'status.cardSubtitle': '本次开机处理结果；模块开关在重启后生效',
    'status.refreshTitle': '刷新',
    'status.refreshAria': '刷新挂载状态',
    'status.stateOk': '挂载正常',
    'status.statePart': '部分正常',
    'status.stateFailed': '挂载失败',
    'status.stateConflict': '发现冲突',
    'status.stateEmpty': '本次无挂载条目',
    'status.reading': '读取下次开机挂载开关…',
    'status.switchAria': '{id} 下次开机挂载',
    'status.switchConflictAuto': '冲突，已自动关闭（可手动开启）',
    'status.switchConflictPending': '下次开机挂载；若冲突仍在将自动关闭',
    'status.switchOn': '下次开机挂载',
    'status.switchOff': '下次开机已手动关闭',
    'status.switchReadFailed': '开关读取失败，请刷新重试',
    'status.summaryEmpty': '本次开机无挂载条目(安装后重启生效)',
    'status.summaryConflict': '发现冲突模块: {list}；本次已全部自动关闭，可手动开启，冲突消失后自动恢复',
    'status.chipModules': '模块 {n}',
    'status.chipCustom': '自定义对 {n}',
    'status.chipOk': '{icon} 正常 {n}',
    'status.chipPart': '{icon} 部分 {n}',
    'status.chipFail': '{icon} 失败 {n}',
    'status.chipEmpty': '无条目 {n}',
    'status.chipConflict': '{icon} 冲突 {n}',
    'status.idleTitle': '无挂载需求的模块（{n}）',
    'status.idleSub': '一级目录无六分区内容，展开仍可调整挂载开关',
    'status.groupCustom': '自定义挂载对',
    'status.groupBadge': '{label} · {n} 条',
    'status.groupEmpty': '本次开机无挂载条目；可通过上方开关调整下次开机状态',

    'mounts.cardLabel': '当前生效的挂载',
    'mounts.cardTitle': '当前生效的挂载',
    'mounts.cardSubtitle': '本次开机 source 为 KSU / APatch 的挂载（/proc/mounts）',
    'mounts.refreshTitle': '刷新',
    'mounts.refreshAria': '刷新当前挂载',
    'mounts.notLoaded': '尚未加载',
    'mounts.empty': '(本次开机未观察到 KSU 挂载)',
    'mounts.demoUnavailable': '演示模式下不可用——在 KernelSU Manager 中打开本页面可查看',
    'mounts.tip': '若刚安装本元模块, 请先重启设备; 重启后仍为空时, 请在 metamount.sh 顶部取消日志注释并查看 /data/local/tmp/metamount.log',
    'mounts.total': '本次开机共有 {n} 个挂载',

    'modal.title': '确认保存',
    'modal.warn': '⚠️ 写入后需<strong>重启设备</strong>，新配置才会开机应用。',
    'modal.blockHead': '将写入 mount_pairs.conf：',
    'modal.cancel': '取消',
    'modal.confirm': '写入',
    'modal.previewEmpty': '(空文件——所有挂载对将被清除)',
    'modal.summary': '共 {n} 对挂载对{note}。',
    'modal.summaryNote': ',其中 {n} 对有警告(详见行内提示)',

    'save.hint': '共 0 对',
    'save.btn': '保存',

    'msg.errBothRequired': '源目录与目标路径需同时填写',
    'msg.errAbsPrefix': '{name}必须以 / 开头(绝对路径)',
    'msg.errRootPath': '{name}不能为根目录 /(引擎拒绝整树扫描/覆盖)',
    'msg.errTrailingSlash': '{name}不能以 / 结尾(会导致引擎前缀换算失效)',
    'msg.errDoubleSlash': '{name}不能包含连续斜杠',
    'msg.errDotSegment': '{name}不能包含 . 或 .. 路径段(会逃逸目标根)',
    'msg.errBadChars': '{name}含不允许的字符(仅支持字母/数字/中文/._-/, 不能有空格与引号等)',
    'msg.errSamePath': '源目录与目标路径不能相同',
    'msg.errNestedPath': '源目录与目标路径不能互相嵌套',
    'msg.errDuplicate': '与其他挂载对重复',
    'msg.errDuplicateSrc': '同一源目录只能配置一个目标(引擎无法按文件区分同源多目标)',
    'msg.warnSameTarget': '目标 {tgt} 与其他挂载对相同: 引擎按顺序叠加, 后写入者生效',
    'msg.warnNestedTarget': '目标 {tgt} 与其他挂载对的目标存在嵌套: 引擎按顺序叠加, 后写入者生效',
    'msg.warnAutoPartition': '目标 {tgt} 属于引擎自动挂载的六个分区: 普通模块的同名目录已由引擎处理, 手动添加仅用于特殊用途',
    'msg.warnSrcMissing': '源目录当前不存在(重启前请确认路径, 或点“检查”复查)',
    'msg.warnTgtMissing': '目标路径当前不存在: 开机时引擎最多等待 10 秒, 超时则该挂载对的文件跳过',
    'msg.warnSrcCheckFailed': '源目录检查失败(权限/超时), 请重试',
    'msg.warnTgtCheckFailed': '目标路径检查失败(权限/超时), 请重试',
    'msg.errLimitNotNumber': '复制上限必须是大于 0 的 MB 数值',
    'msg.errLimitRange': '复制上限必须大于 0，且换算后至少为 1KB',
    'msg.errTimeout': '命令执行超时',
    'msg.errReadFailed': '{label}读取失败: {detail}',
    'msg.errDecodeFailed': '{label}解码失败(文件内容不是 UTF-8 文本)',
    'msg.errTooLarge': '配置过大({size} KB), 上限 {max} KB',
    'msg.errWriteFailed': '写入失败: {detail}',
    'msg.errBadModuleId': '非法模块 ID',
    'msg.errModuleListFailed': '读取模块列表失败(errno {errno})',
    'msg.errModuleSwitchReadFailed': '读取模块挂载开关失败(errno {errno})',
    'msg.errModuleSwitchWriteFailed': '写入模块挂载开关失败(errno {errno})',
    'msg.errModuleDirMissing': '模块目录不存在',
    'msg.errMountsReadFailed': '读取 /proc/mounts 失败',
    'msg.errStatusReadFailed': '读取失败: {detail}',
    'msg.errModuleListWarning': '模块列表读取失败: {detail}',
    'msg.demoConfig': '# (演示模式) 在 KernelSU Manager 中打开本页面可管理真实配置\n',
    'msg.loading': '配置读取中, 请稍候再保存',
    'msg.loadingShort': '配置读取中, 请稍候',
    'msg.readFailedBlockSave': '原配置读取失败, 已禁止保存以防覆盖; 请排查后刷新页面重试',
    'msg.incompleteRows': '有未填写完整的挂载对',
    'msg.hasErrors': '存在校验错误, 请先修正红色项',
    'msg.configChanged': '配置已变化, 未写入旧预览; 请重新保存',
    'msg.configChangedErrors': '配置已变化且存在校验错误, 请修正后重新保存',
    'msg.writing': '写入中…',
    'msg.previewSaved': '预览快照已保存; 写入期间的新改动尚未保存',
    'msg.saved': '已保存, 重启设备后生效',
    'msg.readFailedShort': '原配置读取失败, 已禁止保存',
    'msg.switchEnabled': '{id}: 已启用挂载，重启后生效',
    'msg.switchDisabled': '{id}: 已手动关闭挂载，重启后生效',
    'msg.switchSetFailed': '设置失败，请重试',
    'msg.engineConfReadFailed': '引擎设置读取失败, 已禁用设置: {detail}',
    'msg.engineOn': '已开启: {name}, 重启生效',
    'msg.engineOff': '已关闭: {name}, 重启生效',
    'msg.engineWriteFailed': '写入失败: {detail}',
    'msg.limitDefault': '已恢复默认上限 64MB, 重启后生效',
    'msg.limitSet': '已设置组复制上限 {value}MB, 重启后生效'
  };

  var en = {
    'app.title': 'Custom Mount Pairs',
    'app.subtitle': 'meta-bindmount metamodule',
    'app.pairCountTitle': 'Number of configured mount pairs',
    'app.langLabel': 'Language',

    'app.savedPrefix': 'Saved',
    'app.savedSuffix': ' pairs · ',
    'app.savedReboot': 'takes effect after reboot',
    'app.closeLabel': 'Close',

    'app.envDemo': '⚠ Demo mode: KernelSU WebUI environment (ksu) not detected, changes are stored in local storage only',
    'app.envReadFailed': '⚠ Failed to read config: {msg} — the page is still editable, but fix this before saving',

    'doc.cardTitle': 'Usage',
    'doc.cardBadge': 'Guide',
    'doc.liRebootTitle': 'Takes effect on reboot:',
    'doc.liRebootBody': 'Mount pairs are applied by <code>metamount.sh</code> at boot, so save and reboot the device.',
    'doc.liPartitionsTitle': 'No config for the six partitions:',
    'doc.liPartitionsBody': 'The <code>system / vendor / product / system_ext / odm / oem</code> directories of regular modules are mounted by the engine automatically, <u>do not</u> add custom pairs for them (that would mount twice); custom pairs are for other paths such as <code>/apex</code>.',
    'doc.liPathTitle': 'Path rules:',
    'doc.liPathBody': 'Both source and target must be absolute paths without spaces or special characters; overrides are file-level and keep the source directory structure.',
    'doc.liSwitchTitle': 'Module switches:',
    'doc.liSwitchBody': 'In "Mount status" you can enable or disable mounting per module for the next boot; a manual disable is never auto-enabled, while an auto-disable on conflict recovers once the conflict is gone.',
    'doc.exampleTitle': 'Configuration examples',
    'doc.exampleBody': '# Config file format: one mount pair "source:target" per line, # starts a comment\n# You can also set it up directly in the UI below\n# Example: overlay this metamodule\'s apex/ directory onto /apex\n/data/adb/modules/meta-bindmount/apex:/apex\n\n# Example: replace a system path with a directory on the device (target must be absolute)\n/data/local/tmp/my-hosts:/system/etc/hosts',
    'doc.confBody': 'The config is written to <code>/data/adb/modules/meta-bindmount/mount_pairs.conf</code>; comments are moved to the top of the file and kept as is, blank lines are removed on save, and trailing <code>#</code> comments are not preserved (use whole-line comments). The mount target path must exist beforehand; for targets that are decrypted or mounted later, the engine waits at most 10 seconds at boot and skips that pair on timeout; mounting keeps the directory structure and subdirectories under the target can be created by this module, they need not exist beforehand.',
    'doc.linkText': 'Full documentation (how it works / file-level semantics / conflict rules / troubleshooting) →',

    'doc.viewLabel': 'Full documentation',
    'doc.back': '← Back',
    'doc.whatTitle': 'What it does',
    'doc.whatBody': 'This metamodule takes over module mounting for KernelSU / APatch: at boot it scans all enabled modules and mounts their files into the system partitions as <strong>file-level</strong> overrides (no partition is actually modified, unmounting and rebooting restores everything). It also supports overlaying any source directory onto any target path (custom mount pairs), plus visual management through the WebUI.',
    'doc.howTitle': 'How it works',
    'doc.howBody': 'post-fs-data stage\n└─ metamount.sh\n   ├─ pre-scan regular modules for duplicate target files, auto-disable all modules involved\n   ├─ collect partition dirs of enabled modules and custom mount pairs, classify each entry\n   │   (file replace / dir delete / dir replace / file delete / add)\n   ├─ bucket by target parent dir, three-way execution:\n   │   ├─ pure-replace bucket → per file: copy into env tmpfs → bind onto target\n   │   ├─ dir delete/replace bucket → staged build (empty dir / module content)\n   │   │   → bind onto target\n   │   └─ mixed bucket (incl. adds / file deletes) → tmpfs group: copy the\n   │        original dir → apply add/delete/modify → bind back to parent dir\n   └─ sync SELinux contexts',
    'doc.memTitle': 'Memory model',
    'doc.memIntro': 'Cost differs greatly by operation type:',
    'doc.memReplaceTitle': 'Replace an existing file:',
    'doc.memReplaceBody': 'only that file is copied, so memory cost is just the file itself',
    'doc.memDirTitle': 'Delete / replace a directory:',
    'doc.memDirBody': 'builds an empty dir or a module-content dir, deleting a preinstalled app does not copy the whole app directory',
    'doc.memMixedTitle': 'Mixed add/delete/modify within one directory:',
    'doc.memMixedBody': 'copies the whole directory',
    'doc.memNewTitle': 'New paths:',
    'doc.memNewBody': 'bind cannot create paths out of thin air, the engine copies the nearest existing target ancestor into tmpfs (= RAM); when it exceeds the copy limit (adjustable in engine settings, default 64MB) the group is not mounted and recorded as failed by default (better no mount than eating all memory), with the "large-directory overlayfs fallback" enabled it switches to overlayfs — memory is spent on module content only',
    'doc.semTitle': 'File-level semantics (Magisk/KSU conventions)',
    'doc.semHeadIntent': 'Intent',
    'doc.semHeadHow': 'What to put in the module',
    'doc.semHeadWhy': 'How it works',
    'doc.semAddIntent': 'Add/replace a file',
    'doc.semAddHow': 'put a file with the same name',
    'doc.semAddWhy': 'mounted over the original at boot',
    'doc.semDelIntent': 'Delete a system file',
    'doc.semDelHow': '<code>mknod &lt;same-path&gt; c 0 0</code> (auto-generated by the installer <code>REMOVE</code> list)',
    'doc.semDelWhy': 'the engine drops it from the bind copy',
    'doc.semDelDirIntent': 'Delete a directory (e.g. a preinstalled app)',
    'doc.semDelDirHow': 'same as above, or a plain file <code>.remove</code> inside that directory',
    'doc.semDelDirWhy': 'the engine binds an empty dir onto the target, masking the whole subtree; .remove descendants are not collected, it wins over .replace, and a partition-root marker is invalid',
    'doc.semReplIntent': 'Replace a directory wholesale',
    'doc.semReplHow': '<code>setfattr -n trusted.overlay.opaque -v y &lt;dir&gt;</code> (handled by the <code>REPLACE</code> list)',
    'doc.semReplWhy': 'the engine binds a dir containing only module content',
    'doc.semNote': 'Deletion and replacement only affect the <strong>in-memory mount view</strong>; partitions are untouched and revert on reboot. Directory delete and replace are bind masks: the view is an empty dir or a dir with only module content (the dir still exists but is empty), not a path that disappears. Opaque detection relies on <code>getfattr</code>; when unavailable, opaque dirs degrade to plain dirs and other mounts are unaffected.',
    'doc.conflictTitle': 'Module conflicts and switches',
    'doc.conflictBody': 'When multiple regular modules mount the same target content a conflict arises, and all involved modules are skipped and not mounted at boot. Multiple modules deleting the same path merge into one deletion (0:0 and .remove are equivalent) and are not a conflict. Merely sharing a directory is not a conflict; custom mount pairs do not participate in this check.',
    'doc.conflictSwitchBody': 'Auto-disable on conflict and manual <code>skip_mount</code> are recorded separately: re-checked on every boot, auto-recovered once the conflict is gone. Switches can be re-enabled manually; if the conflict persists at next boot they are auto-disabled again. Manual off stays off and is never auto-enabled.',
    'doc.relTitle': 'Relation to KernelSU / APatch',
    'doc.relOneTitle': 'Only one at a time:',
    'doc.relOneBody': 'This engine never moves module files, so installing or uninstalling it does not affect regular modules; when switching from another metamodule, the mount files of regular modules may already have been relocated by it, so reinstall the affected modules if regular modules misbehave.',
    'doc.relSourceBody': 'The supported mount source environments are <code>KSU</code> or <code>APatch</code>, matching the corresponding root manager.',
    'doc.relFlagsBody': 'Module-level markers <code>disable</code> / <code>remove</code> / <code>skip_mount</code> behave the same as the KernelSU / APatch built-ins.',
    'doc.troubleTitle': 'Troubleshooting',
    'doc.troubleVerify': 'Verify that mounts took effect: <code>grep -E \' (KSU|APatch) \' /proc/mounts</code>',
    'doc.troubleStatus': 'Inspect what the engine did this boot: the "Mount status" card in the WebUI (grouped by module and mount pair, expandable to per-entry paths and failure reasons)',
    'doc.troubleLog': 'For engine logs, uncomment the two <code>exec &gt; /data/local/tmp/metamount.log 2&gt;&amp;1</code> lines at the top of <code>metamount.sh</code> and reboot',

    'engine.cardLabel': 'Engine settings',
    'engine.cardTitle': 'Engine settings',
    'engine.cardSubtitle': 'Written to engine.conf, takes effect on reboot',
    'engine.confLabel': 'Engine config',
    'engine.emptyTitle': 'Show deleted files as empty files',
    'engine.emptyOff': 'file deletion reverts to removing the file',
    'engine.emptyDesc': 'When enabled, files deleted by a module with a whiteout (<code>REMOVE</code>) show up as 0-byte empty files instead of disappearing from the view, which avoids copying the whole parent directory for a deleted <strong>file</strong> (memory O(1)). Disabled by default (matching the "disappear" semantics of Magisk/KSU). Directory deletion and directory replacement are unaffected.',
    'engine.overlayTitle': 'Large-directory overlayfs fallback',
    'engine.overlayOff': 'oversized groups skip mounting on failure',
    'engine.overlayDesc': 'When enabled, a group that needs a directory view no longer fails as a whole once the ancestor directory exceeds the copy limit below; it switches to an incremental overlayfs mount (original dir as lower, only new content occupies memory, source follows the environment as KSU / APatch). Disabled by default (over-limit groups are recorded as failed honestly, better no mount than eating memory).',
    'engine.limitTitle': 'tmpfs group copy limit (MB)',
    'engine.limitDesc': 'The limit for copying the nearest existing ancestor directory into tmpfs (RAM) when a new path needs a directory view, in MB, decimals allowed. Beyond it the group fails as a whole or falls back to overlayfs depending on the switch above. Leave empty to restore the 64MB default.',
    'engine.limitAria': 'tmpfs group copy limit, in MB',

    'pair.listLabel': 'Mount pair list',
    'pair.add': '＋ Add mount pair',
    'pair.srcField': 'Source directory',
    'pair.tgtField': 'Target path',
    'pair.confLabel': 'Config',
    'pair.srcLabel': 'Source directory (module content or any readable directory)',
    'pair.tgtLabel': 'Target path (files are overlaid here keeping the original structure)',
    'pair.check': 'Check',
    'pair.recheck': 'Check again',
    'pair.deleteTitle': 'Delete this mount pair',
    'pair.deleteAria': 'Delete mount pair #{n}',
    'pair.srcAria': 'Source directory of row {n}',
    'pair.tgtAria': 'Target path of row {n}',
    'pair.unsetSrc': 'no source filled',
    'pair.unsetTgt': 'no target filled',
    'pair.notConfigured': 'no mount pair configured',
    'pair.emptyHint': 'To be filled in (completely empty rows are not saved)',
    'pair.srcExists': 'Source directory exists',
    'pair.tgtExists': 'Target path exists',
    'pair.formatOk': 'Format is valid',
    'pair.countChip': '{n} pair(s)',
    'pair.countChipErr': '{n} pair(s) · {e} error(s)',
    'pair.errSummary': '{n} error(s)',
    'pair.unsavedHint': '{n} pair(s) · not saved',
    'pair.totalHint': '{n} pair(s) total',

    'status.cardLabel': 'Mount status',
    'status.cardTitle': 'Mount status',
    'status.cardSubtitle': 'Result of this boot; module switches take effect after reboot',
    'status.refreshTitle': 'Refresh',
    'status.refreshAria': 'Refresh mount status',
    'status.stateOk': 'Mounted',
    'status.statePart': 'Partially mounted',
    'status.stateFailed': 'Mount failed',
    'status.stateConflict': 'Conflict found',
    'status.stateEmpty': 'No mount entries this boot',
    'status.reading': 'Reading next-boot mount switches…',
    'status.switchAria': 'Mount {id} on next boot',
    'status.switchConflictAuto': 'Conflict, auto-disabled (can be enabled manually)',
    'status.switchConflictPending': 'Mounts on next boot; will be auto-disabled again if the conflict remains',
    'status.switchOn': 'Mounts on next boot',
    'status.switchOff': 'Manually disabled for next boot',
    'status.switchReadFailed': 'Failed to read the switch, please refresh and retry',
    'status.summaryEmpty': 'No mount entries this boot (takes effect after installing and rebooting)',
    'status.summaryConflict': 'Conflicting modules found: {list}; all of them are auto-disabled this boot, you can enable them manually and they recover once the conflict is gone',
    'status.chipModules': 'Modules {n}',
    'status.chipCustom': 'Custom pairs {n}',
    'status.chipOk': '{icon} Mounted {n}',
    'status.chipPart': '{icon} Partial {n}',
    'status.chipFail': '{icon} Failed {n}',
    'status.chipEmpty': 'No entries {n}',
    'status.chipConflict': '{icon} Conflict {n}',
    'status.idleTitle': 'Modules without mount content ({n})',
    'status.idleSub': 'No six-partition content in the first-level directory; expand to adjust the mount switch anyway',
    'status.groupCustom': 'Custom mount pair',
    'status.groupBadge': '{label} · {n} entr(y/ies)',
    'status.groupEmpty': 'No mount entries this boot; use the switch above to adjust the next-boot state',

    'mounts.cardLabel': 'Effective mounts',
    'mounts.cardTitle': 'Effective mounts',
    'mounts.cardSubtitle': 'Mounts of this boot with source KSU / APatch (/proc/mounts)',
    'mounts.refreshTitle': 'Refresh',
    'mounts.refreshAria': 'Refresh effective mounts',
    'mounts.notLoaded': 'Not loaded yet',
    'mounts.empty': '(no KSU mount observed this boot)',
    'mounts.demoUnavailable': 'Unavailable in demo mode — open this page in KernelSU Manager to view it',
    'mounts.tip': 'If you just installed this metamodule, reboot first; if it is still empty after reboot, uncomment the log lines at the top of metamount.sh and check /data/local/tmp/metamount.log',
    'mounts.total': '{n} mounts this boot',

    'modal.title': 'Confirm save',
    'modal.warn': '⚠️ A <strong>reboot</strong> is required after writing, so the new config applies at boot.',
    'modal.blockHead': 'Will write to mount_pairs.conf:',
    'modal.cancel': 'Cancel',
    'modal.confirm': 'Write',
    'modal.previewEmpty': '(empty file — all mount pairs will be removed)',
    'modal.summary': '{n} mount pair(s) will be saved{note}.',
    'modal.summaryNote': ', {n} of them have warnings (see the inline hints)',

    'save.hint': '0 pairs in total',
    'save.btn': 'Save',

    'msg.errBothRequired': 'Both source directory and target path are required',
    'msg.errAbsPrefix': '{name} must start with / (absolute path)',
    'msg.errRootPath': '{name} cannot be the root directory / (the engine refuses whole-tree scan/override)',
    'msg.errTrailingSlash': '{name} cannot end with / (it breaks the engine prefix computation)',
    'msg.errDoubleSlash': '{name} cannot contain consecutive slashes',
    'msg.errDotSegment': '{name} cannot contain . or .. path segments (they escape the target root)',
    'msg.errBadChars': '{name} contains disallowed characters (only letters/digits/Chinese/._-/ are allowed, no spaces or quotes)',
    'msg.errSamePath': 'Source directory and target path cannot be the same',
    'msg.errNestedPath': 'Source directory and target path cannot be nested in each other',
    'msg.errDuplicate': 'Duplicates another mount pair',
    'msg.errDuplicateSrc': 'One source directory can only have one target (the engine cannot split one source across multiple targets per file)',
    'msg.warnSameTarget': 'Target {tgt} is the same as another mount pair: the engine stacks them in order and the later write wins',
    'msg.warnNestedTarget': 'Target {tgt} is nested in another mount pair\'s target: the engine stacks them in order and the later write wins',
    'msg.warnAutoPartition': 'Target {tgt} belongs to the six partitions the engine mounts automatically: the same directory of regular modules is already handled by the engine, adding it manually is only for special use',
    'msg.warnSrcMissing': 'The source directory does not exist right now (confirm the path before rebooting, or press "Check" to look again)',
    'msg.warnTgtMissing': 'The target path does not exist: the engine waits at most 10 seconds at boot and skips this pair\'s files on timeout',
    'msg.warnSrcCheckFailed': 'Source directory check failed (permission/timeout), please retry',
    'msg.warnTgtCheckFailed': 'Target path check failed (permission/timeout), please retry',
    'msg.errLimitNotNumber': 'The copy limit must be an MB value greater than 0',
    'msg.errLimitRange': 'The copy limit must be greater than 0 and at least 1KB after conversion',
    'msg.errTimeout': 'Command execution timed out',
    'msg.errReadFailed': 'Failed to read {label}: {detail}',
    'msg.errDecodeFailed': 'Failed to decode {label} (the content is not UTF-8 text)',
    'msg.errTooLarge': 'The config is too large ({size} KB), the limit is {max} KB',
    'msg.errWriteFailed': 'Write failed: {detail}',
    'msg.errBadModuleId': 'Invalid module ID',
    'msg.errModuleListFailed': 'Failed to read the module list (errno {errno})',
    'msg.errModuleSwitchReadFailed': 'Failed to read the module mount switch (errno {errno})',
    'msg.errModuleSwitchWriteFailed': 'Failed to write the module mount switch (errno {errno})',
    'msg.errModuleDirMissing': 'The module directory does not exist',
    'msg.errMountsReadFailed': 'Failed to read /proc/mounts',
    'msg.errStatusReadFailed': 'Read failed: {detail}',
    'msg.errModuleListWarning': 'Failed to read the module list: {detail}',
    'msg.demoConfig': '# (demo mode) Open this page in KernelSU Manager to manage the real config\n',
    'msg.loading': 'Config is still loading, please wait before saving',
    'msg.loadingShort': 'Config is still loading, please wait',
    'msg.readFailedBlockSave': 'Failed to read the original config, saving is blocked to avoid overwriting it; fix the problem and refresh the page',
    'msg.incompleteRows': 'Some mount pairs are not filled in completely',
    'msg.hasErrors': 'There are validation errors, please fix the red items first',
    'msg.configChanged': 'The config changed, the old preview was not written; please save again',
    'msg.configChangedErrors': 'The config changed and there are validation errors, please fix them and save again',
    'msg.writing': 'Writing…',
    'msg.previewSaved': 'The preview snapshot was saved; changes made while writing are not saved yet',
    'msg.saved': 'Saved, takes effect after reboot',
    'msg.readFailedShort': 'Failed to read the original config, saving is blocked',
    'msg.switchEnabled': '{id}: mounting enabled, takes effect after reboot',
    'msg.switchDisabled': '{id}: mounting manually disabled, takes effect after reboot',
    'msg.switchSetFailed': 'Failed to set the switch, please retry',
    'msg.engineConfReadFailed': 'Failed to read the engine settings, they are disabled: {detail}',
    'msg.engineOn': 'Enabled: {name}, takes effect on reboot',
    'msg.engineOff': 'Disabled: {name}, takes effect on reboot',
    'msg.engineWriteFailed': 'Write failed: {detail}',
    'msg.limitDefault': 'Restored the default limit of 64MB, takes effect after reboot',
    'msg.limitSet': 'Set the group copy limit to {value}MB, takes effect after reboot'
  };

  var DICTS = { zh: zh, en: en };
  var STORAGE_KEY = 'mb.lang';
  var current = 'zh';

  /* 优先用户显式选择; 否则按浏览器语言检测, 仅支持 zh/en, 其余默认中文 */
  function detect() {
    var saved = null;
    try { saved = global.localStorage.getItem(STORAGE_KEY); } catch (_) { /* 无存储环境时用默认值 */ }
    if (saved && DICTS[saved]) return saved;
    var lang = (global.navigator && (global.navigator.language || global.navigator.userLanguage)) || '';
    return /^en/i.test(lang) ? 'en' : 'zh';
  }

  function interpolate(str, params) {
    if (!params) return str;
    return str.replace(/\{(\w+)\}/g, function (m, key) {
      return Object.prototype.hasOwnProperty.call(params, key) ? String(params[key]) : m;
    });
  }

  /* 取当前语言文案; 缺键时回退中文, 再缺则返回键名本身, 不静默丢文案 */
  function t(key, params) {
    var dict = DICTS[current] || DICTS.zh;
    var str = dict[key];
    if (str === undefined) str = DICTS.zh[key];
    if (str === undefined) return key;
    return interpolate(str, params);
  }

  function setLang(lang) {
    if (!DICTS[lang]) return current;
    current = lang;
    try { global.localStorage.setItem(STORAGE_KEY, lang); } catch (_) { /* 无存储环境时仅本次生效 */ }
    try { global.document.documentElement.lang = lang === 'en' ? 'en' : 'zh-CN'; } catch (_) { /* 无 DOM 时忽略 */ }
    return current;
  }

  function getLang() { return current; }

  /* 翻译静态标记: data-i18n 取纯文本, data-i18n-html 允许词典值含内联标签(code/strong/u),
   * data-i18n-attr="title:key,aria-label:key" 按属性替换。
   * html 变体只用于自有静态词典内容, 严禁把用户输入传入 t() 后再用 html 变体渲染。 */
  function applyStatic(root) {
    var scope = root || global.document;
    if (!scope || !scope.querySelectorAll) return;
    var nodes = scope.querySelectorAll('[data-i18n]');
    for (var i = 0; i < nodes.length; i++) {
      var el = nodes[i];
      var key = el.getAttribute('data-i18n');
      if (!key) continue;
      el.textContent = t(key);
    }
    var htmlNodes = scope.querySelectorAll('[data-i18n-html]');
    for (var h = 0; h < htmlNodes.length; h++) {
      var hel = htmlNodes[h];
      var hkey = hel.getAttribute('data-i18n-html');
      if (!hkey) continue;
      hel.innerHTML = t(hkey);
    }
    var attrNodes = scope.querySelectorAll('[data-i18n-attr]');
    for (var j = 0; j < attrNodes.length; j++) {
      var node = attrNodes[j];
      var spec = node.getAttribute('data-i18n-attr');
      if (!spec) continue;
      var pairs = spec.split(',');
      for (var k = 0; k < pairs.length; k++) {
        var bits = pairs[k].split(':');
        var attr = bits[0].trim();
        var akey = bits[1].trim();
        if (attr && akey) node.setAttribute(attr, t(akey));
      }
    }
  }

  global.I18N = {
    t: t,
    setLang: setLang,
    getLang: getLang,
    applyStatic: applyStatic,
    detect: detect
  };
})(typeof window !== 'undefined' ? window : globalThis);
