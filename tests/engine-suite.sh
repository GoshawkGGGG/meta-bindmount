#!/bin/sh
# 引擎核心行为测试；由 run-all.sh 指定 dash 或可选 BusyBox 执行。
SCRIPT_DIR=$(CDPATH='' cd -- "$(dirname -- "$0")" && pwd) || exit 1
M=$(CDPATH='' cd -- "$SCRIPT_DIR/.." && pwd) || exit 1
TEST_SHELL=${TEST_SHELL:-sh}
TEST_SHELL_BUSYBOX=${TEST_SHELL_BUSYBOX:-0}
B=$(mktemp -d "${TMPDIR:-/tmp}/engine-suite.XXXXXX") || exit 1
cleanup() { rm -rf "$B"; }
trap cleanup EXIT
trap 'exit 1' HUP INT TERM
pass=0; fail=0
ck() { if [ "$2" = "1" ]; then pass=$((pass+1)); else fail=$((fail+1)); echo "FAIL: $1"; fi; }
mk() { # $1=dir $2=mock(none|markers)
  T=$1; mkdir -p "$T/mod" "$T/tmp" "$T/modules"
  python3 - "$M/metamount.sh" "$T/mod/metamount.sh" "$2" <<'PY'
import sys,re
src,dst,mode=sys.argv[1:]
s=open(src, encoding='utf-8').read()
s=s.replace('mount -t tmpfs "$MOUNT_SOURCE"','mock_mount -t tmpfs "$MOUNT_SOURCE"').replace('mount -o bind','mock_mount -o bind')
s=s.replace('trap cleanup EXIT HUP INT TERM','# trap disabled: keep staged dirs for inspection')
s=s.replace('trap cleanup EXIT','# trap disabled: keep staged dirs for inspection')
s=s.replace("trap 'cleanup; exit 1' HUP INT TERM",'# signal trap disabled: keep staged dirs for inspection')
if mode=='markers':
    s=re.sub(r'is_whiteout\(\) \{.*?\n\}', '''is_whiteout() {
    [ -L "$1" ] && return 1
    [ -d "$1" ] && return 1
    [ -f "$1" ] || return 1
    head -c 16 "$1" 2>/dev/null | grep -q WHITEOUT_MARKER
}''',s,flags=re.S)
    s=re.sub(r'is_opaque_dir\(\) \{.*?\n\}', '''is_opaque_dir() {
    [ -L "$1" ] && return 1
    [ -d "$1" ] || return 1
    [ -f "$1/.opaque_marker" ]
}''',s,flags=re.S)
s=s.replace('#!/system/bin/sh','#!/system/bin/sh\nmock_mount() { return 0; }',1)
open(dst,'w',encoding='utf-8').write(s)
PY
}
run() {
  if [ "$TEST_SHELL_BUSYBOX" = 1 ]; then
    TMP_BASE=$1/tmp MODULES_DIR=$1/modules "$TEST_SHELL" sh "$1/mod/metamount.sh" >/dev/null 2>&1
  else
    TMP_BASE=$1/tmp MODULES_DIR=$1/modules "$TEST_SHELL" "$1/mod/metamount.sh" >/dev/null 2>&1
  fi
}
WH() { printf 'WHITEOUT_MARKER\n' > "$1"; }

