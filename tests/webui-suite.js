const fs = require('fs');
const path = require('path');
const projectRoot = path.resolve(__dirname, '..');
const src = fs.readFileSync(path.join(projectRoot, 'webroot/app.js'), 'utf8');
let pass = 0, fail = 0;
const ck = (n, c) => { c ? pass++ : (fail++, console.log('FAIL:', n)); };

// 捕获 exec 命令的 mock ksu
const captured = [];
global.ksu = {
  exec(cmd, opts, cb) {
    captured.push(cmd);
    const fn = globalThis[cb];
    const r = global.__execResult || { errno: 0, stdout: '', stderr: '' };
    if (fn) setTimeout(() => fn(r.errno, r.stdout, r.stderr), 0);
  },
  toast() {},
};

// 载入到 UI 层之前(含环境层), 替换 sh 的执行体
// t() 需要 I18N 才有中文文案; 注入 i18n.js 词典让断言按真实文案匹配
global.I18N = (() => {
  const i18nSrc = fs.readFileSync(path.join(projectRoot, 'webroot/i18n.js'), 'utf8');
  const sandbox = { window: global, globalThis: global };
  eval(i18nSrc.replace(/\(typeof window[^)]*\)\s*\?\s*window\s*:\s*globalThis/, 'globalThis'));
  return global.I18N || sandbox.I18N;
})();
const cut = src.indexOf('/* ============ UI 层 ============ */');
const chunk = src.slice(0, cut).replace(
  /function sh\(cmd, timeoutMs\) \{[\s\S]*?\n\}/,
  `function sh(cmd, timeoutMs) {
    captured.push(cmd);
    return Promise.resolve(global.__execResults ? global.__execResults.shift() : (global.__execResult || { errno: 0, stdout: '', stderr: '' }));
  }`
);
eval(chunk);
// parseMountStatus 位于 UI 层之后, 单独提取
const fnSrc = src.match(/function parseMountStatus[\s\S]*?\n\}/);
eval(fnSrc[0]);

