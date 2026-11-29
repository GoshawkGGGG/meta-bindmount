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

function dirname(p) {
  const d = p.replace(/\/[^/]*$/, '');
  return d || '/';
}

/* 单行校验: 返回 {errors, warnings}; allRows 用于重复检测 */
function validateRow(row, allRows) {
  const errors = [];
  const warnings = [];
  const src = (row.src || '').trim();
  const tgt = (row.tgt || '').trim();
  const half = (!!src) !== (!!tgt);

  if (half) {
    errors.push('源目录与目标路径需同时填写');
    return { errors, warnings, empty: false, half: true };
  }
  if (!src && !tgt) return { errors, warnings, empty: true, half: false };

  for (const [name, v] of [['源目录', src], ['目标路径', tgt]]) {
    if (!v.startsWith('/')) errors.push(`${name}必须以 / 开头(绝对路径)`);
    else if (v === '/') errors.push(`${name}不能为根目录 /(引擎拒绝整树扫描/覆盖)`);
    else if (v.endsWith('/')) errors.push(`${name}不能以 / 结尾(会导致引擎前缀换算失效)`);
    else if (v.includes('//')) errors.push(`${name}不能包含连续斜杠`);
    else if (DOT_SEGMENT_RE.test(v)) errors.push(`${name}不能包含 . 或 .. 路径段(会逃逸目标根)`);
    else if (!PATH_RE.test(v)) errors.push(`${name}含不允许的字符(仅支持字母/数字/中文/._-/, 不能有空格与引号等)`);
  }
  if (src === tgt) errors.push('源目录与目标路径不能相同');
  else if (src.startsWith(tgt + '/') || tgt.startsWith(src + '/')) errors.push('源目录与目标路径不能互相嵌套');

  const dup = (allRows || []).some(r => r !== row && r.src.trim() === src && r.tgt.trim() === tgt);
  const dupSrc = (allRows || []).some(r => r !== row && r.src.trim() === src);
  if (dup) errors.push('与其他挂载对重复');
  else if (dupSrc) errors.push('同一源目录只能配置一个目标(引擎无法按文件区分同源多目标)');
  // 跨行目标冲突: 同目标或目标互相嵌套时按顺序叠加, 后者生效
  for (const r of (allRows || [])) {
    if (r === row) continue;
    const ot = (r.tgt || '').trim();
    if (!ot || !tgt) continue;
    if (ot === tgt) {
      warnings.push(`目标 ${tgt} 与其他挂载对相同: 引擎按顺序叠加, 后写入者生效`);
      break;
    }
    if (ot.startsWith(tgt + '/') || tgt.startsWith(ot + '/')) {
      warnings.push(`目标 ${tgt} 与其他挂载对的目标存在嵌套: 引擎按顺序叠加, 后写入者生效`);
      break;
    }
  }

  if (AUTO_PARTS.includes(tgt)) {
    warnings.push(`目标 ${tgt} 属于引擎自动挂载的六个分区: 普通模块的同名目录已由引擎处理, 手动添加仅用于特殊用途`);
  }
  if (row.srcExists === false) warnings.push('源目录当前不存在(重启前请确认路径, 或点“检查”复查)');
  if (row.parentExists === false) warnings.push('目标父目录当前不存在: 开机时引擎最多等待 10 秒, 超时则该文件跳过');

  return { errors, warnings, empty: false, half: false };
}

/* 引擎配置(engine.conf): key=value 一行制, 仅 empty_file_whiteout 一个键。
 * 按 shell 语义解析: 同一键多次赋值时后者生效; 行内注释与引号被剥离 */