# ---- W 根: 目录删除 + 深层条目吸收 ----
T=$B/w; mk "$T" markers; mkdir -p "$T/a" "$T/b/app/deep" "$T/tgt/app"
printf '%s\n' "$T/a:$T/tgt" "$T/b:$T/tgt" > "$T/mod/mount_pairs.conf"
WH "$T/a/app"                                   # 删除目录 tgt/app
echo NEW > "$T/b/app/new.txt"; echo REP > "$T/b/app/existing.txt"; echo DEEP > "$T/b/app/deep/added.txt"
echo OLD > "$T/tgt/app/existing.txt"; echo DEL > "$T/tgt/app/del.txt"
WH "$T/b/app/del.txt"                            # 删除文件 tgt/app/del.txt
run "$T"; FB=$(ls -d "$T"/tmp/magisk_fb_stage_* 2>/dev/null | head -1); D="$FB/d_1"
ck "W: staged 目录已构造" "$([ -d "$D" ] && echo 1)"
ck "W: 吸收新增文件" "$([ "$(cat "$D/new.txt" 2>/dev/null)" = NEW ] && echo 1)"
ck "W: 吸收深层新增" "$([ "$(cat "$D/deep/added.txt" 2>/dev/null)" = DEEP ] && echo 1)"
ck "W: 吸收替换已有文件" "$([ "$(cat "$D/existing.txt" 2>/dev/null)" = REP ] && echo 1)"
ck "W: 吸收 whiteout 文件(原文件消失)" "$([ ! -e "$D/del.txt" ] && echo 1)"
ck "W: 每路径仅一条状态" "$([ "$(grep -c "|$T/tgt/app/new.txt|" "$T/mod/mount_status.txt")" = 1 ] && echo 1)"

# ---- W + E 开关: 文件删除显示为空文件 ----
T=$B/we; mk "$T" markers; mkdir -p "$T/a" "$T/b/app" "$T/tgt/app"
printf '%s\n' "$T/a:$T/tgt" "$T/b:$T/tgt" > "$T/mod/mount_pairs.conf"
echo 'empty_file_whiteout=1' > "$T/mod/engine.conf"
WH "$T/a/app"; echo DEL > "$T/tgt/app/del.txt"; WH "$T/b/app/del.txt"
run "$T"; FB=$(ls -d "$T"/tmp/magisk_fb_stage_* 2>/dev/null | head -1); D="$FB/d_1"
ck "W+E: 吸收生成 0 字节文件" "$([ -f "$D/del.txt" ] && [ ! -s "$D/del.txt" ] && echo 1)"

# ---- O 根: opaque 整树 + 异源替换吸收 ----
T=$B/o; mk "$T" markers; mkdir -p "$T/a/opq" "$T/b/opq" "$T/tgt/opq"
printf '%s\n' "$T/a:$T/tgt" "$T/b:$T/tgt" > "$T/mod/mount_pairs.conf"
touch "$T/a/opq/.opaque_marker"; echo BASE > "$T/a/opq/base.txt"
echo REP > "$T/b/opq/replace.txt"; echo OLD > "$T/tgt/opq/old.txt"; echo ORIG > "$T/tgt/opq/replace.txt"
run "$T"; FB=$(ls -d "$T"/tmp/magisk_fb_stage_* 2>/dev/null | head -1); D="$FB/d_1"
ck "O: 模块内容进入 staged" "$([ "$(cat "$D/base.txt" 2>/dev/null)" = BASE ] && echo 1)"
ck "O: 原目标内容被遮蔽" "$([ ! -e "$D/old.txt" ] && echo 1)"
ck "O: 异源替换被吸收" "$([ "$(cat "$D/replace.txt" 2>/dev/null)" = REP ] && echo 1)"

# ---- 取消传播: W 根与同桶独立新增冲突 → 回退组语义 ----
T=$B/cancel; mk "$T" markers; mkdir -p "$T/a" "$T/b/app" "$T/tgt/app"
printf '%s\n' "$T/a:$T/tgt" "$T/b:$T/tgt" > "$T/mod/mount_pairs.conf"
WH "$T/a/app"; echo NEWFILE > "$T/b/newfile.txt"; echo ADD > "$T/b/app/add.txt"; echo OLD > "$T/tgt/app/old.txt"
run "$T"; D=$(ls -d "$T"/tmp/magisk_bind_mount_*tgt_1_* 2>/dev/null | head -1); D2=$(ls -d "$T"/tmp/magisk_bind_mount_*tgt_app_* 2>/dev/null | head -1)
ck "取消: 根桶走组视图" "$([ -f "$D/newfile.txt" ] && echo 1)"
ck "取消: W 语义在组视图内生效(原目录内容清除)" "$([ ! -e "$D/app/old.txt" ] && echo 1)"
ck "取消: 深层条目由子桶叠加保留" "$([ "$(cat "$D2/add.txt" 2>/dev/null)" = ADD ] && echo 1)"

