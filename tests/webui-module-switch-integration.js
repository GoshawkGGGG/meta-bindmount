const fs = require('fs');
const os = require('os');
const path = require('path');
const vm = require('vm');
const cp = require('child_process');
const projectRoot = process.env.PROJECT_ROOT || path.resolve(__dirname, '..');
let src = fs.readFileSync(path.join(projectRoot, 'webroot/app.js'), 'utf8');
let pass = 0, fail = 0;
const ck = (name, ok) => { ok ? pass++ : (fail++, console.log('FAIL:', name)); };
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'meta-bindmount-switch-'));
const modulesRoot = path.join(dir, 'modules');
const autoPath = path.join(dir, 'meta-bindmount', 'conflict_modules.list');
fs.mkdirSync(path.join(modulesRoot, 'modA'), { recursive: true });
fs.mkdirSync(path.join(modulesRoot, 'modB'), { recursive: true });
fs.mkdirSync(path.dirname(autoPath), { recursive: true });
src = src.replace("const MODULES_ROOT = '/data/adb/modules';", `const MODULES_ROOT = ${JSON.stringify(modulesRoot)};`);
src = src.replace("const AUTO_CONFLICT_PATH = '/data/adb/modules/meta-bindmount/conflict_modules.list';", `const AUTO_CONFLICT_PATH = ${JSON.stringify(autoPath)};`);
const context = {
  console, ksu: { exec() {}, toast() {} }, TextEncoder, TextDecoder, Uint8Array, btoa, atob,
  setTimeout, clearTimeout, execFile: cp.execFile,
};
vm.createContext(context);
vm.runInContext(src.slice(0, src.indexOf('/* ============ UI 层 ============ */')), context);
vm.runInContext(`sh = function(cmd) {
  return new Promise(resolve => {
    execFile('/bin/sh', ['-c', cmd], (error, stdout, stderr) => {
      resolve({ errno: error ? (error.code || 1) : 0, stdout, stderr });
    });
  });
};`, context);
vm.runInContext(src.match(/function parseMountStatus[\s\S]*?\n\}/)[0], context);

class ClassList {
  constructor() { this.s = new Set(); }
  add(...xs) { xs.forEach(x => this.s.add(x)); }
  toggle(x, force) { const on = force === undefined ? !this.s.has(x) : !!force; on ? this.s.add(x) : this.s.delete(x); return on; }
}
class El {
  constructor(tag) {
    this.tag = tag; this.children = []; this.classList = new ClassList(); this.listeners = {};
    this.textContent = ''; this.className = ''; this.disabled = false; this.checked = false;
  }
  append(...xs) { this.children.push(...xs); }
  appendChild(x) { this.children.push(x); }
  setAttribute() {}
  addEventListener(name, fn) { this.listeners[name] = fn; }
}
const document = { createElement: tag => new El(tag) };
const uiState = { statusSeq: 1 };
let lastManualSet = null;
const uiChunk = `
const state = uiState;
function toast() {}
function readModuleMountState() { return Promise.resolve({ enabled: false, autoConflict: true }); }
function setModuleMountEnabled(id, enabled) { lastManualSet = { id, enabled }; return Promise.resolve(); }
${src.match(/function createModuleMountControl[\s\S]*?\n\}/)[0]}
`;
const uiContext = { document, uiState, lastManualSet };
vm.createContext(uiContext);
vm.runInContext(uiChunk, uiContext);
vm.runInContext('lastManualSet = null', uiContext);