function parseEngineConf(text) {
  let value = false;
  for (const raw of String(text || '').split('\n')) {
    const line = raw.replace(/#.*$/, '').trim();
    const m = line.match(/^empty_file_whiteout\s*=\s*(.*)$/);
    if (!m) continue;
    const v = m[1].trim().replace(/^["']|["']$/g, '');
    value = ['1', 'true', 'yes', 'on'].includes(v.toLowerCase());
  }
  return value;
}
/* 序列化: 保留其他键与注释, 只更新本键(重复键行收敛为一行) */
function serializeEngineConf(v, rawText) {
  const lines = [];
  let replaced = false;
  for (const raw of String(rawText || '').split('\n')) {
    const line = raw.replace(/#.*$/, '').trim();
    if (/^empty_file_whiteout\s*=/.test(line)) {
      if (!replaced) { lines.push(`empty_file_whiteout=${v ? 1 : 0}`); replaced = true; }
      continue;
    }
    if (raw.trim()) lines.push(raw);
  }
  if (!replaced) lines.push(`empty_file_whiteout=${v ? 1 : 0}`);
  return lines.join('\n') + '\n';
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
    timer = setTimeout(() => done(reject, new Error('命令执行超时')), limit);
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
  if (errno !== 0) throw new Error(`${label}读取失败: ${stderr || 'errno ' + errno}`);
  if (String(stdout).includes('__MM_MISSING__')) return '';
  const b64 = String(stdout).replace(/[^A-Za-z0-9+/=]/g, '');
  try {
    return b64 ? b64ToUtf8(b64) : '';
  } catch (e) {
    throw new Error(`${label}解码失败(文件内容不是 UTF-8 文本)`);
  }
}

/* 配置大小上限: 超过后拒绝写入, 避免超大配置撑爆 WebView 与 base64 通道 */
const MAX_CONF_BYTES = 256 * 1024;
function assertConfSize(text) {
  const size = new TextEncoder().encode(String(text || '')).length;
  if (size > MAX_CONF_BYTES) throw new Error(`配置过大(${(size / 1024).toFixed(1)} KB), 上限 ${MAX_CONF_BYTES / 1024} KB`);
}

/* 读配置: base64 传输规避转义; 输出清理非 base64 字符(base64 有 76 列换行) */
async function readConf() {
  if (!HAS_KSU) {
    const saved = localStorage.getItem('meta-bindmount-demo-conf');
    return saved !== null ? saved : '# (演示模式) 在 KernelSU Manager 中打开本页面可管理真实配置\n';
  }
  const text = await readTextFile(CONF_PATH, '配置');
  return text === null ? '' : text;
}

/* 原子写入: 写同目录唯一临时文件再 mv 替换(断电/中断不留半损坏文件);
 * 临时名唯一, 多个 WebUI 实例并发写不会互相覆盖 */
async function writeFileAtomic(path, text) {
  assertConfSize(text);
  const b64 = utf8ToB64(text);
  const tmp = `${path}.tmp.${Date.now()}.${Math.random().toString(36).slice(2, 8)}`;
  const cmd = `printf '%s' '${b64}' | base64 -d > '${tmp}' && mv -f '${tmp}' '${path}' || { rm -f '${tmp}'; exit 1; }`;
  const { errno, stderr } = await sh(cmd);
  if (errno !== 0) throw new Error(`写入失败: ${stderr || 'errno ' + errno}`);
}

/* 写配置: 内容 UTF-8 → base64 后经管道落盘, base64 字符集对 shell 绝对安全 */
async function writeConf(text) {
  if (!HAS_KSU) {
    localStorage.setItem('meta-bindmount-demo-conf', text);
    return;
  }
  await writeFileAtomic(CONF_PATH, text);
}

/* 引擎配置读写: 与 mount_pairs.conf 同款 base64 通道; 文件缺失视为默认关 */
async function readEngineConf() {
  if (!HAS_KSU) {
    return { value: localStorage.getItem('meta-bindmount-demo-engine') === '1', raw: '' };
  }
  const raw = await readTextFile(ENGINE_CONF_PATH, '引擎配置');
  const text = raw === null ? '' : raw;
  return { value: parseEngineConf(text), raw: text };
}

async function writeEngineConf(v, rawText) {
  if (!HAS_KSU) {
    localStorage.setItem('meta-bindmount-demo-engine', v ? '1' : '0');
    return;
  }
  await writeFileAtomic(ENGINE_CONF_PATH, serializeEngineConf(v, rawText));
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

/* 本次开机的 KSU 挂载(仅第一列为 KSU 的行) */
async function getKsuMounts() {
  if (!HAS_KSU) return null;
  const { errno, stdout, stderr } = await sh(`awk '$1=="KSU"' /proc/mounts`);
  if (errno !== 0) throw new Error(stderr || '读取 /proc/mounts 失败');
  return stdout.split('\n').map(l => l.trim()).filter(Boolean).map(l => {
    const cols = l.split(/\s+/);
    return { dev: cols[0], point: decodeMountPath(cols[1]), type: cols[2] || '?' };
  });
}

/* ============ UI 层 ============ */

const state = {
  comments: [],   // 配置文件中的注释行, 保存时原样写回
  rows: [],       // { src, tgt, srcExists, parentExists }
  readError: false, // 配置读取失败时禁止保存, 防止空白状态覆盖原配置
  loading: true,    // 初始读取未完成: 禁止添加/保存, 避免读取结果覆盖用户输入
  dirty: false,     // 相对上次保存是否有未保存改动
  editVersion: 0,   // 编辑版本号: 读取返回时用于判断用户是否已改动
  pendingSave: null,// 保存对话框的不可变快照 { text, count }
  writing: false,   // 写入进行中: 禁止关闭对话框造成状态错乱
  saveSeq: 0,       // 保存操作序号: 过期回调不提交 UI
  statusSeq: 0,     // 状态刷新序号: 只渲染最后一次请求
  mountsSeq: 0,     // 挂载刷新序号: 只渲染最后一次请求
};

const $ = id => document.getElementById(id);

function newRow(src, tgt) {
  return { src: src || '', tgt: tgt || '', srcExists: null, parentExists: null };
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
    box.appendChild(statusItem('info', '待填写(完全为空的行不会保存)'));
  } else {
    for (const e of v.errors) box.appendChild(statusItem('error', e));
    for (const w of v.warnings) box.appendChild(statusItem('warn', w));
    if (row.srcExists === true) box.appendChild(statusItem('ok', '源目录存在'));
    else if (row.srcExists === false && v.errors.length === 0) box.appendChild(statusItem('error', '源目录不存在'));
    if (row.parentExists === true) box.appendChild(statusItem('ok', '目标父目录已存在'));
    else if (row.parentExists === false && v.errors.length === 0) box.appendChild(statusItem('info', '目标父目录暂不存在(开机时最多等待 10 秒)'));
    if (!v.errors.length && !v.warnings.length && row.srcExists !== false && row.parentExists !== false)
      box.appendChild(statusItem('ok', '格式有效'));
  }
}

/* 全量重建列表: 仅在加载/增删行时调用; 输入时只做就地更新, 避免丢失焦点 */
function renderRows() {
  const wrap = $('rows');
  wrap.textContent = '';

  state.rows.forEach((row, idx) => {
    const card = document.createElement('div');
    card.className = 'pair-card';

    const head = document.createElement('div');
    head.className = 'pair-head';
    const index = document.createElement('span');
    index.className = 'pair-index';
    index.textContent = `#${idx + 1}`;
    const del = document.createElement('button');
    del.className = 'pair-delete';
    del.type = 'button';
    del.title = '删除此挂载对';
    del.textContent = '🗑';
    del.addEventListener('click', () => {
      state.rows.splice(state.rows.indexOf(row), 1);
      state.dirty = true;
      state.editVersion++;
      renderRows();
      state.rows.forEach(r => { if (r._els) updateRowStatus(r); });
      updateChip();
    });
    head.append(index, del);

    const fieldSrc = document.createElement('div');
    fieldSrc.className = 'field';
    const inputId = `pair-src-${idx}`;
    const tgtId = `pair-tgt-${idx}`;
    const labelSrc = document.createElement('label');
    labelSrc.htmlFor = inputId;
    labelSrc.textContent = '源目录(模块内容或任意可读目录)';
    const rowSrc = document.createElement('div');
    rowSrc.className = 'field-row';
    const wrapSrc = document.createElement('div');
    wrapSrc.className = 'input-wrap';
    const inputSrc = document.createElement('input');
    inputSrc.type = 'text';
    inputSrc.id = inputId;
    inputSrc.setAttribute('aria-label', `第 ${idx + 1} 行的源目录`);
    inputSrc.placeholder = '/data/adb/modules/meta-bindmount/apex';
    inputSrc.autocapitalize = 'off';
    inputSrc.autocomplete = 'off';
    inputSrc.spellcheck = false;
    inputSrc.value = row.src;
    wrapSrc.appendChild(inputSrc);
    const checkBtn = document.createElement('button');
    checkBtn.className = 'check-btn';
    checkBtn.type = 'button';
    checkBtn.textContent = '检查';
    rowSrc.append(wrapSrc, checkBtn);
    fieldSrc.append(labelSrc, rowSrc);

    const fieldTgt = document.createElement('div');
    fieldTgt.className = 'field';
    const labelTgt = document.createElement('label');
    labelTgt.htmlFor = tgtId;
    labelTgt.textContent = '目标路径(文件按原目录结构覆盖到此)';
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
    inputTgt.setAttribute('aria-label', `第 ${idx + 1} 行的目标路径`);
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

    card.append(head, fieldSrc, fieldTgt, status);
    row._els = { card, src: inputSrc, tgt: inputTgt, status, checkBtn };

    const onEdit = () => {
      row.src = inputSrc.value;
      row.tgt = inputTgt.value;
      row.srcExists = null;
      row.parentExists = null;
      state.editVersion++;
      state.dirty = true;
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
  chip.textContent = errCount ? `${pairCount} 对 · ${errCount} 错` : `${pairCount} 对`;
  chip.classList.toggle('err', errCount > 0);

  const hint = $('save-hint');
  hint.textContent = '';
  if (errCount) {
    const s = document.createElement('span');
    s.className = 'err';
    s.textContent = `有 ${errCount} 处错误`;
    hint.appendChild(s);
  } else if (state.dirty) {
    const s = document.createElement('span');
    s.className = 'warn';
    s.textContent = `共 ${pairCount} 对 · 未保存`;
    hint.appendChild(s);
  } else {
    hint.textContent = `共 ${pairCount} 对`;
  }
}

/* ---------- 存在性检查 ---------- */

const checkTimers = new Map();

function scheduleRemoteCheck(row) {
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

  row._els.checkBtn.disabled = true;
  row._els.checkBtn.textContent = '…';
  try {
    const [srcExists, parentExists] = await Promise.all([
      checkDir(src),
      checkDir(dirname(tgt)),
    ]);
    // 竞态防护: 结果返回时输入已变则丢弃, 旧路径的存在性不得写到新输入上
    if (row.src.trim() !== src || row.tgt.trim() !== tgt) return;
    row.srcExists = srcExists;
    row.parentExists = parentExists;
  } finally {
    row._els.checkBtn.disabled = false;
    row._els.checkBtn.textContent = immediate ? '重新检查' : '检查';
  }
  updateRowStatus(row);
}

/* ---------- 保存流程 ---------- */

function validPairs() {
  return state.rows
    .filter(r => r.src.trim() && r.tgt.trim())
    .map(r => ({ src: r.src.trim(), tgt: r.tgt.trim() }));
}

function openSaveModal() {
  if (state.loading) {
    toast('配置读取中, 请稍候再保存');
    return;
  }
  if (state.readError) {
    toast('原配置读取失败, 已禁止保存以防覆盖; 请排查后刷新页面重试');
    return;
  }
  const pairs = validPairs();
  const bad = state.rows.find(r => (r.src.trim() ? 1 : 0) !== (r.tgt.trim() ? 1 : 0));
  if (bad) {
    toast('有未填写完整的挂载对');
    bad._els.src.focus();
    bad._els.card.scrollIntoView({ behavior: 'smooth', block: 'center' });
    return;
  }
  const withErr = state.rows.find(r => validateRow(r, state.rows).errors.length && (r.src.trim() || r.tgt.trim()));
  if (withErr) {
    toast('存在校验错误, 请先修正红色项');
    withErr._els.src.focus();
    withErr._els.card.scrollIntoView({ behavior: 'smooth', block: 'center' });
    return;
  }

  const warnCount = pairs.filter(p => {
    const r = state.rows.find(x => x.src.trim() === p.src && x.tgt.trim() === p.tgt);
    return r && validateRow(r, state.rows).warnings.length;
  }).length;

  $('modal-summary').textContent =
    `共 ${pairs.length} 对挂载对${warnCount ? `,其中 ${warnCount} 对有警告(详见行内提示)` : ''}。`;
  // 保存快照: 确认写入的就是预览内容, 打开后再改动不影响本次写入
  const text = serializeConf(state.comments, pairs);
  state.pendingSave = { text, count: pairs.length };
  $('modal-preview').textContent = text || '(空文件——所有挂载对将被清除)';
  $('modal-error').classList.add('hidden');
  $('modal-backdrop').classList.remove('hidden');
  $('modal-cancel').focus();
}

async function confirmSave() {
  const snap = state.pendingSave;
  if (!snap) return;
  if (state.loading || state.readError) {
    toast(state.readError ? '原配置读取失败, 已禁止保存' : '配置读取中, 请稍候再保存');
    return;
  }
  // 写入前重新校验: 预览打开后若配置变为非法, 不得落盘
  const withErr = state.rows.find(r => validateRow(r, state.rows).errors.length && (r.src.trim() || r.tgt.trim()));
  if (withErr) {
    toast('配置已变化且存在校验错误, 请修正后重新保存');
    $('modal-backdrop').classList.add('hidden');
    withErr._els.src.focus();
    return;
  }
  const btn = $('modal-confirm');
  btn.disabled = true;
  btn.textContent = '写入中…';
  state.writing = true;
  $('modal-cancel').disabled = true;
  const opId = ++state.saveSeq;
  try {
    await writeConf(snap.text);
    if (opId !== state.saveSeq) return;   // 过期写入完成, 不提交 UI
    $('modal-backdrop').classList.add('hidden');
    $('saved-count').textContent = String(snap.count);
    $('saved-banner').classList.remove('hidden');
    state.dirty = false;
    state.pendingSave = null;
    updateChip();
    toast('已保存, 重启设备后生效');
  } catch (e) {
    if (opId !== state.saveSeq) return;
    const err = $('modal-error');
    err.textContent = `⚠ ${e && e.message ? e.message : '写入失败'}`;
    err.classList.remove('hidden');
  } finally {
    if (opId === state.saveSeq) {
      btn.disabled = false;
      btn.textContent = '写入';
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
    body.appendChild(statusItem('info', '读取失败: ' + (e && e.message ? e.message : e)));
    return;
  }
  if (seq !== state.mountsSeq) return;   // 过期请求不渲染
  body.textContent = '';
  tip.textContent = '';
  tip.classList.remove('warn');
  if (mounts === null) {
    body.appendChild(statusItem('info', '演示模式下不可用——在 KernelSU Manager 中打开本页面可查看'));
    return;
  }
  if (!mounts.length) {
    body.appendChild(statusItem('info', '(本次开机未观察到 KSU 挂载)'));
    tip.classList.add('warn');
    tip.textContent = '若刚安装本元模块, 请先重启设备; 重启后仍为空时, 请在 metamount.sh 顶部取消日志注释并查看 /data/local/tmp/metamount.log';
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
  tip.textContent = `共 ${mounts.length} 个 KSU 挂载(仅本次开机, 重启后按配置重建)`;
}

/* ---------- 挂载状态(引擎开机写入 mount_status.txt) ---------- */

const STATUS_PATH = '/data/adb/modules/meta-bindmount/mount_status.txt';

/* 演示模式数据: 与引擎输出同格式, 供浏览器里查看渲染效果 */
const DEMO_STATUS_TEXT = [
  'm|demo-app|/data/adb/modules/demo-app/system|/system|/system/app/Demo/Demo.apk|ok|',
  'm|demo-app|/data/adb/modules/demo-app/system|/system|/system/app/Demo/libdemo.so|ok|',
  'm|demo-app|/data/adb/modules/demo-app/system|/system|/system/etc/demo.conf|ok|',
  'm|demo-fonts|/data/adb/modules/demo-fonts/system|/system|/system/fonts/Custom.ttf|ok|',
  'm|demo-fonts|/data/adb/modules/demo-fonts/system|/system|/system/fonts/CustomBold.ttf|ok|',
  'm|demo-fonts|/data/adb/modules/demo-fonts/system|/system|/system/fonts/CustomItalic.ttf|fail|parent dir timeout',
  'c|/data/adb/modules/meta-bindmount/webroot/fonts:/apex|/data/adb/modules/meta-bindmount/webroot/fonts|/apex|/apex/com.android.art/lib/libbinder.so|fail|file bind failed',
  'c|/data/adb/modules/meta-bindmount/webroot/fonts:/apex|/data/adb/modules/meta-bindmount/webroot/fonts|/apex|/apex/com.android.art/lib/libx.so|fail|parent dir timeout',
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
    if (f.length < 7) continue;
    rows.push(f);
  }
  // 同一路径去重, 后行胜: 组视图与吸收视图可能先后记录同一条目,
  // 最终生效的记录(后写)保留
  for (const f of rows) {
    seen.set(f[4], f);
  }
  for (const f of seen.values()) {
    const [gtype, gid, source, target, path, result, reason] = f;
    const key = gtype + '|' + gid;
    let g = byKey.get(key);
    if (!g) {
      g = { gtype, gid, source, target, entries: [], ok: 0, failed: 0, mappings: [] };
      byKey.set(key, g);
      groups.push(g);
    }
    const ok = result === 'ok';
    g.entries.push({ path, result: ok ? 'ok' : 'fail', reason: reason || '', source, target });
    // 同一模块可能有多条分区映射, 组副标题需列出全部映射
    const mapping = `${source} → ${target}`;
    if (!g.mappings.includes(mapping)) g.mappings.push(mapping);
    if (ok) g.ok++; else g.failed++;
  }
  for (const g of groups) {
    g.total = g.entries.length;
    g.state = g.failed === 0 ? 'ok' : (g.ok > 0 ? 'part' : 'failed');
  }
  return groups;
}

async function readMountStatus() {
  if (!HAS_KSU) return DEMO_STATUS_TEXT;
  const { errno, stdout, stderr } = await sh(`base64 ${STATUS_PATH}`);
  if (errno !== 0 && errno !== 1) throw new Error(`读取失败: ${stderr || 'errno ' + errno}`);
  const b64 = stdout.replace(/[^A-Za-z0-9+/=]/g, '');
  return b64 ? b64ToUtf8(b64) : '';
}

const STATUS_STATE = {
  ok: { icon: '✓', label: '挂载正常', cls: 'ok' },
  part: { icon: '⚠', label: '部分正常', cls: 'warn' },
  failed: { icon: '✕', label: '挂载失败', cls: 'error' },
};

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
    summary.appendChild(statusItem('info', '读取失败: ' + (e && e.message ? e.message : e)));
    return;
  }
  if (seq !== state.statusSeq) return;   // 过期请求不渲染
  body.textContent = '';
  summary.textContent = '';
  const groups = parseMountStatus(text);
  if (!groups.length) {
    summary.appendChild(statusItem('info', '本次开机无挂载条目(安装后重启生效)'));
    return;
  }

  const nMod = groups.filter(g => g.gtype === 'm').length;
  const nCustom = groups.filter(g => g.gtype === 'c').length;
  const nOk = groups.filter(g => g.state === 'ok').length;
  const nPart = groups.filter(g => g.state === 'part').length;
  const nFail = groups.filter(g => g.state === 'failed').length;

  const chips = document.createElement('div');
  chips.className = 'status-chips';
  const chip = (text2, cls) => {
    const s = document.createElement('span');
    s.className = 'status-chip' + (cls ? ' ' + cls : '');
    s.textContent = text2;
    chips.appendChild(s);
  };
  chip(`模块 ${nMod}`, '');
  chip(`自定义对 ${nCustom}`, '');
  if (nOk) chip(`${STATUS_STATE.ok.icon} 正常 ${nOk}`, 'ok');
  if (nPart) chip(`${STATUS_STATE.part.icon} 部分 ${nPart}`, 'warn');
  if (nFail) chip(`${STATUS_STATE.failed.icon} 失败 ${nFail}`, 'error');
  summary.appendChild(chips);

  for (const g of groups) {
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
    name.textContent = g.gtype === 'm' ? g.gid : '自定义挂载对';
    const sub = document.createElement('span');
    sub.className = 'sg-sub';
    const maps = g.mappings.length ? g.mappings : [`${g.source} → ${g.target}`];
    sub.textContent = maps.length > 2 ? `${maps.slice(0, 2).join('；')} 等 ${maps.length} 条映射` : maps.join('；');
    info.append(name, sub);
    const badge = document.createElement('span');
    badge.className = 'sg-badge';
    badge.textContent = `${st.label} · ${g.ok}/${g.total}`;
    const caret = document.createElement('span');
    caret.className = 'sg-caret';
    caret.setAttribute('aria-hidden', 'true');
    caret.textContent = '▾';
    row.append(icon, info, badge, caret);
    row.setAttribute('aria-expanded', 'false');

    const detail = document.createElement('div');
    detail.className = 'status-detail hidden';
    for (const e of g.entries) {
      const item = document.createElement('div');
      item.className = 'status-entry ' + (e.result === 'ok' ? 'ok' : 'fail');
      const ic = document.createElement('span');
      ic.className = 'si';
      ic.textContent = e.result === 'ok' ? '✓' : '✕';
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
      if (e.source && e.target) {
        const m = document.createElement('span');
        m.className = 'se-map';
        m.textContent = `${e.source} → ${e.target}`;
        item.appendChild(m);
      }
      detail.appendChild(item);
    }
    row.addEventListener('click', () => {
      const open = detail.classList.toggle('hidden');
      row.classList.toggle('open', !open);
      row.setAttribute('aria-expanded', String(!open));
    });

    body.append(row, detail);
  }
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
    b.textContent = `⚠ 配置读取失败: ${e && e.message ? e.message : e}——页面仍可编辑, 但保存前请排查`;
    b.classList.remove('hidden');
    state.readError = true;
    state.comments = [];
    state.rows = [newRow('', '')];
  }
}

function init() {
  if (!HAS_KSU) {
    const b = $('env-banner');
    b.textContent = '⚠ 演示模式: 未检测到 KernelSU WebUI 环境(ksu), 改动仅保存在本地存储';
    b.classList.remove('hidden');
  }

  $('notice-toggle').addEventListener('click', () => {
    const card = $('notice-toggle').closest('.notice');
    const collapsed = card.classList.toggle('collapsed');
    $('notice-body').classList.toggle('hidden', collapsed);
    $('notice-toggle').setAttribute('aria-expanded', String(!collapsed));
  });

  $('add-row').addEventListener('click', () => {
    if (state.loading) { toast('配置读取中, 请稍候'); return; }
    const row = newRow('', '');
    state.rows.push(row);
    state.dirty = true;
    state.editVersion++;
    renderRows();
    row._els.src.focus();
    row._els.card.scrollIntoView({ behavior: 'smooth', block: 'center' });
  });

  $('save').addEventListener('click', openSaveModal);
  $('modal-cancel').addEventListener('click', () => {
    if (state.writing) return;   // 写入进行中不关闭, 避免状态错乱
    $('modal-backdrop').classList.add('hidden');
  });
  $('modal-backdrop').addEventListener('click', e => {
    if (state.writing) return;
    if (e.target === $('modal-backdrop')) $('modal-backdrop').classList.add('hidden');
  });
  document.addEventListener('keydown', e => {
    if (e.key === 'Escape' && !state.writing &&
        !$('modal-backdrop').classList.contains('hidden')) {
      $('modal-backdrop').classList.add('hidden');
    }
  });
  $('modal-confirm').addEventListener('click', confirmSave);
  $('saved-banner-close').addEventListener('click', () => $('saved-banner').classList.add('hidden'));
  $('refresh-mounts').addEventListener('click', loadMounts);
  $('refresh-status').addEventListener('click', loadStatus);

  const ew = $('opt-empty-whiteout');
  ew.disabled = true;
  let engineRaw = '';
  readEngineConf()
    .then(res => {
      engineRaw = res.raw || '';
      ew.checked = !!res.value;
      // 仅读取成功才放开开关
      ew.disabled = false;
    })
    .catch(e => {
      // 读取失败保持禁用: 不知道当前状态就允许写入会覆盖原配置(不能放进 finally, 否则失败分支也会恢复可用)
      toast('引擎设置读取失败, 已禁用开关: ' + (e && e.message ? e.message : e));
    });
  ew.addEventListener('change', async () => {
    const desired = ew.checked;
    // 写入期间禁用, 避免快速连续切换造成落盘顺序与提示/回滚错乱
    ew.disabled = true;
    try {
      await writeEngineConf(desired, engineRaw);
      engineRaw = serializeEngineConf(desired, engineRaw);
      toast(desired ? '已开启: 文件删除显示为空文件, 重启后生效' : '已关闭: 文件删除恢复消失语义, 重启后生效');
    } catch (e) {
      toast('写入失败: ' + e.message);
      ew.checked = !desired;
    } finally {
      ew.disabled = false;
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
