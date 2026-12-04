/*
 * meta-bindmount WebUI —— 可视化管理 mount_pairs.conf
 *
 * 分层: 纯逻辑层(parse/serialize/validate, 无 DOM 依赖, 可独立单测)
 *       环境层(ksu.exec 桥接, 文件读写经 base64 规避 shell 转义)
 *       UI 层(DOM 构建, 不用 innerHTML 拼接用户输入)
 *
 * exec 桥接方式与官方 kernelsu npm 包(kernelsu@3.3.0)一致:
 * ksu.exec(command, optionsJson, callbackName) → window[callbackName](errno, stdout, stderr)
 */

/* ============ 常量 ============ */

// 配置文件固定路径(引擎读同一份)
const CONF_PATH = '/data/adb/modules/meta-bindmount/mount_pairs.conf';
const ENGINE_CONF_PATH = '/data/adb/modules/meta-bindmount/engine.conf';
// 引擎自动挂载的六个分区——自定义对的目标命中时给出警告(避免与自动挂载重复)
const AUTO_PARTS = ['/system', '/vendor', '/product', '/system_ext', '/odm', '/oem'];
// 路径白名单: 必须以 / 开头, 仅允许字母(含中文)/数字/._-/
// 引擎按空白分词, 因此空格天然非法; 引号与 $、; 等字符会破坏本页的 shell 调用, 一并排除
const PATH_RE = /^\/[\p{L}\p{N}._/-]*$/u;
const DOT_SEGMENT_RE = /\/(?:\.{1,2})(?:\/|$)/;

/* 与引擎的路径接受条件保持一致, 供红框与远端检查共同使用 */
function isPathInputValid(v) {
  return v.startsWith('/') && v !== '/' && !v.endsWith('/') &&
    !v.includes('//') && !DOT_SEGMENT_RE.test(v) && PATH_RE.test(v);
}

const HAS_KSU = typeof ksu !== 'undefined';

/* ============ 国际化 ============ */
/* 文案取自 i18n.js 的词典; 词典缺失时回退中文, 再缺显示键名, 不静默丢文案 */
const I18N = (typeof window !== 'undefined' && window.I18N) ||
  (typeof globalThis !== 'undefined' && globalThis.I18N) || null;
function t(key, params) {
  if (I18N && typeof I18N.t === 'function') return I18N.t(key, params);
  return key;
}

/* ============ 纯逻辑层 ============ */

/* UTF-8 安全的 base64(btoa/atob 只支持 Latin-1, 配置含中文注释)
 * 分块编码: 一次性展开大数组会触发调用栈上限 */
function utf8ToB64(str) {
  const bytes = new TextEncoder().encode(str);
  let bin = '';
  const CHUNK = 0x8000;
  for (let i = 0; i < bytes.length; i += CHUNK) {
    bin += String.fromCharCode.apply(null, bytes.subarray(i, i + CHUNK));
  }
  return btoa(bin);
}
/* 严格解码: 非 UTF-8 内容直接报错, 避免替换字符污染后再写回 */
function b64ToUtf8(b64) {
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
}

/* 解析配置, 语义与 metamount.sh 引擎逐词对齐:
 * - 空行与 # 开头的行 → 注释区; 注释行保存时原样写回, 空行保存时清理(防往返累积)
 * - 其余行按空白分词: 含冒号的词是挂载对(第一个冒号分割, 同 ${pair%:*}/${pair#*:});
 *   # 开头的词与无冒号的词引擎都会跳过(前者是注释词, 后者 src=tgt 被重叠检测丢弃),
 *   无冒号词保留到注释区避免内容丢失
 * 注意: 行内注释词(# 后缀)在保存后会丢失, 请使用整行注释
 */
function parseConf(text) {
  const comments = [];
  const pairs = [];
  for (const rawLine of String(text || '').split('\n')) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) {
      comments.push(rawLine);
      continue;
    }
    for (const token of line.split(/\s+/)) {
      if (!token || token.startsWith('#')) continue;
      const i = token.indexOf(':');
      if (i > 0) pairs.push({ src: token.slice(0, i), tgt: token.slice(i + 1) });
      else comments.push(token);
    }
  }
  return { comments, pairs };
}

/* 序列化: 注释区(过滤纯空行) + 每对一行 */
function serializeConf(comments, pairs) {
  const lines = (comments || []).filter(c => String(c).trim());
  for (const p of pairs || []) lines.push(`${p.src}:${p.tgt}`);
  return lines.length ? lines.join('\n') + '\n' : '';
}

/* 单行校验: 返回 {errors, warnings}; allRows 用于重复检测 */
function validateRow(row, allRows) {
  const errors = [];
  const warnings = [];
  const src = (row.src || '').trim();
  const tgt = (row.tgt || '').trim();
  const half = (!!src) !== (!!tgt);

  if (half) {
    errors.push(t('msg.errBothRequired'));
    return { errors, warnings, empty: false, half: true };
  }
  if (!src && !tgt) return { errors, warnings, empty: true, half: false };

  for (const [name, v] of [[t('pair.srcField'), src], [t('pair.tgtField'), tgt]]) {
    if (!v.startsWith('/')) errors.push(t('msg.errAbsPrefix', { name }));
    else if (v === '/') errors.push(t('msg.errRootPath', { name }));
    else if (v.endsWith('/')) errors.push(t('msg.errTrailingSlash', { name }));
    else if (v.includes('//')) errors.push(t('msg.errDoubleSlash', { name }));
    else if (DOT_SEGMENT_RE.test(v)) errors.push(t('msg.errDotSegment', { name }));
    else if (!PATH_RE.test(v)) errors.push(t('msg.errBadChars', { name }));
  }
  if (src === tgt) errors.push(t('msg.errSamePath'));
  else if (src.startsWith(tgt + '/') || tgt.startsWith(src + '/')) errors.push(t('msg.errNestedPath'));

  const dup = (allRows || []).some(r => r !== row && r.src.trim() === src && r.tgt.trim() === tgt);
  const dupSrc = (allRows || []).some(r => r !== row && r.src.trim() === src);
  if (dup) errors.push(t('msg.errDuplicate'));
  else if (dupSrc) errors.push(t('msg.errDuplicateSrc'));
  // 跨行目标冲突: 同目标或目标互相嵌套时按顺序叠加, 后者生效
  for (const r of (allRows || [])) {
    if (r === row) continue;
    const ot = (r.tgt || '').trim();
    if (!ot || !tgt) continue;
    if (ot === tgt) {
      warnings.push(t('msg.warnSameTarget', { tgt }));
      break;
    }
    if (ot.startsWith(tgt + '/') || tgt.startsWith(ot + '/')) {
      warnings.push(t('msg.warnNestedTarget', { tgt }));
      break;
    }
  }

  if (AUTO_PARTS.includes(tgt)) {
    warnings.push(t('msg.warnAutoPartition', { tgt }));
  }
  if (row.srcExists === false) warnings.push(t('msg.warnSrcMissing'));
  if (row.targetExists === false) warnings.push(t('msg.warnTgtMissing'));
  if (row.srcCheckFailed) warnings.push(t('msg.warnSrcCheckFailed'));
  if (row.targetCheckFailed) warnings.push(t('msg.warnTgtCheckFailed'));

  return { errors, warnings, empty: false, half: false };
}

/* 引擎配置(engine.conf): key=value 一行制, 引擎与 WebUI 共用同一受管语法。
 * 按 shell 语义解析: 行内注释与引号被剥离; 同一键多次赋值时后者生效;
 * 布尔 1/true/yes/on(大小写不敏感)开启; max_group_copy_kb 仅纯数字, 非法行忽略 */