(async () => {
  try {
    fs.writeFileSync(autoPath, 'modA\nmodB\n');
    let a = await context.readModuleMountState('modA');
    ck('自动关闭名单使开关关闭且标记 autoConflict', !a.enabled && a.autoConflict);

    await context.setModuleMountEnabled('modA', true);
    a = await context.readModuleMountState('modA');
    const b = await context.readModuleMountState('modB');
    ck('自动关闭可手动重新打开', a.enabled && !a.autoConflict);
    ck('手动重开 A 不清除 B 的自动关闭', !b.enabled && b.autoConflict);
    ck('手动重开不创建永久 skip_mount', !fs.existsSync(path.join(modulesRoot, 'modA', 'skip_mount')));

    await context.setModuleMountEnabled('modA', false);
    a = await context.readModuleMountState('modA');
    ck('手动关闭创建独立 skip_mount', !a.enabled && !a.autoConflict && fs.existsSync(path.join(modulesRoot, 'modA', 'skip_mount')));
    fs.writeFileSync(autoPath, '');
    a = await context.readModuleMountState('modA');
    ck('冲突消失不会自动打开手动关闭', !a.enabled && !a.autoConflict);

    fs.unlinkSync(path.join(modulesRoot, 'modA', 'skip_mount'));
    fs.writeFileSync(autoPath, 'modA\nmodB\n');
    a = await context.readModuleMountState('modA');
    ck('冲突仍存在时再次自动关闭', !a.enabled && a.autoConflict);
    fs.writeFileSync(autoPath, '');
    a = await context.readModuleMountState('modA');
    ck('冲突消失且非手动关闭时自动打开', a.enabled && !a.autoConflict);

    let rejected = false;
    try { await context.readModuleMountState('../escape'); } catch (_) { rejected = true; }
    ck('非法模块 ID 拒绝进入 shell', rejected);

    for (const id of ['modA', 'modB', 'modOff', 'modDisabled']) {
      fs.mkdirSync(path.join(modulesRoot, id), { recursive: true });
      fs.writeFileSync(path.join(modulesRoot, id, 'module.prop'), `id=${id}\n`);
    }
    fs.mkdirSync(path.join(modulesRoot, 'modNoProp'), { recursive: true });
    fs.writeFileSync(path.join(modulesRoot, 'modOff', 'skip_mount'), '');
    fs.writeFileSync(path.join(modulesRoot, 'modDisabled', 'disable'), '');
    // 无挂载需求: modB 顶层只有分区符号链接(引擎跳过), 无真实分区目录
    fs.symlinkSync('../nowhere', path.join(modulesRoot, 'modB', 'vendor'));
    fs.mkdirSync(path.join(modulesRoot, 'modPlain'), { recursive: true });
    fs.writeFileSync(path.join(modulesRoot, 'modPlain', 'module.prop'), 'id=modPlain\n');
    fs.mkdirSync(path.join(modulesRoot, 'modA', 'system'), { recursive: true });
    const installed = await context.listInstalledModules();
    const installedIds = installed.map(m => m.id);
    ck('手动关闭模块仍出现在可开关列表', ['modA', 'modB', 'modOff'].every(id => installedIds.includes(id)));
    ck('disable 与无 module.prop 目录不进入挂载开关列表', !installedIds.includes('modDisabled') && !installedIds.includes('modNoProp'));
    ck('一级目录有分区内容的模块标记为有挂载需求', installed.find(m => m.id === 'modA').hasMountContent === true);
    ck('只有分区链接的模块标记为无挂载需求', installed.find(m => m.id === 'modB').hasMountContent === false);
    ck('无分区目录的模块标记为无挂载需求', installed.find(m => m.id === 'modPlain').hasMountContent === false);

    const groups = context.parseMountStatus([
      'm|modA|/modules/modA/system/a|/system/a|conflict|module conflict: modA,modB',
      'm|modB|/modules/modB/system/a|/system/a|conflict|module conflict: modA,modB',
      'm|modC|/modules/modC/system/c|/system/c|ok|',
    ].join('\n'));
    ck('冲突状态独立分组且不计为普通失败', groups[0].state === 'conflict' && groups[0].conflict === 1 && groups[0].failed === 0);
    ck('非冲突模块保持正常', groups[2].state === 'ok');

    const control = uiContext.createModuleMountControl('modA', 1, true);
    await new Promise(resolve => setTimeout(resolve, 0));
    const input = control.children[1].children[0];
    const text = control.children[0];
    ck('冲突自动关闭后开关为关', !input.checked);
    ck('冲突自动关闭开关不锁定', !input.disabled);
    ck('自动关闭有明确标记', text.textContent.includes('自动关闭'));
    input.checked = true;
    await input.listeners.change();
    ck('手动重开后开关为开且仍可编辑', input.checked && !input.disabled);
    ck('手动重开调用清除自动标记', uiContext.lastManualSet && uiContext.lastManualSet.enabled === true);
    ck('冲突仍在时提示下次可能再次自动关闭', text.textContent.includes('若冲突仍在'));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
  console.log(`RESULT: ${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error(e); try { fs.rmSync(dir, { recursive: true, force: true }); } catch (_) {} process.exit(1); });