(async () => {
  // --- base64 边界 ---
  const big = 'x'.repeat(200000);
  ck('大文本 base64 编码不溢出', (() => { try { return utf8ToB64(big).length > 0; } catch (e) { return false; } })());
  ck('非 UTF-8 严格解码报错', (() => { try { b64ToUtf8('////'); return false; } catch (e) { return true; } })());
  ck('中文往返一致', b64ToUtf8(utf8ToB64('中文注释')) === '中文注释');

  // --- 读取: 缺失 vs 读取失败 ---
  global.__execResult = { errno: 0, stdout: '__MM_MISSING__', stderr: '' };
  ck('文件缺失 → 空内容(非报错)', (await readConf()) === '');
  global.__execResult = { errno: 1, stdout: '', stderr: 'Permission denied' };
  let threw = false;
  try { await readConf(); } catch (e) { threw = true; }
  ck('读取失败(errno!=0) → 报错而非空配置', threw);

  // --- 原子写: 唯一临时名 + 失败清理 ---
  global.__execResult = { errno: 0, stdout: '', stderr: '' };
  captured.length = 0;
  await writeConf('/a:/b\n');
  const wc = captured[captured.length - 1];
  ck('原子写使用唯一临时名', /\.tmp\.\d+\./.test(wc));
  ck('原子写失败时清理临时文件', wc.includes('rm -f'));

  // --- engine.conf 解析(shell 语义) ---
  ck('engine.conf 后者生效', parseEngineConf('empty_file_whiteout=0\nempty_file_whiteout=1\n').emptyFileWhiteout === true);
  ck('engine.conf 行内注释被剥离', parseEngineConf('empty_file_whiteout=1 # note\n').emptyFileWhiteout === true);
  ck('engine.conf 引号值被剥离', parseEngineConf('empty_file_whiteout="1"\n').emptyFileWhiteout === true);
  ck('engine.conf 非法值视为关', parseEngineConf('empty_file_whiteout=maybe\n').emptyFileWhiteout === false);
  ck('engine.conf 回退布尔大小写不敏感', parseEngineConf(' overlayfs_fallback = "TRUE" # c\n').overlayfsFallback === true);
  ck('engine.conf 上限纯数字生效', parseEngineConf(' max_group_copy_kb = "2048" # c\n').maxGroupCopyKb === '2048');
  ck('engine.conf 上限非法行忽略后者生效', parseEngineConf('max_group_copy_kb=abc\nmax_group_copy_kb=64\n').maxGroupCopyKb === '64');
  ck('engine.conf 上限缺省为 null', parseEngineConf('other=1\n').maxGroupCopyKb === null);
  const kept = serializeEngineConf({ emptyFileWhiteout: true, overlayfsFallback: false, maxGroupCopyKb: '1024' }, '# 注释\nother_key=2\nempty_file_whiteout=0\nempty_file_whiteout=0\n');
  ck('engine.conf 写入保留其他键与注释', kept.includes('# 注释') && kept.includes('other_key=2'));
  ck('engine.conf 重复键收敛为一行', (kept.match(/empty_file_whiteout=/g) || []).length === 1);
  ck('engine.conf 三键齐写', kept.includes('empty_file_whiteout=1\n') && kept.includes('overlayfs_fallback=0\n') && kept.includes('max_group_copy_kb=1024\n'));
  ck('engine.conf null 上限移除键', !serializeEngineConf({ emptyFileWhiteout: false, overlayfsFallback: false, maxGroupCopyKb: null }, 'max_group_copy_kb=512\n').includes('max_group_copy_kb'));

  // --- 复制上限 UI 单位 MB ↔ 存储 KB ---
  ck('默认 64MB 对应 65536KB', maxCopyKbToMb('65536') === '64' && maxCopyMbToKb('64') === '65536');
  ck('小数 MB 正确换算', maxCopyMbToKb('0.5') === '512' && maxCopyMbToKb('.25') === '256');
  ck('任意 KB 值以 MB 显示且可往返', maxCopyMbToKb(maxCopyKbToMb('1')) === '1');
  ck('空 MB 输入移除键使用默认值', maxCopyMbToKb('') === null);
  ck('0MB 与负数拒绝', (() => { try { maxCopyMbToKb('0'); return false; } catch (_) { return true; } })() && (() => { try { maxCopyMbToKb('-1'); return false; } catch (_) { return true; } })());
  ck('非法文本与指数形式拒绝', (() => { try { maxCopyMbToKb('abc'); return false; } catch (_) { return true; } })() && (() => { try { maxCopyMbToKb('1e3'); return false; } catch (_) { return true; } })());
  ck('换算后不足 1KB 拒绝', (() => { try { maxCopyMbToKb('0.0001'); return false; } catch (_) { return true; } })());

  // --- 路径校验 ---
  ck('根路径报错', validateRow({src:'/',tgt:'/a'},[]).errors.some(e=>e.includes('根目录')));
  ck('尾斜杠报错', validateRow({src:'/a/',tgt:'/b'},[]).errors.some(e=>e.includes('/ 结尾')));
  ck('点路径段报错', validateRow({src:'/a/../b',tgt:'/c'},[]).errors.some(e=>e.includes('路径段')));
  ck('连续斜杠报错', validateRow({src:'/a//b',tgt:'/c'},[]).errors.some(e=>e.includes('连续斜杠')));
  ck('同源多目标报错', validateRow({src:'/a',tgt:'/x'},[{src:'/a',tgt:'/y'}]).errors.some(e=>e.includes('同一源目录')));
  const tgtWarn = validateRow({src:'/a',tgt:'/apex'},[{src:'/b',tgt:'/apex'}]).warnings;
  ck('跨行同目标给出警告', tgtWarn.some(w=>w.includes('相同')));
  const nestWarn = validateRow({src:'/a',tgt:'/apex'},[{src:'/b',tgt:'/apex/sub'}]).warnings;
  ck('跨行嵌套目标给出警告', nestWarn.some(w=>w.includes('嵌套')));

  // --- 挂载路径解码 ---
  ck('/proc/mounts 八进制转义解码', decodeMountPath('/system/with\\040space') === '/system/with space');
  ck('/proc/mounts 反斜杠解码', decodeMountPath('/a\\134b') === '/a\\b');

  // --- 状态解析: 去重/聚合/实际路径与挂载点 ---
  const gs = parseMountStatus([
    'm|mod1|/d/mod1/system/a|/system/a|ok|',
    'm|mod1|/d/mod1/vendor/b|/vendor/b|ok|',
    'm|mod2|/d/mod2/system/c|/system/c|fail|boom',
    'c|/x:/apex|/x/d|/apex/d|ok|',
  ].join('\n'));
  ck('状态分组数正确', gs.length === 3);
  ck('条目含实际路径与实际挂载点', gs[0].entries[0].srcFile === '/d/mod1/system/a' && gs[0].entries[0].path === '/system/a');
  ck('全失败组=挂载失败', gs[1].state === 'failed');
  ck('自定义对归 c 组', gs[2].gtype === 'c');
  ck('自定义对副标题为用户配置的挂载对', gs[2].mappings[0] === '/x → /apex');
  ck('模块组副标题为空(组名即模块名)', gs[0].mappings.length === 0);

  // --- 大配置分块写入与中途失败清理 ---
  global.__execResult = { errno: 0, stdout: '', stderr: '' };
  captured.length = 0;
  await writeConf(big);
  ck('大配置使用多条桥接命令', captured.length > 2);
  ck('每条桥接命令低于 Linux 单参数上限', captured.every(c => c.length < 120000));
  global.__execResults = [
    { errno: 0, stdout: '', stderr: '' },
    { errno: 1, stdout: '', stderr: 'injected failure' },
    { errno: 0, stdout: '', stderr: '' },
    { errno: 0, stdout: '', stderr: '' },
  ];
  captured.length = 0;
  let writeFailed = false;
  try { await writeConf(big); } catch (e) { writeFailed = true; }
  global.__execResults = null;
  ck('分块写入中途失败会抛错', writeFailed);
  ck('分块写入失败不执行最终 mv', !captured.some(c => c.startsWith('mv -f ')));

  // --- 演示模式空字符串不被默认值替换 ---
  const store = new Map();
  global.localStorage = {
    getItem: k => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => store.set(k, String(v)),
    removeItem: k => store.delete(k),
  };
  store.set('meta-bindmount-demo-conf', '');
  ck('演示模式空配置原样返回', (await readConf()) === '');
  localStorage.removeItem('meta-bindmount-demo-conf');

  console.log(`RESULT: ${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})();
