const fs = require('fs');
const vm = require('vm');
const path = require('path');
const root = path.resolve(__dirname, '..');
const src = fs.readFileSync(path.join(root, 'webroot/app.js'), 'utf8');
let pass = 0, fail = 0;
const ck = (n, c) => { c ? pass++ : (fail++, console.log('FAIL:', n)); };

class ClassList {
  constructor(...xs) { this.s = new Set(xs); }
  add(...xs) { xs.forEach(x => this.s.add(x)); }
  remove(...xs) { xs.forEach(x => this.s.delete(x)); }
  contains(x) { return this.s.has(x); }
  toggle(x, force) {
    const on = force === undefined ? !this.s.has(x) : !!force;
    on ? this.s.add(x) : this.s.delete(x);
    return on;
  }
}
class El {
  constructor(id) {
    this.id = id; this.classList = new ClassList(); this.textContent = '';
    this.disabled = false; this.isConnected = true; this.inert = false;
  }
  focus() { document.activeElement = this; }
  contains(x) { return x === this; }
  scrollIntoView() {}
  appendChild() {}
  append() {}
  setAttribute() {}
}
const ids = ['modal-backdrop','modal-cancel','modal-confirm','modal-summary','modal-preview',
  'modal-error','saved-banner','saved-count','save-hint','pair-count','save'];
const elements = Object.fromEntries(ids.map(id => [id, new El(id)]));
elements['modal-backdrop'].classList.add('hidden');
elements['saved-banner'].classList.add('hidden');
elements['modal-error'].classList.add('hidden');
const backgrounds = [new El('header'), new El('main'), new El('footer')];
const document = {
  activeElement: elements.save,
  getElementById: id => elements[id] || (elements[id] = new El(id)),
  querySelectorAll: () => backgrounds,
  createElement: () => new El('dynamic'),
  createTextNode: text => ({ textContent: text }),
};
const writes = [];
let editOnWrite = false;
const localStorage = {
  getItem: () => null,
  setItem: (k, v) => {
    writes.push([k, v]);
    if (editOnWrite) {
      editOnWrite = false;
      uiState().rows[0].tgt = '/during-write';
      uiState().editVersion++;
      uiState().dirty = true;
    }
  },
  removeItem: () => {},
};
const context = { console, document, localStorage, setTimeout, clearTimeout, TextEncoder, TextDecoder, Uint8Array, btoa, atob, TestEl: El };
vm.createContext(context);
// t() 需要 I18N 才有中文文案: 注入 i18n.js 词典(读 mount_status 标签用), app.js 的 t() 从 globalThis 取
// 不调用 setLang: 默认 current='zh' 已是中文, 且 setLang 会写 localStorage 污染 writes 计数
{
  const i18nSrc = fs.readFileSync(path.join(root, 'webroot/i18n.js'), 'utf8');
  vm.runInContext(i18nSrc.replace(/\(typeof window[^)]*\)\s*\?\s*window\s*:\s*globalThis/, 'globalThis'), context);
}
const first = src.slice(0, src.indexOf('/* ---------- 当前生效挂载'));
vm.runInContext(first, context);
const vmCtx = context;
const uiState = () => vm.runInContext('state', context);
vm.runInContext(`
  const statusConst = ${JSON.stringify('/data/adb/modules/meta-bindmount/mount_status.txt')};
`, context);