const ENGINE_KEYS = ['empty_file_whiteout', 'overlayfs_fallback', 'max_group_copy_kb'];
function parseEngineConf(text) {
  const out = { emptyFileWhiteout: false, overlayfsFallback: false, maxGroupCopyKb: null };
  for (const raw of String(text || '').split('\n')) {
    const line = raw.replace(/#.*$/, '').trim();
    const eq = line.indexOf('=');
    if (eq <= 0) continue;
    const key = line.slice(0, eq).trim();
    const v = line.slice(eq + 1).trim().replace(/^["']|["']$/g, '').toLowerCase();
    if (key === 'empty_file_whiteout') out.emptyFileWhiteout = ['1', 'true', 'yes', 'on'].includes(v);
    else if (key === 'overlayfs_fallback') out.overlayfsFallback = ['1', 'true', 'yes', 'on'].includes(v);
    else if (key === 'max_group_copy_kb' && /^\d+$/.test(v)) out.maxGroupCopyKb = v;
  }
  return out;
}
/* 序列化: 保留其他键与注释, 只更新受管键(重复键行收敛为一行) */
function serializeEngineConf(values, rawText) {
  const managed = {
    empty_file_whiteout: values.emptyFileWhiteout ? 1 : 0,
    overlayfs_fallback: values.overlayfsFallback ? 1 : 0,
  };
  if (values.maxGroupCopyKb != null && values.maxGroupCopyKb !== '') managed.max_group_copy_kb = values.maxGroupCopyKb;
  const lines = [];
  const replaced = new Set();
  for (const raw of String(rawText || '').split('\n')) {
    const line = raw.replace(/#.*$/, '').trim();
    const key = ENGINE_KEYS.find(k => new RegExp('^' + k + '\\s*=').test(line));
    if (key) {
      if (!replaced.has(key)) {
        // 首个出现的位置以更新后的值回写, 其余重复行收敛丢弃
        if (managed[key] !== undefined) lines.push(`${key}=${managed[key]}`);
        replaced.add(key);
      }
      continue;
    }
    if (raw.trim()) lines.push(raw);
  }
  for (const k of ENGINE_KEYS) {
    if (!replaced.has(k) && managed[k] !== undefined) lines.push(`${k}=${managed[k]}`);
  }
  return lines.join('\n') + '\n';
}

/* WebUI 以 MB 展示/输入, engine.conf 仍以 KB 存储。保留小数 MB 以兼容已有任意 KB 值。 */
function maxCopyKbToMb(kb) {
  if (kb == null || kb === '') return '';
  const n = Number(kb);
  return Number.isFinite(n) && n >= 0 ? String(n / 1024) : '';
}
function maxCopyMbToKb(value) {
  const raw = String(value == null ? '' : value).trim();
  if (raw === '') return null;
  if (!/^(?:\d+(?:\.\d*)?|\.\d+)$/.test(raw)) throw new Error(t('msg.errLimitNotNumber'));
  const mb = Number(raw);
  const kb = Math.round(mb * 1024);
  if (!Number.isFinite(mb) || mb <= 0 || kb < 1) throw new Error(t('msg.errLimitRange'));
  return String(kb);
}

/* ============ 环境层 ============ */

let cbCounter = 0;
function sh(cmd, timeoutMs) {
  const limit = timeoutMs || 20000;
  return new Promise((resolve, reject) => {
    const cb = `__mm_cb_${Date.now()}_${++cbCounter}`;
    let timer = null;
    const done = (fn, arg) => {
      if (timer) clearTimeout(timer);
      delete window[cb];
      fn(arg);
    };
    window[cb] = (errno, stdout, stderr) =>
      done(resolve, { errno, stdout: stdout || '', stderr: stderr || '' });
    timer = setTimeout(() => done(reject, new Error(t('msg.errTimeout'))), limit);
    try {
      ksu.exec(cmd, '{}', cb);
    } catch (e) {
      done(reject, e);
    }
  });
}

function toast(msg) {
  if (HAS_KSU) { try { ksu.toast(msg); return; } catch (e) { /* fallthrough */ } }
  console.log('[toast]', msg);
}

/* 读取文本文件: 先判定文件是否存在, 缺失与读取失败必须可区分
 * (把 errno=1 一律当"文件缺失"会把权限/IO 失败伪装成空配置) */
async function readTextFile(path, label) {
  if (!HAS_KSU) return null;
  const { errno, stdout, stderr } = await sh(`if [ -f ${path} ]; then base64 ${path}; else echo __MM_MISSING__; fi`);
  if (errno !== 0) throw new Error(t('msg.errReadFailed', { label, detail: stderr || 'errno ' + errno }));
  if (String(stdout).includes('__MM_MISSING__')) return '';
  const b64 = String(stdout).replace(/[^A-Za-z0-9+/=]/g, '');
  try {
    return b64 ? b64ToUtf8(b64) : '';
  } catch (e) {
    throw new Error(t('msg.errDecodeFailed', { label }));
  }
}

/* 配置大小上限: 超过后拒绝写入, 避免超大配置撑爆 WebView 与 base64 通道 */
const MAX_CONF_BYTES = 256 * 1024;
function assertConfSize(text) {
  const size = new TextEncoder().encode(String(text || '')).length;
  if (size > MAX_CONF_BYTES) throw new Error(t('msg.errTooLarge', { size: (size / 1024).toFixed(1), max: MAX_CONF_BYTES / 1024 }));
}

/* 读配置: base64 传输规避转义; 输出清理非 base64 字符(base64 有 76 列换行) */
async function readConf() {
  if (!HAS_KSU) {
    const saved = localStorage.getItem('meta-bindmount-demo-conf');
    // 无保存内容时的演示占位注释按当前语言生成; 标记供切语言时重建(注释是数据,
    // 语言切换只重译界面, 不会自动重读配置)
    state.demoConf = saved === null;
    return saved !== null ? saved : t('msg.demoConfig');
  }
  const text = await readTextFile(CONF_PATH, t('pair.confLabel'));
  return text === null ? '' : text;
}

/* 原子写入: 写同目录唯一临时文件再 mv 替换(断电/中断不留半损坏文件);
 * Base64 分块传输: 单条 shell 命令不能越过 Linux 单参数约 128KiB 上限;
 * 块长必须是 4 的倍数, 使每次 base64 -d 都能独立解码后追加 */
const EXEC_B64_CHUNK = 48 * 1024;
async function writeFileAtomic(path, text) {
  assertConfSize(text);
  const b64 = utf8ToB64(text);
  const tmp = `${path}.tmp.${Date.now()}.${Math.random().toString(36).slice(2, 8)}`;
  const chunks = b64.match(/.{1,49152}/g) || [''];
  try {
    for (let i = 0; i < chunks.length; i++) {
      const op = i === 0 ? '>' : '>>';
      const cmd = `printf '%s' '${chunks[i]}' | base64 -d ${op} '${tmp}' || { rm -f '${tmp}'; exit 1; }`;
      const { errno, stderr } = await sh(cmd);
      if (errno !== 0) throw new Error(t('msg.errWriteFailed', { detail: stderr || 'errno ' + errno }));
    }
    const { errno, stderr } = await sh(`mv -f '${tmp}' '${path}' || { rm -f '${tmp}'; exit 1; }`);
    if (errno !== 0) throw new Error(t('msg.errWriteFailed', { detail: stderr || 'errno ' + errno }));
  } catch (e) {
    // 桥接超时/异常时没有 shell 清理分支, 尽力清理唯一临时文件后再抛出
    try { await sh(`rm -f '${tmp}'`); } catch (_) { /* 保留原错误 */ }
    throw e;
  }
}

/* 写配置: 内容 UTF-8 → base64 后经管道落盘, base64 字符集对 shell 绝对安全 */
async function writeConf(text) {
  if (!HAS_KSU) {
    localStorage.setItem('meta-bindmount-demo-conf', text);
    return;
  }
  await writeFileAtomic(CONF_PATH, text);
}

/* 引擎配置读写: 与 mount_pairs.conf 同款 base64 通道; 文件缺失视为全部默认值 */
async function readEngineConf() {
  if (!HAS_KSU) {
    const raw = localStorage.getItem('meta-bindmount-demo-engine-conf') || '';
    return { value: parseEngineConf(raw), raw };
  }
  const raw = await readTextFile(ENGINE_CONF_PATH, t('engine.confLabel'));
  const text = raw === null ? '' : raw;
  return { value: parseEngineConf(text), raw: text };
}

async function writeEngineConf(values, rawText) {
  if (!HAS_KSU) {
    localStorage.setItem('meta-bindmount-demo-engine-conf', serializeEngineConf(values, rawText));
    return;
  }
  await writeFileAtomic(ENGINE_CONF_PATH, serializeEngineConf(values, rawText));
}

/* 模块级挂载开关直接映射 KernelSU 标准 skip_mount 标记, 重启后由引擎读取。
 * 模块 id 来自状态文件, 进入 shell 前同时做字符白名单与单引号转义。 */
const MODULES_ROOT = '/data/adb/modules';
const AUTO_CONFLICT_PATH = '/data/adb/modules/meta-bindmount/conflict_modules.list';
function isValidModuleId(id) {
  return typeof id === 'string' && /^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(id) && id !== '.' && id !== '..';
}
function shellQuote(value) {
  return "'" + String(value).replace(/'/g, "'\\''") + "'";
}
function moduleSkipMountPath(id) {
  if (!isValidModuleId(id)) throw new Error(t('msg.errBadModuleId'));
  return `${MODULES_ROOT}/${id}/skip_mount`;
}
async function listInstalledModules() {
  if (!HAS_KSU) return [];
  const root = shellQuote(MODULES_ROOT);
  // 只扫模块一级目录, 与引擎六分区收集条件一致; skip_mount 仍列出以便重开
  const cmd = `for module in ${root}/*; do [ -d "$module" ] || continue; [ -f "$module/module.prop" ] || continue; [ -f "$module/disable" ] && continue; [ -f "$module/remove" ] && continue; has_mount=0; for part in system vendor product system_ext odm oem; do if [ -d "$module/$part" ] && [ ! -L "$module/$part" ]; then has_mount=1; break; fi; done; printf '%s|%s\\n' "\${module##*/}" "$has_mount"; done`;
  const { errno, stdout, stderr } = await sh(cmd);
  if (errno !== 0) throw new Error(stderr || t('msg.errModuleListFailed', { errno }));
  return String(stdout).split('\n').map(line => {
    const i = line.lastIndexOf('|');
    return { id: line.slice(0, i).trim(), hasMountContent: line.slice(i + 1).trim() === '1' };
  }).filter(m => isValidModuleId(m.id));
}
async function readModuleMountState(id) {
  if (!HAS_KSU) {
    const autoConflict = localStorage.getItem(`meta-bindmount-demo-auto-${id}`) === '1';
    const manualOff = localStorage.getItem(`meta-bindmount-demo-module-${id}`) === '0';
    return { enabled: !autoConflict && !manualOff, autoConflict };
  }
  const skip = shellQuote(moduleSkipMountPath(id));
  const auto = shellQuote(AUTO_CONFLICT_PATH);
  const quotedId = shellQuote(id);
  const cmd = `enabled=1; auto_conflict=0; if [ -f ${skip} ]; then enabled=0; fi; if [ -f ${auto} ] && grep -qxF ${quotedId} ${auto}; then auto_conflict=1; enabled=0; fi; printf '%s %s\\n' "$enabled" "$auto_conflict"`;
  const { errno, stdout, stderr } = await sh(cmd);
  if (errno !== 0) throw new Error(stderr || t('msg.errModuleSwitchReadFailed', { errno }));
  const parts = String(stdout).trim().split(/\s+/);
  return { enabled: parts[0] === '1', autoConflict: parts[1] === '1' };
}
/* conflict_modules.list 的读改写必须互斥: 并发开关会各自读旧名单再回写,
 * 后写者覆盖前者的更新。所有写操作经单一 promise 链串行执行;
 * 单次失败不中断后续任务(错误回传各自调用方)。 */
let moduleWriteChain = Promise.resolve();
function setModuleMountEnabled(id, enabled) {
  let stepResolve, stepReject;
  const step = new Promise((res, rej) => { stepResolve = res; stepReject = rej; });
  moduleWriteChain = moduleWriteChain.then(async () => {
    try {
      await applyModuleMountEnabled(id, enabled);
      stepResolve();
    } catch (e) {
      stepReject(e);
    }
  });
  return step;
}
async function applyModuleMountEnabled(id, enabled) {
  if (!HAS_KSU) {
    localStorage.setItem(`meta-bindmount-demo-module-${id}`, enabled ? '1' : '0');
    localStorage.setItem(`meta-bindmount-demo-auto-${id}`, '0');
    return;
  }
  const skip = moduleSkipMountPath(id);
  const auto = shellQuote(AUTO_CONFLICT_PATH);
  const tmp = `${AUTO_CONFLICT_PATH}.tmp.${Date.now()}.${Math.random().toString(36).slice(2, 8)}`;
  const manual = enabled
    ? `rm -f ${shellQuote(skip)}`
    : `if [ -d ${shellQuote(`${MODULES_ROOT}/${id}`)} ]; then : > ${shellQuote(skip)}; else printf '%s' ${shellQuote(t('msg.errModuleDirMissing'))} >&2; exit 1; fi`;
  // 手动操作总是清除自动关闭标记; 手动 skip_mount 则独立保留, 不会被下轮自动开启
  const cmd = `if [ -f ${auto} ]; then awk -v id=${shellQuote(id)} '$0 != id' ${auto} > ${shellQuote(tmp)} || { rm -f ${shellQuote(tmp)}; exit 1; }; else : > ${shellQuote(tmp)}; fi; ${manual} || { rm -f ${shellQuote(tmp)}; exit 1; }; mv -f ${shellQuote(tmp)} ${auto} || { rm -f ${shellQuote(tmp)}; exit 1; }`;
  const { errno, stderr } = await sh(cmd);
  if (errno !== 0) throw new Error(stderr || t('msg.errModuleSwitchWriteFailed', { errno }));
}

/* 目录存在性: 0=存在 1=不存在 其他=检查失败(不谎报"不存在") */
async function checkDir(path) {
  if (!HAS_KSU) return null;
  try {
    const { errno } = await sh(`test -d '${path}'`);
    if (errno === 0) return true;
    if (errno === 1) return false;
    return null;
  } catch (e) {
    return null;
  }
}

/* /proc/mounts 的路径字段含八进制转义(\040 空格 \011 制表 \134 反斜杠) */
function decodeMountPath(p) {
  return String(p || '').replace(/\\(\d{3})/g, (_, o) => String.fromCharCode(parseInt(o, 8)));
}

/* 本次开机由本元模块产生的挂载(KernelSU 为 KSU, APatch 为 APatch) */
async function getKsuMounts() {
  if (!HAS_KSU) return null;
  const { errno, stdout, stderr } = await sh(`awk '$1=="KSU" || $1=="APatch"' /proc/mounts`);
  if (errno !== 0) throw new Error(stderr || t('msg.errMountsReadFailed'));
  return stdout.split('\n').map(l => l.trim()).filter(Boolean).map(l => {
    const cols = l.split(/\s+/);
    return { dev: cols[0], point: decodeMountPath(cols[1]), type: cols[2] || '?' };
  });
}

/* ============ UI 层 ============ */

const state = {
  comments: [],   // 配置文件中的注释行, 保存时原样写回
  rows: [],       // { src, tgt, srcExists, targetExists }
  readError: false, // 配置读取失败时禁止保存, 防止空白状态覆盖原配置
  loading: true,    // 初始读取未完成: 禁止添加/保存, 避免读取结果覆盖用户输入
  dirty: false,     // 相对上次保存是否有未保存改动
  editVersion: 0,   // 编辑版本号: 读取返回时用于判断用户是否已改动
  pendingSave: null,// 保存对话框的不可变快照 { text, count }
  writing: false,   // 写入进行中: 禁止关闭对话框造成状态错乱
  saveSeq: 0,       // 保存操作序号: 过期回调不提交 UI
  statusSeq: 0,     // 状态刷新序号: 只渲染最后一次请求
  mountsSeq: 0,     // 挂载刷新序号: 只渲染最后一次请求
  demoConf: false,  // 演示模式且无本地保存: 配置内容为按语言生成的占位注释, 切语言时需重建
};

const $ = id => document.getElementById(id);

function preferredScrollBehavior() {
  return typeof window !== 'undefined' && window.matchMedia &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth';
}

function bindCollapsible(buttonId, bodyId) {
  const button = $(buttonId);
  const body = $(bodyId);
  if (!button || !body) return;
  button.addEventListener('click', () => {
    const collapsed = body.classList.toggle('hidden');
    const card = button.closest('.collapsible-card');
    if (card) card.classList.toggle('collapsed', collapsed);
    button.setAttribute('aria-expanded', String(!collapsed));
  });
}

function newRow(src, tgt) {
  return { src: src || '', tgt: tgt || '', srcExists: null, targetExists: null,
    srcCheckFailed: false, targetCheckFailed: false, expanded: false };
}

/* ---------- 渲染 ---------- */

function statusIcon(cls) {
  const icons = { error: '✕', warn: '⚠', ok: '✓', info: 'ℹ' };
  const s = document.createElement('span');
  s.className = 'si';
  s.textContent = icons[cls] || '·';
  return s;
}

function statusItem(cls, text) {
  const div = document.createElement('div');
  div.className = `status-item ${cls}`;
  div.appendChild(statusIcon(cls));
  div.appendChild(document.createTextNode(text));
  return div;
}

function updateRowStatus(row) {
  const box = row._els.status;
  box.textContent = '';
  const v = validateRow(row, state.rows);

  row._els.card.classList.toggle('has-error', v.errors.length > 0);
  row._els.src.classList.toggle('invalid', !!row.src.trim() && !isPathInputValid(row.src.trim()));
  row._els.tgt.classList.toggle('invalid', !!row.tgt.trim() && !isPathInputValid(row.tgt.trim()));
  row._els.src.setAttribute('aria-invalid', String(v.errors.length > 0));
  row._els.tgt.setAttribute('aria-invalid', String(v.errors.length > 0));

  if (v.empty) {
    box.appendChild(statusItem('info', t('pair.emptyHint')));
  } else {
    for (const e of v.errors) box.appendChild(statusItem('error', e));
    for (const w of v.warnings) box.appendChild(statusItem('warn', w));
    if (row.srcExists === true) box.appendChild(statusItem('ok', t('pair.srcExists')));
    if (row.targetExists === true) box.appendChild(statusItem('ok', t('pair.tgtExists')));
    if (!v.errors.length && !v.warnings.length && row.srcExists !== false && row.targetExists !== false)
      box.appendChild(statusItem('ok', t('pair.formatOk')));
  }
}

/* 全量重建列表: 仅在加载/增删行时调用; 输入时只做就地更新, 避免丢失焦点 */
function renderRows() {
  const wrap = $('rows');
  wrap.textContent = '';

  state.rows.forEach((row, idx) => {
    const card = document.createElement('div');
    card.className = 'pair-card' + (row.expanded ? '' : ' collapsed');

    const head = document.createElement('div');
    head.className = 'pair-head';
    const toggle = document.createElement('button');
    toggle.className = 'pair-toggle';
    toggle.type = 'button';
    toggle.setAttribute('aria-expanded', String(!!row.expanded));
    toggle.setAttribute('aria-controls', `pair-body-${idx}`);
    const index = document.createElement('span');
    index.className = 'pair-index';
    index.textContent = `#${idx + 1}`;
    const summary = document.createElement('span');
    summary.className = 'pair-summary';
    const summaryText = () => (row.src.trim() || row.tgt.trim())
      ? `${row.src.trim() || t('pair.unsetSrc')} → ${row.tgt.trim() || t('pair.unsetTgt')}`
      : t('pair.notConfigured');
    summary.textContent = summaryText();
    const caret = document.createElement('span');
    caret.className = 'pair-caret';
    caret.setAttribute('aria-hidden', 'true');
    caret.textContent = '▾';
    toggle.append(index, summary, caret);
    const del = document.createElement('button');
    del.className = 'pair-delete';
    del.type = 'button';
    del.title = t('pair.deleteTitle');
    del.setAttribute('aria-label', t('pair.deleteAria', { n: idx + 1 }));
    del.textContent = '🗑';
    del.addEventListener('click', () => {
      state.rows.splice(state.rows.indexOf(row), 1);
      state.dirty = true;
      state.editVersion++;
      $('saved-banner').classList.add('hidden');
      const next = state.rows[Math.min(idx, state.rows.length - 1)];
      if (next) next.expanded = true;
      renderRows();
      state.rows.forEach(r => { if (r._els) updateRowStatus(r); });
      updateChip();
      if (next) next._els.src.focus();
      else $('add-row').focus();
    });
    head.append(toggle, del);

    const fieldSrc = document.createElement('div');
    fieldSrc.className = 'field';
    const inputId = `pair-src-${idx}`;
    const tgtId = `pair-tgt-${idx}`;
    const labelSrc = document.createElement('label');
    labelSrc.htmlFor = inputId;
    labelSrc.textContent = t('pair.srcLabel');
    const rowSrc = document.createElement('div');
    rowSrc.className = 'field-row';
    const wrapSrc = document.createElement('div');
    wrapSrc.className = 'input-wrap';
    const inputSrc = document.createElement('input');
    inputSrc.type = 'text';
    inputSrc.id = inputId;
    inputSrc.setAttribute('aria-label', t('pair.srcAria', { n: idx + 1 }));
    inputSrc.setAttribute('aria-describedby', `pair-status-${idx}`);
    inputSrc.placeholder = '/data/adb/modules/meta-bindmount/apex';
    inputSrc.autocapitalize = 'off';
    inputSrc.autocomplete = 'off';
    inputSrc.spellcheck = false;
    inputSrc.value = row.src;
    wrapSrc.appendChild(inputSrc);
    const checkBtn = document.createElement('button');
    checkBtn.className = 'check-btn';
    checkBtn.type = 'button';
    checkBtn.textContent = t('pair.check');
    rowSrc.append(wrapSrc, checkBtn);
    fieldSrc.append(labelSrc, rowSrc);

    const fieldTgt = document.createElement('div');
    fieldTgt.className = 'field';
    const labelTgt = document.createElement('label');
    labelTgt.htmlFor = tgtId;
    labelTgt.textContent = t('pair.tgtLabel');
    const rowTgt = document.createElement('div');
    rowTgt.className = 'field-row';
    const prefix = document.createElement('span');
    prefix.className = 'tgt-prefix';
    prefix.textContent = '→';
    const wrapTgt = document.createElement('div');
    wrapTgt.className = 'input-wrap';
    const inputTgt = document.createElement('input');
    inputTgt.type = 'text';
    inputTgt.id = tgtId;
    inputTgt.setAttribute('aria-label', t('pair.tgtAria', { n: idx + 1 }));
    inputTgt.setAttribute('aria-describedby', `pair-status-${idx}`);
    inputTgt.placeholder = '/apex';
    inputTgt.autocapitalize = 'off';
    inputTgt.autocomplete = 'off';
    inputTgt.spellcheck = false;
    inputTgt.value = row.tgt;
    wrapTgt.appendChild(inputTgt);
    rowTgt.append(prefix, wrapTgt);
    fieldTgt.append(labelTgt, rowTgt);

    const status = document.createElement('div');
    status.className = 'pair-status';
    status.id = `pair-status-${idx}`;
    status.setAttribute('aria-live', 'polite');

    const body = document.createElement('div');
    body.className = 'pair-body' + (row.expanded ? '' : ' hidden');
    body.id = `pair-body-${idx}`;
    body.append(fieldSrc, fieldTgt, status);
    card.append(head, body);
    row._els = { card, src: inputSrc, tgt: inputTgt, status, checkBtn, toggle, body, summary };
    toggle.addEventListener('click', () => {
      row.expanded = !row.expanded;
      body.classList.toggle('hidden', !row.expanded);
      card.classList.toggle('collapsed', !row.expanded);
      toggle.setAttribute('aria-expanded', String(row.expanded));
    });

    const onEdit = () => {
      row.src = inputSrc.value;
      row.tgt = inputTgt.value;
      summary.textContent = summaryText();
      row.srcExists = null;
      row.targetExists = null;
      row.srcCheckFailed = false;
      row.targetCheckFailed = false;
      state.editVersion++;
      state.dirty = true;
      $('saved-banner').classList.add('hidden');
      // 相互依赖的行状态(重复对/同源/目标冲突)需整体刷新
      state.rows.forEach(r => { if (r._els) updateRowStatus(r); });
      updateChip();
      scheduleRemoteCheck(row);
    };
    inputSrc.addEventListener('input', onEdit);
    inputTgt.addEventListener('input', onEdit);
    checkBtn.addEventListener('click', () => remoteCheck(row, true));

    wrap.appendChild(card);
    updateRowStatus(row);
  });
}

function updateChip() {
  const chip = $('pair-count');
  const filled = state.rows.filter(r => r.src.trim() || r.tgt.trim());
  const errCount = filled.filter(r => validateRow(r, state.rows).errors.length).length;
  const pairCount = validPairs().length;
  chip.textContent = errCount ? t('pair.countChipErr', { n: pairCount, e: errCount }) : t('pair.countChip', { n: pairCount });
  chip.classList.toggle('err', errCount > 0);

  const hint = $('save-hint');
  hint.textContent = '';
  if (errCount) {
    const s = document.createElement('span');
    s.className = 'err';
    s.textContent = t('pair.errSummary', { n: errCount });
    hint.appendChild(s);
  } else if (state.dirty) {
    const s = document.createElement('span');
    s.className = 'warn';
    s.textContent = t('pair.unsavedHint', { n: pairCount });
    hint.appendChild(s);
  } else {
    hint.textContent = t('pair.totalHint', { n: pairCount });
  }
}

/* ---------- 存在性检查 ---------- */

const checkTimers = new Map();
const checkSeq = new Map();

function scheduleRemoteCheck(row) {
  // 编辑发生时立即作废旧请求, 不能等 700ms 防抖结束后再作废(A→B→A 也会命中旧结果)
  checkSeq.set(row, (checkSeq.get(row) || 0) + 1);
  if (checkTimers.has(row)) clearTimeout(checkTimers.get(row));
  checkTimers.set(row, setTimeout(() => remoteCheck(row, false), 700));
}

/* 只在本地格式校验通过后发起远端检查; 立即模式用于"检查"按钮 */
async function remoteCheck(row, immediate) {
  if (checkTimers.has(row)) { clearTimeout(checkTimers.get(row)); checkTimers.delete(row); }
  const src = row.src.trim();
  const tgt = row.tgt.trim();
  if (!src || !tgt) return;
  // 校验未通过时不发远端检查(根路径/尾斜杠/点路径段等虽过字符白名单也不可执行)
  if (validateRow(row, state.rows).errors.length) return;

  const seq = (checkSeq.get(row) || 0) + 1;
  checkSeq.set(row, seq);
  row._els.checkBtn.disabled = true;
  row._els.checkBtn.textContent = '…';
  try {
    const [srcExists, targetExists] = await Promise.all([
      checkDir(src),
      // 引擎等待的是目标路径本身(挂载文件在其下), 不是目标的上级
      checkDir(tgt),
    ]);
    // 路径快照防一般编辑, 请求序号防同路径 A→B→A 与手动/自动请求交错
    if (checkSeq.get(row) !== seq) return;
    if (row.src.trim() !== src || row.tgt.trim() !== tgt) return;
    row.srcExists = srcExists;
    row.targetExists = targetExists;
    row.srcCheckFailed = HAS_KSU && srcExists === null;
    row.targetCheckFailed = HAS_KSU && targetExists === null;
  } finally {
    if (checkSeq.get(row) === seq) {
      row._els.checkBtn.disabled = false;
      row._els.checkBtn.textContent = immediate ? t('pair.recheck') : t('pair.check');
      updateRowStatus(row);
    }
  }
}

/* ---------- 保存流程 ---------- */

function validPairs() {
  return state.rows
    .filter(r => r.src.trim() && r.tgt.trim())
    .map(r => ({ src: r.src.trim(), tgt: r.tgt.trim() }));
}

let modalReturnFocus = null;

function setModalBackgroundInert(value) {
  // 模态框位于 #app 内, 只能分别隔离背景区域, 不能把共同祖先设为 inert
  for (const el of document.querySelectorAll('.topbar, main, .savebar')) el.inert = value;
}

function closeSaveModal(force) {
  if (state.writing && !force) return;
  $('modal-backdrop').classList.add('hidden');
  setModalBackgroundInert(false);
  state.pendingSave = null;
  if (modalReturnFocus && modalReturnFocus.isConnected) modalReturnFocus.focus();
  modalReturnFocus = null;
}

function openSaveModal() {
  if (state.loading) {
    toast(t('msg.loading'));
    return;
  }
  if (state.readError) {
    toast(t('msg.readFailedBlockSave'));
    return;
  }
  const pairs = validPairs();
  const bad = state.rows.find(r => (r.src.trim() ? 1 : 0) !== (r.tgt.trim() ? 1 : 0));
  if (bad) {
    toast(t('msg.incompleteRows'));
    bad._els.src.focus();
    bad._els.card.scrollIntoView({ behavior: preferredScrollBehavior(), block: 'center' });
    return;
  }
  const withErr = state.rows.find(r => validateRow(r, state.rows).errors.length && (r.src.trim() || r.tgt.trim()));
  if (withErr) {
    toast(t('msg.hasErrors'));
    withErr._els.src.focus();
    withErr._els.card.scrollIntoView({ behavior: preferredScrollBehavior(), block: 'center' });
    return;
  }

  const warnCount = pairs.filter(p => {
    const r = state.rows.find(x => x.src.trim() === p.src && x.tgt.trim() === p.tgt);
    return r && validateRow(r, state.rows).warnings.length;
  }).length;

  $('modal-summary').textContent =
    t('modal.summary', { n: pairs.length, note: warnCount ? t('modal.summaryNote', { n: warnCount }) : '' });
  // 快照绑定当前编辑版本; 预览后的改动会使本次提交失效, 不会写入旧内容
  const text = serializeConf(state.comments, pairs);
  state.pendingSave = { text, count: pairs.length, editVersion: state.editVersion };
  $('modal-preview').textContent = text || t('modal.previewEmpty');
  $('modal-error').classList.add('hidden');
  modalReturnFocus = document.activeElement;
  setModalBackgroundInert(true);
  $('modal-backdrop').classList.remove('hidden');
  $('modal-cancel').focus();
}

async function confirmSave() {
  const snap = state.pendingSave;
  if (!snap) return;
  if (state.loading || state.readError) {
    toast(state.readError ? t('msg.readFailedShort') : t('msg.loading'));
    return;
  }
  // 快照只允许在原编辑版本上提交; 否则会把预览后的新输入留在页面却写入旧配置
  if (state.editVersion !== snap.editVersion) {
    state.pendingSave = null;
    closeSaveModal();
    toast(t('msg.configChanged'));
    return;
  }
  // 写入前重新校验: 预览打开后若配置变为非法, 不得落盘
  const withErr = state.rows.find(r => validateRow(r, state.rows).errors.length && (r.src.trim() || r.tgt.trim()));
  if (withErr) {
    toast(t('msg.configChangedErrors'));
    closeSaveModal();
    withErr._els.src.focus();
    return;
  }
  const btn = $('modal-confirm');
  btn.disabled = true;
  btn.textContent = t('msg.writing');
  state.writing = true;
  $('modal-cancel').disabled = true;
  const opId = ++state.saveSeq;
  try {
    await writeConf(snap.text);
    if (opId !== state.saveSeq) return;   // 过期写入完成, 不提交 UI
    const changedDuringWrite = state.editVersion !== snap.editVersion;
    closeSaveModal(true);
    state.dirty = changedDuringWrite;
    updateChip();
    if (changedDuringWrite) {
      // 文件已是预览快照, 但页面上的后续输入仍未保存
      $('saved-banner').classList.add('hidden');
      toast(t('msg.previewSaved'));
    } else {
      $('saved-count').textContent = String(snap.count);
      $('saved-banner').classList.remove('hidden');
      toast(t('msg.saved'));
    }
  } catch (e) {
    if (opId !== state.saveSeq) return;
    const err = $('modal-error');
    err.textContent = `⚠ ${e && e.message ? e.message : t('msg.errWriteFailed', { detail: '' })}`;
    err.classList.remove('hidden');
  } finally {
    if (opId === state.saveSeq) {
      btn.disabled = false;
      btn.textContent = t('modal.confirm');
      state.writing = false;
      $('modal-cancel').disabled = false;
    }
  }
}

/* ---------- 当前生效挂载 ---------- */

async function loadMounts() {
  const body = $('mounts-body');
  const tip = $('mounts-tip');
  const seq = ++state.mountsSeq;

  let mounts;
  try {
    mounts = await getKsuMounts();
  } catch (e) {
    if (seq !== state.mountsSeq) return;
    body.textContent = '';
    tip.textContent = '';
    body.appendChild(statusItem('info', t('msg.errStatusReadFailed', { detail: e && e.message ? e.message : e })));
    return;
  }
  if (seq !== state.mountsSeq) return;   // 过期请求不渲染
  body.textContent = '';
  tip.textContent = '';
  tip.classList.remove('warn');
  if (mounts === null) {
    body.appendChild(statusItem('info', t('mounts.demoUnavailable')));
    return;
  }
  if (!mounts.length) {
    body.appendChild(statusItem('info', t('mounts.empty')));
    tip.classList.add('warn');
    tip.textContent = t('mounts.tip');
    return;
  }
  for (const m of mounts) {
    const item = document.createElement('div');
    item.className = 'mount-item';
    const point = document.createElement('span');
    point.className = 'mount-point';
    point.textContent = m.point;
    const type = document.createElement('span');
    type.className = 'mount-type';
    type.textContent = m.type;
    item.append(point, type);
    body.appendChild(item);
  }
  tip.textContent = t('mounts.total', { n: mounts.length });
}

/* ---------- 挂载状态(引擎开机写入 mount_status.txt) ---------- */

const STATUS_PATH = '/data/adb/modules/meta-bindmount/mount_status.txt';

/* 演示模式数据: 与引擎输出同格式, 供浏览器里查看渲染效果 */
const DEMO_STATUS_TEXT = [
  'm|demo-app|/data/adb/modules/demo-app/system/app/Demo/Demo.apk|/system/app/Demo/Demo.apk|ok|',
  'm|demo-app|/data/adb/modules/demo-app/system/app/Demo/libdemo.so|/system/app/Demo/libdemo.so|ok|',
  'm|demo-app|/data/adb/modules/demo-app/system/etc/demo.conf|/system/etc/demo.conf|ok|',
  'm|demo-fonts|/data/adb/modules/demo-fonts/system/fonts/Custom.ttf|/system/fonts/Custom.ttf|ok|',
  'm|demo-fonts|/data/adb/modules/demo-fonts/system/fonts/CustomBold.ttf|/system/fonts/CustomBold.ttf|ok|',
  'm|demo-fonts|/data/adb/modules/demo-fonts/system/fonts/CustomItalic.ttf|/system/fonts/CustomItalic.ttf|fail|parent dir timeout',
  'c|/data/adb/modules/meta-bindmount/webroot/fonts:/apex|/data/adb/modules/meta-bindmount/webroot/fonts/com.android.art/lib/libbinder.so|/apex/com.android.art/lib/libbinder.so|fail|file bind failed',
  'c|/data/adb/modules/meta-bindmount/webroot/fonts:/apex|/data/adb/modules/meta-bindmount/webroot/fonts/com.android.art/lib/libx.so|/apex/com.android.art/lib/libx.so|fail|parent dir timeout',
].join('\n');

/* 解析引擎状态行, 按 模块/挂载对 聚合:
 * group_type: m=模块 gid=模块id / c=自定义对 gid=源:目标
 * 组状态: 全部成功=ok / 部分成功=part / 全部失败=failed */
function parseMountStatus(text) {
  const groups = [];
  const byKey = new Map();
  const seen = new Map();
  const rows = [];
  for (const line of String(text || '').split('\n')) {
    const t = line.trim();
    if (!t || t.startsWith('#')) continue;
    const f = t.split('|');
    if (f.length < 6) continue;
    rows.push(f);
  }
  // 同一组内同一路径去重, 后行胜; 不同模块的相同目标路径必须保留,
  // 否则冲突记录会只剩最后一个模块, 无法显示全部涉事模块
  for (const f of rows) {
    seen.set(`${f[0]}|${f[1]}|${f[3]}`, f);
  }
  for (const f of seen.values()) {
    const [gtype, gid, srcFile, path, result, reason] = f;
    const key = gtype + '|' + gid;
    let g = byKey.get(key);
    if (!g) {
      g = { gtype, gid, entries: [], ok: 0, failed: 0, conflict: 0, mappings: [] };
      byKey.set(key, g);
      groups.push(g);
    }
    const ok = result === 'ok';
    const conflict = result === 'conflict';
    g.entries.push({ srcFile, path, result: conflict ? 'conflict' : (ok ? 'ok' : 'fail'), reason: reason || '' });
    // 自定义对: 组副标题显示用户自己配置的挂载对; 模块组名即模块名, 不再重复
    if (g.gtype === 'c' && !g.mappings.length) {
      const ci = gid.indexOf(':');
      if (ci > 0) g.mappings.push(`${gid.slice(0, ci)} → ${gid.slice(ci + 1)}`);
    }
    if (conflict) g.conflict++;
    else if (ok) g.ok++;
    else g.failed++;
  }
  for (const g of groups) {
    g.total = g.entries.length;
    g.state = g.conflict > 0 ? 'conflict' : (g.failed === 0 ? 'ok' : (g.ok > 0 ? 'part' : 'failed'));
  }
  return groups;
}

async function readMountStatus() {
  if (!HAS_KSU) return DEMO_STATUS_TEXT;
  // 与配置读取同样区分缺失和失败: 权限/IO 错误不能显示成"本次无挂载条目"
  const text = await readTextFile(STATUS_PATH, t('status.cardTitle'));
  return text === null ? '' : text;
}

/* labelKey 存词典键而非求值文本: 常量在脚本加载时初始化, 若在此处 t() 会固化加载时语言,
 * 切换语言后徽章仍显示旧文案; 渲染时以 t(st.labelKey) 按当前语言取值 */
const STATUS_STATE = {
  ok: { icon: '✓', labelKey: 'status.stateOk', cls: 'ok' },
  part: { icon: '⚠', labelKey: 'status.statePart', cls: 'warn' },
  failed: { icon: '✕', labelKey: 'status.stateFailed', cls: 'error' },
  conflict: { icon: '⛔', labelKey: 'status.stateConflict', cls: 'conflict' },
  empty: { icon: '○', labelKey: 'status.stateEmpty', cls: 'empty' },
};

function createModuleMountControl(moduleId, statusSeq, hasConflict) {
  const wrap = document.createElement('div');
  wrap.className = 'module-mount-control';
  const text = document.createElement('span');
  text.className = 'module-mount-text';
  text.textContent = t('status.reading');
  const switchBox = document.createElement('span');
  switchBox.className = 'engine-switch module-switch';
  const input = document.createElement('input');
  input.type = 'checkbox';
  input.disabled = true;
  input.setAttribute('aria-label', t('status.switchAria', { id: moduleId }));
  const slider = document.createElement('span');
  slider.className = 'engine-toggle';
  slider.setAttribute('aria-hidden', 'true');
  switchBox.append(input, slider);
  wrap.append(text, switchBox);

  const showState = (enabled, autoConflict) => {
    input.checked = enabled;
    if (autoConflict) text.textContent = t('status.switchConflictAuto');
    else if (enabled && hasConflict) text.textContent = t('status.switchConflictPending');
    else text.textContent = enabled ? t('status.switchOn') : t('status.switchOff');
  };
  readModuleMountState(moduleId).then(result => {
    if (statusSeq !== state.statusSeq) return;
    showState(result.enabled, result.autoConflict);
    input.disabled = false;
  }).catch(e => {
    if (statusSeq !== state.statusSeq) return;
    text.textContent = t('status.switchReadFailed');
    toast(`${moduleId}: ${e && e.message ? e.message : e}`);
  });

  input.addEventListener('change', async () => {
    const enabled = input.checked;
    input.disabled = true;
    try {
      await setModuleMountEnabled(moduleId, enabled);
      if (statusSeq !== state.statusSeq) return;
      showState(enabled, false);
      toast(enabled ? t('msg.switchEnabled', { id: moduleId }) : t('msg.switchDisabled', { id: moduleId }));
    } catch (e) {
      if (statusSeq !== state.statusSeq) return;
      input.checked = !enabled;
      text.textContent = t('msg.switchSetFailed');
      toast(`${moduleId}: ${e && e.message ? e.message : e}`);
    } finally {
      if (statusSeq === state.statusSeq) input.disabled = false;
    }
  });
  return wrap;
}

async function loadStatus() {
  const body = $('status-groups');
  const summary = $('status-summary');
  const seq = ++state.statusSeq;

  let text;
  try {
    text = await readMountStatus();
  } catch (e) {
    if (seq !== state.statusSeq) return;
    body.textContent = '';
    summary.textContent = '';
    summary.appendChild(statusItem('info', t('msg.errStatusReadFailed', { detail: e && e.message ? e.message : e })));
    return;
  }
  if (seq !== state.statusSeq) return;   // 过期请求不渲染
  body.textContent = '';
  summary.textContent = '';
  const groups = parseMountStatus(text);
  // 合并已安装模块, 确保手动关闭后没有状态条目的模块仍可重新开启;
  // 按一级目录是否有六分区挂载内容分流: 无挂载需求的进二级折叠卡, 不与常规模块混排
  let moduleListWarning = '';
  const noMountModules = [];
  try {
    const installed = await listInstalledModules();
    if (seq !== state.statusSeq) return;
    // 扫描成功时, 已禁用/已卸载(扫描排除)的模块整组不显示, 即使本次开机的状态文件里有其条目——
    // 它们下次开机不会被挂载, 开关与结果都会误导; 扫描失败时无法区分, 保留全部并提示
    if (HAS_KSU) {
      const installedIds = new Set(installed.map(m => m.id));
      for (let i = groups.length - 1; i >= 0; i--) {
        if (groups[i].gtype === 'm' && !installedIds.has(groups[i].gid)) groups.splice(i, 1);
      }
    }
    const present = new Set(groups.filter(g => g.gtype === 'm').map(g => g.gid));
    for (const m of installed) {
      if (present.has(m.id)) continue;
      groups.push({ gtype: 'm', gid: m.id, source: '', target: '', entries: [],
        ok: 0, failed: 0, conflict: 0, total: 0, mappings: [], state: 'empty' });
      if (!m.hasMountContent) noMountModules.push(m.id);
    }
    // 状态文件里有记录但一级目录已无分区内容的模块(如卸载后残留), 也归入无挂载需求
    for (const g of groups) {
      if (g.gtype !== 'm' || noMountModules.includes(g.gid)) continue;
      const found = installed.find(m => m.id === g.gid);
      if (found && !found.hasMountContent) noMountModules.push(g.gid);
    }
  } catch (e) {
    moduleListWarning = e && e.message ? e.message : String(e);
  }
  if (seq !== state.statusSeq) return;
  if (moduleListWarning) summary.appendChild(statusItem('warn', t('msg.errModuleListWarning', { detail: moduleListWarning })));
  if (!groups.length) {
    summary.appendChild(statusItem('info', t('status.summaryEmpty')));
    return;
  }
  const mainGroups = groups.filter(g => !noMountModules.includes(g.gid));
  const idleGroups = groups.filter(g => noMountModules.includes(g.gid));

  const nMod = mainGroups.filter(g => g.gtype === 'm').length;
  const nCustom = mainGroups.filter(g => g.gtype === 'c').length;
  const nOk = mainGroups.filter(g => g.state === 'ok').length;
  const nPart = mainGroups.filter(g => g.state === 'part').length;
  const nFail = mainGroups.filter(g => g.state === 'failed').length;
  const nEmpty = mainGroups.filter(g => g.state === 'empty').length;
  const conflictModules = mainGroups.filter(g => g.gtype === 'm' && g.conflict > 0).map(g => g.gid);
  if (conflictModules.length) {
    summary.appendChild(statusItem('error', t('status.summaryConflict', { list: conflictModules.join('、') })));
  }

  const chips = document.createElement('div');
  chips.className = 'status-chips';
  const chip = (text2, cls) => {
    const s = document.createElement('span');
    s.className = 'status-chip' + (cls ? ' ' + cls : '');
    s.textContent = text2;
    chips.appendChild(s);
  };
  chip(t('status.chipModules', { n: nMod }), '');
  chip(t('status.chipCustom', { n: nCustom }), '');
  if (nOk) chip(t('status.chipOk', { icon: STATUS_STATE.ok.icon, n: nOk }), 'ok');
  if (nPart) chip(t('status.chipPart', { icon: STATUS_STATE.part.icon, n: nPart }), 'warn');
  if (nFail) chip(t('status.chipFail', { icon: STATUS_STATE.failed.icon, n: nFail }), 'error');
  if (nEmpty) chip(t('status.chipEmpty', { n: nEmpty }), '');
  if (conflictModules.length) chip(t('status.chipConflict', { icon: STATUS_STATE.conflict.icon, n: conflictModules.length }), 'warn');
  summary.appendChild(chips);

  for (const g of mainGroups) {
    renderModuleGroup(g, body, seq);
  }

  // 无六分区挂载需求的模块: 独立二级折叠卡, 默认隐藏, 不与常规模块混排
  if (idleGroups.length) {
    const idleCard = document.createElement('div');
    idleCard.className = 'idle-modules collapsed';
    const idleToggle = document.createElement('button');
    idleToggle.type = 'button';
    idleToggle.className = 'idle-modules-toggle';
    idleToggle.setAttribute('aria-expanded', 'false');
    idleToggle.setAttribute('aria-controls', 'idle-modules-body');
    const idleTitle = document.createElement('span');
    idleTitle.className = 'idle-title';
    idleTitle.textContent = t('status.idleTitle', { n: idleGroups.length });
    const idleSub = document.createElement('span');
    idleSub.className = 'idle-sub';
    idleSub.textContent = t('status.idleSub');
    const idleCaret = document.createElement('span');
    idleCaret.className = 'card-caret';
    idleCaret.setAttribute('aria-hidden', 'true');
    idleCaret.textContent = '▾';
    idleToggle.append(idleTitle, idleSub, idleCaret);
    const idleBody = document.createElement('div');
    idleBody.className = 'idle-modules-body hidden';
    idleBody.id = 'idle-modules-body';
    idleToggle.addEventListener('click', () => {
      const collapsed = idleBody.classList.toggle('hidden');
      idleCard.classList.toggle('collapsed', collapsed);
      idleToggle.setAttribute('aria-expanded', String(!collapsed));
    });
    idleCard.append(idleToggle, idleBody);
    body.appendChild(idleCard);
    for (const g of idleGroups) {
      renderModuleGroup(g, idleBody, seq);
    }
  }
}

/* 单个模块/自定义对组渲染: 行 + 挂载开关 + 可展开明细 */
function renderModuleGroup(g, container, seq) {
    const st = STATUS_STATE[g.state];
    const row = document.createElement('button');
    row.type = 'button';
    row.className = 'status-group';
    row.classList.add(st.cls);

    const icon = document.createElement('span');
    icon.className = 'sg-icon';
    icon.textContent = st.icon;
    const info = document.createElement('span');
    info.className = 'sg-info';
    const name = document.createElement('span');
    name.className = 'sg-name';
    name.textContent = g.gtype === 'm' ? g.gid : t('status.groupCustom');
    const sub = document.createElement('span');
    sub.className = 'sg-sub';
    const maps = g.mappings;
    if (g.gtype === 'm') {
      // 组名即模块名, 副标题不重复来源信息
      sub.textContent = '';
    } else {
      sub.textContent = maps.length ? maps[0] : '';
    }
    info.append(name, sub);
    const badge = document.createElement('span');
    badge.className = 'sg-badge';
    badge.textContent = g.conflict > 0 ? t('status.groupBadge', { label: t(st.labelKey), n: g.conflict })
      : (g.state === 'empty' ? t(st.labelKey) : `${t(st.labelKey)} · ${g.ok}/${g.total}`);
    const caret = document.createElement('span');
    caret.className = 'sg-caret';
    caret.setAttribute('aria-hidden', 'true');
    caret.textContent = '▾';
    row.append(icon, info, badge, caret);
    row.setAttribute('aria-expanded', 'false');

    const detail = document.createElement('div');
    detail.className = 'status-detail hidden';
    if (!g.entries.length) detail.appendChild(statusItem('info', t('status.groupEmpty')));
    for (const e of g.entries) {
      const item = document.createElement('div');
      item.className = 'status-entry ' + e.result;
      const ic = document.createElement('span');
      ic.className = 'si';
      ic.textContent = e.result === 'ok' ? '✓' : (e.result === 'conflict' ? '⛔' : '✕');
      const p = document.createElement('span');
      p.className = 'se-path';
      p.textContent = e.path;
      item.append(ic, p);
      if (e.result !== 'ok' && e.reason) {
        const r = document.createElement('span');
        r.className = 'se-reason';
        r.textContent = e.reason;
        item.appendChild(r);
      }
      // 第二行: 条目的实际路径(模块/自定义源内的真实文件)
      const srcLine = document.createElement('span');
      srcLine.className = 'se-src';
      srcLine.textContent = e.srcFile;
      item.appendChild(srcLine);
      detail.appendChild(item);
    }
    row.addEventListener('click', () => {
      const open = detail.classList.toggle('hidden');
      row.classList.toggle('open', !open);
      row.setAttribute('aria-expanded', String(!open));
    });

    container.appendChild(row);
    if (g.gtype === 'm' && isValidModuleId(g.gid)) {
      container.appendChild(createModuleMountControl(g.gid, seq, g.conflict > 0));
    }
    container.appendChild(detail);
}

/* ---------- 初始化 ---------- */

async function loadConf() {
  const versionAtStart = state.editVersion;
  try {
    const text = await readConf();
    const { comments, pairs } = parseConf(text);
    // 注释区无条件采用读到的内容: 行编辑不涉及注释, 且读取期间已编辑时
    // 若不更新, 保存会带着空注释区把原文件注释全部丢弃
    state.comments = comments;
    // 读取期间用户已改动行时不覆盖其输入(保留用户行, 追加读到的对)
    if (state.editVersion !== versionAtStart) {
      const existing = new Set(state.rows.map(r => `${r.src.trim()}:${r.tgt.trim()}`));
      for (const p of pairs) {
        const key = `${p.src}:${p.tgt}`;
        if (!existing.has(key)) state.rows.push(newRow(p.src, p.tgt));
      }
    } else {
      state.rows = pairs.map(p => newRow(p.src, p.tgt));
    }
    state.readError = false;
  } catch (e) {
    const b = $('env-banner');
    b.textContent = t('app.envReadFailed', { msg: e && e.message ? e.message : e });
    b.classList.remove('hidden');
    state.readError = true;
    state.comments = [];
    state.rows = [newRow('', '')];
  }
}

function init() {
  // 语言: 优先用户选择(本地存储), 否则按浏览器语言; 先落语言再渲染, 避免首屏混语
  if (I18N && typeof I18N.setLang === 'function') {
    I18N.setLang(I18N.detect());
    I18N.applyStatic(document);
  }
  if (!HAS_KSU) {
    const b = $('env-banner');
    b.textContent = t('app.envDemo');
    b.classList.remove('hidden');
  }

  // 语言切换: 静态文案重译 + 动态区域重渲染
  const langButtons = document.querySelectorAll('.lang-btn');
  function markLangButtons() {
    const cur = I18N ? I18N.getLang() : 'zh';
    langButtons.forEach(btn => {
      const on = btn.getAttribute('data-lang') === cur;
      btn.classList.toggle('active', on);
      btn.setAttribute('aria-pressed', String(on));
    });
  }
  function rerenderDynamic() {
    renderRows();
    updateChip();
    // 演示占位注释是程序按语言生成的, 切语言时重建; 用户自己的注释不动
    if (!HAS_KSU && state.demoConf) state.comments = [t('msg.demoConfig')];
    // 状态卡与挂载列表的文案由渲染时生成, 需按新语言重建
    if (!$('status-body').classList.contains('hidden')) loadStatus();
    if (!$('mounts-body-wrap').classList.contains('hidden')) loadMounts();
  }
  langButtons.forEach(btn => {
    btn.addEventListener('click', () => {
      if (!I18N) return;
      const lang = btn.getAttribute('data-lang');
      if (!lang || lang === I18N.getLang()) return;
      I18N.setLang(lang);
      I18N.applyStatic(document);
      markLangButtons();
      rerenderDynamic();
      if (!HAS_KSU) {
        const b = $('env-banner');
        b.textContent = t('app.envDemo');
      }
    });
  });
  markLangButtons();

  $('notice-toggle').addEventListener('click', () => {
    const card = $('notice-toggle').closest('.notice');
    const collapsed = card.classList.toggle('collapsed');
    $('notice-body').classList.toggle('hidden', collapsed);
    $('notice-toggle').setAttribute('aria-expanded', String(!collapsed));
  });
  // 完整文档: WebUI 内部视图切换(不离开页面), 返回时回到主界面
  $('open-docs').addEventListener('click', e => {
    e.preventDefault();
    $('main-view').classList.add('hidden');
    $('doc-view').classList.remove('hidden');
    window.scrollTo(0, 0);
  });
  $('doc-back').addEventListener('click', () => {
    $('doc-view').classList.add('hidden');
    $('main-view').classList.remove('hidden');
  });
  bindCollapsible('engine-toggle', 'engine-body');
  // 状态卡每次展开都重新扫描模块目录与状态(目录内容可能已变化)
  const statusToggle = $('status-toggle');
  statusToggle.addEventListener('click', () => {
    const collapsed = $('status-body').classList.toggle('hidden');
    statusToggle.closest('.collapsible-card').classList.toggle('collapsed', collapsed);
    statusToggle.setAttribute('aria-expanded', String(!collapsed));
    if (!collapsed) loadStatus();
  });
  // 挂载卡与状态卡对称: 每次展开都重读 /proc/mounts 并按当前语言重建
  // (不能用 bindCollapsible: 它只切显示, 折叠期间切语言后展开会残留旧语言文案)
  const mountsToggle = $('mounts-toggle');
  mountsToggle.addEventListener('click', () => {
    const collapsed = $('mounts-body-wrap').classList.toggle('hidden');
    mountsToggle.closest('.collapsible-card').classList.toggle('collapsed', collapsed);
    mountsToggle.setAttribute('aria-expanded', String(!collapsed));
    if (!collapsed) loadMounts();
  });

  $('add-row').addEventListener('click', () => {
    if (state.loading) { toast(t('msg.loadingShort')); return; }
    const row = newRow('', '');
    row.expanded = true;
    state.rows.push(row);
    state.dirty = true;
    state.editVersion++;
    $('saved-banner').classList.add('hidden');
    renderRows();
    updateChip();
    row._els.src.focus();
    row._els.card.scrollIntoView({ behavior: preferredScrollBehavior(), block: 'center' });
  });

  $('save').addEventListener('click', openSaveModal);
  $('modal-cancel').addEventListener('click', () => closeSaveModal());
  $('modal-backdrop').addEventListener('click', e => {
    if (e.target === $('modal-backdrop')) closeSaveModal();
  });
  document.addEventListener('keydown', e => {
    if ($('modal-backdrop').classList.contains('hidden')) return;
    if (e.key === 'Escape' && !state.writing) {
      closeSaveModal();
      return;
    }
    if (e.key !== 'Tab') return;
    // 焦点圈定: inert 不支持的旧 WebView 也不能 Tab 到背景编辑区
    const buttons = [$('modal-cancel'), $('modal-confirm')].filter(b => !b.disabled);
    if (!buttons.length) { e.preventDefault(); return; }
    const first = buttons[0];
    const last = buttons[buttons.length - 1];
    const active = document.activeElement;
    const inside = $('modal-backdrop').contains(active);
    if (e.shiftKey && (active === first || !inside)) {
      e.preventDefault(); last.focus();
    } else if (!e.shiftKey && (active === last || !inside)) {
      e.preventDefault(); first.focus();
    }
  });
  $('modal-confirm').addEventListener('click', confirmSave);
  $('saved-banner-close').addEventListener('click', () => $('saved-banner').classList.add('hidden'));
  $('refresh-mounts').addEventListener('click', loadMounts);
  $('refresh-status').addEventListener('click', loadStatus);

  const ew = $('opt-empty-whiteout');
  const ovf = $('opt-overlayfs-fallback');
  const mck = $('opt-max-copy-kb');
  ew.disabled = true;
  ovf.disabled = true;
  mck.disabled = true;
  let engineRaw = '';
  readEngineConf()
    .then(res => {
      engineRaw = res.raw || '';
      ew.checked = !!res.value.emptyFileWhiteout;
      ovf.checked = !!res.value.overlayfsFallback;
      mck.value = maxCopyKbToMb(res.value.maxGroupCopyKb);
      // 仅读取成功才放开设置
      ew.disabled = false;
      ovf.disabled = false;
      mck.disabled = false;
    })
    .catch(e => {
      // 读取失败保持禁用: 不知道当前状态就允许写入会覆盖原配置(不能放进 finally, 否则失败分支也会恢复可用)
      toast(t('msg.engineConfReadFailed', { detail: e && e.message ? e.message : e }));
    });
  // 当前有效的复制上限: 空值=移除键用默认; 非法值整次拒绝, 防止连带删除原配置
  const currentMaxKb = () => maxCopyMbToKb(mck.value);
  // 引擎设置写入串行队列: 每个任务运行时才对三项设置取最新 UI 状态,
  // 因此最后一个入队的任务总是携带最终值, 旧快照后完成不会再覆盖新值;
  // 失败的任务在队列内回滚自己的控件(后续任务基于回滚后的状态继续), 错误回传各自调用方。
  let engineWriteChain = Promise.resolve();
  const enqueueEngineWrite = (rollback) => {
    let stepResolve, stepReject;
    const step = new Promise((res, rej) => { stepResolve = res; stepReject = rej; });
    engineWriteChain = engineWriteChain.then(async () => {
      try {
        const values = {
          emptyFileWhiteout: ew.checked,
          overlayfsFallback: ovf.checked,
          maxGroupCopyKb: currentMaxKb(),
        };
        await writeEngineConf(values, engineRaw);
        engineRaw = serializeEngineConf(values, engineRaw);
        stepResolve();
      } catch (e) {
        rollback();
        stepReject(e);
      }
    });
    return step;
  };
  const onEngineToggle = (input, nameOn, nameOff) => {
    input.addEventListener('change', async () => {
      const desired = input.checked;
      // 写入期间禁用, 避免快速连续切换造成落盘顺序与提示/回滚错乱
      input.disabled = true;
      try {
        await enqueueEngineWrite(() => { input.checked = !desired; });
        toast(desired ? t('msg.engineOn', { name: nameOn }) : t('msg.engineOff', { name: nameOff }));
      } catch (e) {
        toast(t('msg.engineWriteFailed', { detail: e.message }));
      } finally {
        input.disabled = false;
      }
    });
  };
  onEngineToggle(ew, t('engine.emptyTitle'), t('engine.emptyOff'));
  onEngineToggle(ovf, t('engine.overlayTitle'), t('engine.overlayOff'));
  mck.addEventListener('change', async () => {
    const raw = mck.value.trim();
    mck.classList.remove('invalid');
    try {
      maxCopyMbToKb(raw);
    } catch (e) {
      mck.classList.add('invalid');
      toast(e.message);
      mck.focus();
      return;
    }
    mck.disabled = true;
    try {
      await enqueueEngineWrite(() => { mck.value = maxCopyKbToMb(parseEngineConf(engineRaw).maxGroupCopyKb); });
      toast(raw === '' ? t('msg.limitDefault') : t('msg.limitSet', { value: raw }));
    } catch (e) {
      toast(t('msg.engineWriteFailed', { detail: e.message }));
    } finally {
      mck.disabled = false;
    }
  });

  loadConf().then(() => {
    state.loading = false;
    renderRows();
    updateChip();
    if (!state.rows.length) {
      state.rows.push(newRow('', ''));
      renderRows();
      updateChip();
    }
  });
  loadMounts();
  loadStatus();
}

if (typeof document !== 'undefined') {
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
}