# ---- F 纯替换: DEFER staged ----
T=$B/f; mk "$T" markers; mkdir -p "$T/src" "$T/tgt"
echo "$T/src:$T/tgt" > "$T/mod/mount_pairs.conf"
echo NEW > "$T/src/f"; echo OLD > "$T/tgt/f"; run "$T"
FB=$(ls -d "$T"/tmp/magisk_fb_stage_* 2>/dev/null | head -1)
ck "F: staged 内容为新文件" "$([ "$(cat "$FB/f_1" 2>/dev/null)" = NEW ] && echo 1)"
ck "F: 状态 ok" "$(grep -q "|$T/tgt/f|ok|" "$T/mod/mount_status.txt" && echo 1)"

# ---- 链接: 替换已有目标必须保留 symlink ----
T=$B/link; mk "$T" markers; mkdir -p "$T/src" "$T/tgt"
echo "$T/src:$T/tgt" > "$T/mod/mount_pairs.conf"
echo REAL > "$T/src/real"; ln -s real "$T/src/link"; echo OLD > "$T/tgt/link"
run "$T"; D=$(ls -d "$T"/tmp/magisk_bind_mount_* 2>/dev/null | head -1)
ck "链接: 组视图保留 symlink" "$([ -L "$D/link" ] && [ "$(readlink "$D/link")" = real ] && echo 1)"

# ---- 新增目录树: 模块自带目录在目标侧缺失 ----
T=$B/newtree; mk "$T" markers; mkdir -p "$T/src/newdir/deep" "$T/tgt"
echo "$T/src:$T/tgt" > "$T/mod/mount_pairs.conf"
echo NEW > "$T/src/newdir/deep/file.txt"; mkdir -p "$T/src/emptydir"
run "$T"; D=$(ls -d "$T"/tmp/magisk_bind_mount_* 2>/dev/null | head -1)
ck "新增目录树: 深层文件构造" "$([ "$(cat "$D/newdir/deep/file.txt" 2>/dev/null)" = NEW ] && echo 1)"
ck "新增目录树: 空目录构造" "$([ -d "$D/emptydir" ] && echo 1)"

# ---- 特殊字符父目录 ----
T=$B/special; mk "$T" markers; mkdir -p "$T/src/.dot/star*dir/br[ak]et" "$T/tgt"
echo "$T/src:$T/tgt" > "$T/mod/mount_pairs.conf"
echo SP > "$T/src/.dot/star*dir/br[ak]et/f.txt"
run "$T"; D=$(ls -d "$T"/tmp/magisk_bind_mount_* 2>/dev/null | head -1)
ck "特殊字符父目录: 条目构造" "$([ "$(cat "$D/.dot/star*dir/br[ak]et/f.txt" 2>/dev/null)" = SP ] && echo 1)"

# ---- 点路径段拒绝 ----
T=$B/dots; mk "$T" none; mkdir -p "$T/src" "$T/tgt"
echo "$T/src:$T/tgt/../escape" > "$T/mod/mount_pairs.conf"; echo X > "$T/src/f"
run "$T"
ck "点路径段配置被拒" "$(grep -q '本次开机无挂载条目' "$T/mod/mount_status.txt" && echo 1)"

# ---- 同源多目标: 仅首个生效 ----
T=$B/dup; mk "$T" none; mkdir -p "$T/src" "$T/t1" "$T/t2"
printf '%s\n' "$T/src:$T/t1" "$T/src:$T/t2" > "$T/mod/mount_pairs.conf"
echo X > "$T/src/f"; echo old1 > "$T/t1/f"; echo old2 > "$T/t2/f"
run "$T"
ck "同源去重: 仅首对生效" "$(grep -q "|$T/t1/f|" "$T/mod/mount_status.txt" && ! grep -q "|$T/t2/f|" "$T/mod/mount_status.txt" && echo 1)"

echo "RESULT: $pass passed, $fail failed"
[ "$fail" = 0 ]
