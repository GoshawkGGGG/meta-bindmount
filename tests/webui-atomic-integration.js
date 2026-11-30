const fs = require('fs');
const os = require('os');
const path = require('path');
const vm = require('vm');
const cp = require('child_process');
const projectRoot = process.env.PROJECT_ROOT || path.resolve(__dirname, '..');
const src = fs.readFileSync(path.join(projectRoot, 'webroot/app.js'), 'utf8');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'meta-bindmount-atomic-it-'));
(async () => {
  try {
    const target = path.join(dir, 'mount_pairs.conf');
    const context = {
      console, ksu: { exec() {}, toast() {} }, TextEncoder, TextDecoder, Uint8Array, btoa, atob,
      setTimeout, clearTimeout,
      execFile: cp.execFile,
    };
    vm.createContext(context);
    const chunk = src.slice(0, src.indexOf('/* ============ UI 层 ============ */'));
    vm.runInContext(chunk, context);
    vm.runInContext(`
sh = function(cmd) {
  return new Promise(resolve => {
    execFile('/bin/sh', ['-c', cmd], (error, stdout, stderr) => {
      resolve({ errno: error ? (error.code || 1) : 0, stdout, stderr });
    });
  });
};
`, context);
    let text = '';
    while (Buffer.byteLength(text, 'utf8') < 200000) text += '中文🙂 /data/adb/modules/demo/source-A:/apex/demo # 注释\n';
    await context.writeFileAtomic(target, text);
    const exact = fs.readFileSync(target, 'utf8') === text;
    const leftovers = fs.readdirSync(dir).filter(x => x.includes('.tmp.'));
    await context.writeFileAtomic(target, '');
    const empty = fs.readFileSync(target, 'utf8') === '';
    console.log(JSON.stringify({ bytes: Buffer.byteLength(text), exact, empty, leftovers }));
    if (!exact || !empty || leftovers.length) process.exitCode = 1;
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
})().catch(e => { console.error(e); process.exitCode = 1; });