(async () => {
  // 打开预览后发生编辑: 不得写旧快照
  vm.runInContext(`
    state.loading = false; state.readError = false; state.rows = [newRow('/a', '/old')];
    state.editVersion = 0; state.dirty = true; openSaveModal();
  `, context);
  ck('打开模态时背景被隔离', backgrounds.every(x => x.inert));
  vm.runInContext(`state.rows[0].tgt = '/new'; state.editVersion++;`, context);
  await vm.runInContext('confirmSave()', context);
  ck('预览后编辑: 旧快照未写入', writes.length === 0);
  ck('预览后编辑: 模态关闭且快照作废', elements['modal-backdrop'].classList.contains('hidden') && uiState().pendingSave === null);
  ck('预览后编辑: 背景隔离解除', backgrounds.every(x => !x.inert));

  // 写入期间发生编辑: 文件是快照, 页面新输入仍为 dirty
  vm.runInContext(`openSaveModal();`, context);
  editOnWrite = true;
  await vm.runInContext('confirmSave()', context);
  ck('写入期间编辑: 落盘的是预览快照', writes.length === 1 && writes[0][1].includes('/a:/new') && !writes[0][1].includes('/during-write'));
  ck('写入期间编辑: 新输入保持未保存', uiState().dirty === true);
  ck('写入期间编辑: 不显示误导性的已保存横幅', elements['saved-banner'].classList.contains('hidden'));

  // 无后续编辑的正常保存
  vm.runInContext(`openSaveModal();`, context);
  await vm.runInContext('confirmSave()', context);
  ck('正常保存后 dirty 清除', uiState().dirty === false);
  ck('正常保存后显示已保存横幅', !elements['saved-banner'].classList.contains('hidden'));

  // 同路径 A→B→A 与新旧请求逆序返回: 旧结果不得覆盖新结果
  vm.runInContext(`
    globalThis.testRow = newRow('/a', '/target');
    testRow._els = {
      card: new TestEl('card'), src: new TestEl('src'), tgt: new TestEl('tgt'),
      status: new TestEl('status'), checkBtn: new TestEl('check'),
    };
    state.rows = [testRow];
    globalThis.pendingChecks = [];
    checkDir = path => new Promise(resolve => pendingChecks.push({ path, resolve }));
    globalThis.oldCheck = remoteCheck(testRow, false);
    testRow.src = '/b'; scheduleRemoteCheck(testRow);
    testRow.src = '/a'; scheduleRemoteCheck(testRow);
    for (const timer of checkTimers.values()) clearTimeout(timer);
    checkTimers.clear();
    globalThis.newCheck = remoteCheck(testRow, false);
  `, context);
  vm.runInContext(`pendingChecks[2].resolve(true); pendingChecks[3].resolve(true);`, context);
  await vm.runInContext('newCheck', context);
  vm.runInContext(`pendingChecks[0].resolve(false); pendingChecks[1].resolve(false);`, context);
  await vm.runInContext('oldCheck', context);
  const checkedRow = vm.runInContext('testRow', context);
  ck('同路径旧检查不覆盖新源目录结果', checkedRow.srcExists === true);
  ck('同路径旧检查不覆盖新目标路径结果', checkedRow.targetExists === true);
  ck('检查对象是目标路径本身而非其上级', vm.runInContext(`pendingChecks[1].path`, context) === '/target');
  ck('最新检查结束后按钮恢复可用', checkedRow._els.checkBtn.disabled === false);

  // 状态文件读取: 文件缺失与读取错误必须可区分
  vm.runInContext(`
    const STATUS_PATH = '/data/adb/modules/meta-bindmount/mount_status.txt';
    const DEMO_STATUS_TEXT = '';
    globalThis.ksu = { exec() {}, toast() {} };
  `, context);
  // HAS_KSU 是脚本加载时计算的常量, 本上下文未注入 ksu, 因此用独立带 ksu 的上下文测读取
  const c2 = { ...context, ksu: { exec() {}, toast() {} } };
  vm.createContext(c2);
  vm.runInContext(first, c2);
  const statusFn = src.match(/const STATUS_PATH =[\s\S]*?async function readMountStatus\(\) \{[\s\S]*?\n\}/);
  vm.runInContext(statusFn[0], c2);
  vm.runInContext(`sh = async () => ({ errno: 0, stdout: '__MM_MISSING__', stderr: '' });`, c2);
  ck('状态文件缺失返回空', (await c2.readMountStatus()) === '');
  vm.runInContext(`sh = async () => ({ errno: 1, stdout: '', stderr: 'Permission denied' });`, c2);
  let threw = false;
  try { await c2.readMountStatus(); } catch (e) { threw = /挂载状态读取失败/.test(e.message); }
  ck('状态文件权限错误抛出而非空状态', threw);

  // --- 引擎设置写入串行队列: 旧快照晚完成不得覆盖新值 ---
  const tick = () => new Promise(r => setTimeout(r, 0));
  const inputStub = () => ({
    checked: false, disabled: true, value: '', listeners: {},
    classList: { add() {}, remove() {} },
    addEventListener(n, f) { this.listeners[n] = f; },
    fire() { return this.listeners.change(); },
  });
  const ewS = inputStub(), ovfS = inputStub(), mckS = inputStub();
  elements['opt-empty-whiteout'] = ewS;
  elements['opt-overlayfs-fallback'] = ovfS;
  elements['opt-max-copy-kb'] = mckS;
  mckS.value = '64';
  vm.runInContext(`
    globalThis.engineWrites = [];
    writeEngineConf = (values, raw) => new Promise((res, rej) => { engineWrites.push({ values, res, rej }); });
    toast = () => {};
  `, context);
  vm.runInContext(src.slice(src.indexOf("  const ew = $('opt-empty-whiteout');"), src.indexOf("  loadConf().then(")), context);
  await tick(); await tick();
  ck('初始读取后设置控件可用', ewS.disabled === false && ovfS.disabled === false && mckS.disabled === false);

  ewS.checked = true;
  const pa = ewS.fire();
  await tick(); await tick();
  ck('第一个写入已发起', vm.runInContext('engineWrites.length', context) === 1);
  ovfS.checked = true;
  const pb = ovfS.fire();
  await tick(); await tick();
  ck('前一写入未完成时后一写入排队', vm.runInContext('engineWrites.length', context) === 1);
  vm.runInContext('engineWrites[0].res()', context);
  await pa; await tick(); await tick();
  const secondWrite = vm.runInContext('engineWrites[1]', context);
  ck('排队任务运行时携带最新 UI 状态', secondWrite && secondWrite.values.emptyFileWhiteout === true && secondWrite.values.overlayfsFallback === true);
  vm.runInContext('engineWrites[1].res()', context);
  await pb; await tick(); await tick();
  ck('最终 engineRaw 为最新状态', /overlayfs_fallback=1/.test(String(vm.runInContext('engineRaw', context))));

  ewS.checked = false;
  const pc = ewS.fire();
  await tick(); await tick();
  vm.runInContext('engineWrites[2].rej(new Error("boom"))', context);
  await pc; await tick(); await tick();
  ck('写入失败在队列内回滚开关', ewS.checked === true && ewS.disabled === false);
  ovfS.checked = false;
  const pd = ovfS.fire();
  await tick(); await tick();
  const afterFail = vm.runInContext('engineWrites[3]', context);
  ck('失败不阻塞后续队列任务', afterFail && afterFail.values.emptyFileWhiteout === true && afterFail.values.overlayfsFallback === false);
  vm.runInContext('engineWrites[3].res()', context);
  await pd; await tick(); await tick();

  mckS.value = '0.5';
  const pe = mckS.fire();
  await tick(); await tick();
  const mckWrite = vm.runInContext('engineWrites[4]', context);
  ck('复制上限经队列以 KB 落盘', mckWrite && mckWrite.values.maxGroupCopyKb === '512');
  vm.runInContext('engineWrites[4].res()', context);
  await pe; await tick(); await tick();

  console.log(`RESULT: ${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
