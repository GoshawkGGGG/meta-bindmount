const fs = require('fs');
const cp = require('child_process');
const os = require('os');
const path = require('path');
const projectRoot = process.env.PROJECT_ROOT || path.resolve(__dirname, '..');
const app = fs.readFileSync(path.join(projectRoot, 'webroot/app.js'), 'utf8');
const engine = fs.readFileSync(path.join(projectRoot, 'metamount.sh'), 'utf8');
const jsFn = app.match(/function parseEngineConf\(text\) \{[\s\S]*?\n\}/)[0];
eval(jsFn);
const block = engine.match(/load_engine_conf\(\) \{[\s\S]*?\n\}\nload_engine_conf/)[0];
const cases = [
  '', 'empty_file_whiteout=1\n', 'empty_file_whiteout=true\n',
  'empty_file_whiteout=TRUE\n', 'empty_file_whiteout=Yes\n', 'empty_file_whiteout=ON\n',
  ' empty_file_whiteout = "TRUE" # comment\n',
  "empty_file_whiteout='yes'\n", 'empty_file_whiteout=off\n',
  'empty_file_whiteout=0\nempty_file_whiteout=ON\n',
  'empty_file_whiteout=1\nempty_file_whiteout=invalid\n',
  'other_key=2\nempty_file_whiteout = "1"', // 无末尾换行
  'empty_file_whiteout=0\n', 'empty_file_whiteout=maybe\n',
  'overlayfs_fallback=1\n', 'overlayfs_fallback=true\n',
  ' overlayfs_fallback = "on" # c\n', 'overlayfs_fallback=0\noverlayfs_fallback=ON\n',
  'max_group_copy_kb=1024\n', ' max_group_copy_kb = "2048" # c\n',
  'max_group_copy_kb=abc\nmax_group_copy_kb=64\n',
  'max_group_copy_kb=\n', 'max_group_copy_kb=08\n',
  'max_group_copy_kb=1024\nmax_group_copy_kb=bad\n',
  'empty_file_whiteout=1\noverlayfs_fallback=on\nmax_group_copy_kb=512\nother=2\n',
];
const shells = [{ label: 'sh', command: 'sh', prefix: [] }];
const busybox = process.env.BUSYBOX;
let busyboxExecutable = false;
if (busybox) {
  try {
    fs.accessSync(busybox, fs.constants.X_OK);
    busyboxExecutable = fs.statSync(busybox).isFile();
  } catch (_) {}
}
if (busyboxExecutable) {
  shells.push({ label: `${busybox} sh`, command: busybox, prefix: ['sh'] });
} else {
  console.log(`SKIP: BusyBox crosscheck (${busybox ? 'BUSYBOX is not an executable file' : 'BUSYBOX not set'}); running sh only`);
}
let pass = 0, fail = 0;
for (const [i, text] of cases.entries()) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'engine-conf-'));
  try {
    fs.writeFileSync(path.join(dir, 'engine.conf'), text);
    const p = parseEngineConf(text);
    const expected = `${p.emptyFileWhiteout ? 1 : 0} ${p.overlayfsFallback ? 1 : 0} ${p.maxGroupCopyKb == null ? '' : p.maxGroupCopyKb}`;
    for (const shell of shells) {
      const out = cp.execFileSync(shell.command, [...shell.prefix, '-c',
        `MODDIR="$1"\n${block}\nprintf '%s %s %s' "$EMPTY_FILE_WHITEOUT" "$OVERLAYFS_FALLBACK" "$MAX_GROUP_COPY_KB_CONF"`,
        'sh', dir], { encoding: 'utf8' });
      if (out === expected) pass++;
      else { fail++; console.log('FAIL', { i, shell: shell.label, expected, actual: out, text }); }
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}
console.log(`RESULT: ${pass} passed, ${fail} failed; BusyBox ${busyboxExecutable ? 'included' : 'skipped'}`);
process.exit(fail ? 1 : 0);
