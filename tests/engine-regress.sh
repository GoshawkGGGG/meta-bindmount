#!/bin/sh
# 引擎回归测试; 由 run-all.sh 指定 sh 或可选 BusyBox 执行被测引擎。
SCRIPT_DIR=$(CDPATH='' cd -P "$(dirname "$0")" && pwd) || exit 1
M=$(CDPATH='' cd -P "$SCRIPT_DIR/.." && pwd) || exit 1
TEST_SHELL=${TEST_SHELL:-sh}
B=$(mktemp -d "${TMPDIR:-/tmp}/engine-regress.XXXXXX") || exit 1
cleanup() { rm -rf "$B"; }
trap cleanup EXIT
trap 'exit 1' HUP INT TERM
pass=0; fail=0
ck() { if [ "$2" = "1" ]; then pass=$((pass+1)); else fail=$((fail+1)); echo "FAIL: $1"; fi; }
mk() { T=$1; mkdir -p "$T/mod" "$T/tmp" "$T/modules"
  python3 - "$M/metamount.sh" "$T/mod/metamount.sh" "$2" <<'PY'
import sys,re
src,dst,mode=sys.argv[1:]
s=open(src, encoding='utf-8').read()
s=s.replace('mount -t tmpfs "$MOUNT_SOURCE"','mock_mount -t tmpfs "$MOUNT_SOURCE"').replace('mount -o bind','mock_mount -o bind')
s=s.replace('mount -t overlay -o','mock_ovl -t overlay -o')
if mode!='trapkeep':
    s=s.replace('trap cleanup EXIT','# trap off').replace("trap 'cleanup; exit 1' HUP INT TERM",'# trap off')
if mode in ('markers','bindfail','orootcpfail','rootonly','s_empty','rawcopy','stagefail'):
    s=re.sub(r'is_whiteout\(\) \{.*?\n\}','''is_whiteout() {
    [ -L "$1" ] && return 1
    [ -d "$1" ] && return 1
    [ -f "$1" ] || return 1
    head -c 16 "$1" 2>/dev/null | grep -q WHITEOUT_MARKER
}''',s,flags=re.S)
    s=re.sub(r'is_opaque_dir\(\) \{.*?\n\}','''is_opaque_dir() {
    [ -L "$1" ] && return 1
    [ -d "$1" ] || return 1
    [ -f "$1/.opaque_marker" ]
}''',s,flags=re.S)
if mode=='stagingfail':
    s=s.replace('cp -a "$parent_dir"/. "$TEMP_DIR"','false')        # 组: 原内容复制失败
    s=s.replace('cp -a "$file"/. "$fb_staged"','false')             # W/O: 模块内容复制失败
    s=s.replace('cp -a "$abs_file" "$abs_dst"','false')             # 吸收条目复制失败
if mode=='stagefail':
    s=s.replace('mock_mount -t tmpfs "$MOUNT_SOURCE" "$FB_STAGE"','false')
if mode=='orootcpfail':
    s=s.replace('cp -a "$file"/. "$fb_staged"','false')             # 仅 O 根自身复制失败, 吸收条目不失败
if mode=='fcpfail':
    s=s.replace('cp -a "$file" "$fb_staged"','{ printf PARTIAL > "$fb_staged"; false; }')

if mode=='ovlstage':
    s=s.replace('cp -a "$ofile" "$oup" 2>/dev/null || ovl_failed=1','ovl_failed=1')  # upper 构造失败(保留失败标志)
if mode=='bindfail':
    s=s.replace('mock_mount -o bind "$TEMP_DIR" "$parent_dir"','false')  # 组 bind 失败
    s=s.replace('mock_mount -o bind "$fb_staged" "$target"','false')      # DEFER bind 失败
mock_ovl_def = "mock_ovl() { return 1; }"  # 默认恒失败: 探测失败→组桶走 tmpfs 整树副本(旧行为)
if mode=='ovlfail':
    mock_ovl_def = 'mock_ovl() { case "$*" in *ovl_probe_lower*) return 0;; *) return 1;; esac; }'  # 探测成功+组挂载失败
if mode=='ovlstage':
    mock_ovl_def = "mock_ovl() { return 0; }"  # 探测+组挂载均成功(构造失败由 cp 注入)
s=s.replace('#!/system/bin/sh','#!/system/bin/sh\nmock_mount() { return 0; }\n' + mock_ovl_def,1)
open(dst,'w',encoding='utf-8').write(s)
PY
}
# TEST_SHELL 可为 "sh" 或 "busybox 路径 sh"(含空格, 不加引号按词拆分)
run() { TMP_BASE=$1/tmp MODULES_DIR=$1/modules $TEST_SHELL "$1/mod/metamount.sh" >/dev/null 2>&1; }
WH() { printf 'WHITEOUT_MARKER\n' > "$1"; }

# ---- R-A: 早模块的文件不得被后模块的目录 whiteout 带回 ----
T=$B/order; mk "$T" markers; mkdir -p "$T/mA/dir" "$T/mB" "$T/tgt/dir"
printf '%s\n' "$T/mA:$T/tgt" "$T/mB:$T/tgt" > "$T/mod/mount_pairs.conf"
echo EARLIER > "$T/mA/dir/a.txt"          # 模块 A(先) 提供 /dir/a.txt
WH "$T/mB/dir"                            # 模块 B(后) 删除目录 /dir
run "$T"; FB=$(ls -d "$T"/tmp/magisk_fb_stage_* 2>/dev/null | head -1); D="$FB/d_1"
ck "R-A 后模块 W 根: 早模块文件不再出现" "$([ ! -e "$D/a.txt" ] && echo 1)"
ck "R-A 后模块 W 根: 目录仍为空目录" "$([ -d "$D" ] && echo 1)"

# ---- R-B: 后模块的文件仍应出现在 W 根视图内 ----
T=$B/order2; mk "$T" markers; mkdir -p "$T/mA" "$T/mB/dir" "$T/tgt/dir"
printf '%s\n' "$T/mA:$T/tgt" "$T/mB:$T/tgt" > "$T/mod/mount_pairs.conf"
WH "$T/mA/dir"                            # 模块 A(先) 删除目录 /dir
echo LATER > "$T/mB/dir/b.txt"            # 模块 B(后) 在 /dir 下提供文件
run "$T"; FB=$(ls -d "$T"/tmp/magisk_fb_stage_* 2>/dev/null | head -1); D="$FB/d_1"
ck "R-B 后模块文件在 W 根视图中保留" "$([ "$(cat "$D/b.txt" 2>/dev/null)" = LATER ] && echo 1)"

# ---- R-C: 嵌套根之后, 外层根的直属条目仍要生效 ----
T=$B/nested; mk "$T" markers; mkdir -p "$T/mA" "$T/mB/app" "$T/mC/app" "$T/tgt/app/sub"
printf '%s\n' "$T/mA:$T/tgt" "$T/mB:$T/tgt" "$T/mC:$T/tgt" > "$T/mod/mount_pairs.conf"
WH "$T/mA/app"                            # A 删除 /app
WH "$T/mB/app/sub"                        # B 删除嵌套 /app/sub
echo OUTER > "$T/mC/app/outer.txt"        # C 提供 /app/outer.txt (后于两个根)
run "$T"; FB=$(ls -d "$T"/tmp/magisk_fb_stage_* 2>/dev/null | head -1)
D=$(ls -d "$T"/tmp/magisk_fb_stage_*/d_* 2>/dev/null | head -1)
ck "R-C 嵌套根后外层条目仍生效" "$([ -n "$D" ] && [ "$(cat "$D/outer.txt" 2>/dev/null)" = OUTER ] && echo 1)"

# ---- R-D: bind 失败必须记 fail ----
T=$B/fail; mk "$T" bindfail; mkdir -p "$T/src" "$T/tgt"
echo "$T/src:$T/tgt" > "$T/mod/mount_pairs.conf"
echo NEW > "$T/src/f"; echo OLD > "$T/tgt/f"
run "$T"
ck "R-D bind 失败记录为 fail" "$(grep -q "|$T/tgt/f|fail|" "$T/mod/mount_status.txt" && echo 1)"
ck "R-D bind 失败不得记 ok" "$(grep -q "|$T/tgt/f|ok|" "$T/mod/mount_status.txt" && echo 0 || echo 1)"

# ---- R-E: MODULES_DIR 带尾斜杠时模块条目仍归 m 组 ----
T=$B/moddir; mk "$T" none; mkdir -p "$T/modules/mod1/system/etc" "$T/tgt"
echo "id=mod1" > "$T/modules/mod1/module.prop"
echo c > "$T/modules/mod1/system/etc/c.conf"
TMP_BASE=$T/tmp MODULES_DIR="$T/modules/" $TEST_SHELL "$T/mod/metamount.sh" >/dev/null 2>&1
ck "R-E 尾斜杠 MODULES_DIR 仍归模块组" "$(grep -q '^m|mod1|' "$T/mod/mount_status.txt" && echo 1)"

# ---- R-F: 组 bind 失败必须记 fail(真正的 F-1 验证: G 型条目走组路径) ----
T=$B/groupfail; mk "$T" bindfail; mkdir -p "$T/src" "$T/tgt"
echo "$T/src:$T/tgt" > "$T/mod/mount_pairs.conf"
echo NEW > "$T/src/newfile.txt"      # 目标不存在 → G → 组桶 → 组 bind 被替换为 false
run "$T"
ck "R-F 组 bind 失败记 fail" "$(grep -q "|$T/tgt/newfile.txt|fail|group bind failed" "$T/mod/mount_status.txt" && echo 1)"
ck "R-F 组 bind 失败不得记 ok" "$(grep -q "|$T/tgt/newfile.txt|ok|" "$T/mod/mount_status.txt" && echo 0 || echo 1)"

# ---- R-G: W/O bind 失败必须记 fail(根与吸收条目) ----
T=$B/wofail; mk "$T" bindfail; mkdir -p "$T/a" "$T/b/app" "$T/tgt/app"
printf '%s\n' "$T/a:$T/tgt" "$T/b:$T/tgt" > "$T/mod/mount_pairs.conf"
WH "$T/a/app"                     # W 根: 删除 /app (目标目录存在)
echo X > "$T/b/app/x.txt"         # 被吸收条目
echo OLD > "$T/tgt/app/old.txt"
run "$T"
ck "R-G W 根 bind 失败记 fail" "$(grep -q "|$T/tgt/app|fail|dir bind failed" "$T/mod/mount_status.txt" && echo 1)"
ck "R-G 吸收条目 bind 失败记 fail" "$(grep -q "|$T/tgt/app/x.txt|fail|dir bind failed" "$T/mod/mount_status.txt" && echo 1)"

# ---- R-H: 组 staged 构造失败 -> 不 bind, 整组记 fail ----
T=$B/stagefail; mk "$T" stagingfail; mkdir -p "$T/src" "$T/tgt"
echo "$T/src:$T/tgt" > "$T/mod/mount_pairs.conf"
echo NEW > "$T/src/newfile.txt"; echo OLD > "$T/tgt/old.txt"
run "$T"
ck "R-H staged 失败记 fail" "$(grep -q "|$T/tgt/newfile.txt|fail|staging failed" "$T/mod/mount_status.txt" && echo 1)"
ck "R-H staged 失败不得记 ok" "$(grep -q "|$T/tgt/newfile.txt|ok|" "$T/mod/mount_status.txt" && echo 0 || echo 1)"
ck "R-H 失败后目标原内容未被遮蔽" "$([ "$(cat "$T/tgt/old.txt" 2>/dev/null)" = OLD ] && echo 1)"
ck "R-H 失败后未挂上 staged 视图" "$([ ! -e "$T/tgt/newfile.txt" ] && echo 1)"

# ---- R-I: W/O staged 构造失败 -> 不 bind, 根与吸收条目记 fail ----
T=$B/stagefail2; mk "$T" stagingfail; mkdir -p "$T/a" "$T/b/app" "$T/tgt/app"
printf '%s\n' "$T/a:$T/tgt" "$T/b:$T/tgt" > "$T/mod/mount_pairs.conf"
WH "$T/a/app"; echo X > "$T/b/app/x.txt"; echo OLD > "$T/tgt/app/old.txt"
run "$T"
ck "R-I W/O staged 失败记 fail" "$(grep -q "|$T/tgt/app|fail|staging failed" "$T/mod/mount_status.txt" && echo 1)"
ck "R-I 吸收条目随根记 fail" "$(grep -q "|$T/tgt/app/x.txt|fail|staging failed" "$T/mod/mount_status.txt" && echo 1)"
ck "R-I 失败后目标原内容未被遮蔽" "$([ "$(cat "$T/tgt/app/old.txt" 2>/dev/null)" = OLD ] && echo 1)"

# ---- R-J: 祖先目录超过上限 -> 不复制不 bind, 如实记失败 ----
T=$B/toobig; mk "$T" none; mkdir -p "$T/src" "$T/tgt"
echo "$T/src:$T/tgt" > "$T/mod/mount_pairs.conf"
echo NEW > "$T/src/newfile.txt"; echo OLD > "$T/tgt/old.txt"
# 造一个超过 1KB 的祖先(上限用环境变量压到 1KB 便于测试)
dd if=/dev/zero of="$T/tgt/big.bin" bs=1024 count=8 2>/dev/null
MAX_GROUP_COPY_KB=1 TMP_BASE=$T/tmp MODULES_DIR=$T/modules $TEST_SHELL "$T/mod/metamount.sh" >/dev/null 2>&1
ck "R-J 祖先过大记 fail" "$(grep -q "|$T/tgt/newfile.txt|fail|ancestor too large" "$T/mod/mount_status.txt" && echo 1)"
ck "R-J 祖先过大不得记 ok" "$(grep -q "|$T/tgt/newfile.txt|ok|" "$T/mod/mount_status.txt" && echo 0 || echo 1)"
ck "R-J 祖先过大时目标原内容未被遮蔽" "$([ "$(cat "$T/tgt/old.txt" 2>/dev/null)" = OLD ] && echo 1)"

# ---- R-K: O 根自身复制失败不得被随后的清零覆盖 ----
T=$B/orootfail; mk "$T" orootcpfail; mkdir -p "$T/src/app" "$T/tgt/app"
echo "$T/src:$T/tgt" > "$T/mod/mount_pairs.conf"
: > "$T/src/app/.opaque_marker"; echo ROOT > "$T/src/app/root.txt"
run "$T"; D=$(ls -d "$T"/tmp/magisk_fb_stage_*/d_* 2>/dev/null | head -1)
ck "R-K O 根复制失败记 fail" "$(grep -q "|$T/tgt/app|fail|staging failed" "$T/mod/mount_status.txt" && echo 1)"
ck "R-K O 根复制失败不得记 ok" "$(grep -q "|$T/tgt/app|ok|" "$T/mod/mount_status.txt" && echo 0 || echo 1)"

# ---- R-L: F 型复制部分失败后不得 bind 并记 ok ----
T=$B/fpartial; mk "$T" fcpfail; mkdir -p "$T/src" "$T/tgt"
echo "$T/src:$T/tgt" > "$T/mod/mount_pairs.conf"
echo NEW > "$T/src/f"; echo OLD > "$T/tgt/f"
run "$T"
ck "R-L F 复制失败记 fail" "$(grep -q "|$T/tgt/f|fail|staging failed" "$T/mod/mount_status.txt" && echo 1)"
ck "R-L F 复制失败不得记 ok" "$(grep -q "|$T/tgt/f|ok|" "$T/mod/mount_status.txt" && echo 0 || echo 1)"

# ---- R-M: 后模块 S 型空目录应保留在先前 W 根下 ----
T=$B/sempty; mk "$T" s_empty; mkdir -p "$T/mA" "$T/mB/app/existing" "$T/tgt/app/existing"
printf '%s\n' "$T/mA:$T/tgt" "$T/mB:$T/tgt" > "$T/mod/mount_pairs.conf"
WH "$T/mA/app"
run "$T"; D=$(ls -d "$T"/tmp/magisk_fb_stage_*/d_* 2>/dev/null | head -1)
ck "R-M 后模块空目录在 W 根下存在" "$([ -n "$D" ] && [ -d "$D/existing" ] && echo 1)"

# ---- R-N: O/G 整树复制不得带入收集阶段排除的 | 文件 ----
T=$B/raw_o; mk "$T" rawcopy; mkdir -p "$T/src/app" "$T/tgt/app"
echo "$T/src:$T/tgt" > "$T/mod/mount_pairs.conf"
: > "$T/src/app/.opaque_marker"; echo BAD > "$T/src/app/bad|name"
run "$T"; D=$(ls -d "$T"/tmp/magisk_fb_stage_*/d_* 2>/dev/null | head -1)
ck "R-N O 根不含被排除的 | 文件" "$([ -n "$D" ] && [ ! -e "$D/bad|name" ] && echo 1)"

T=$B/raw_g; mk "$T" none; mkdir -p "$T/src/newdir" "$T/tgt"
echo "$T/src:$T/tgt" > "$T/mod/mount_pairs.conf"
echo BAD > "$T/src/newdir/bad|name"
run "$T"; G=$(ls -d "$T"/tmp/magisk_bind_mount_* 2>/dev/null | head -1)
ck "R-N G 新目录不含被排除的 | 文件" "$([ -n "$G" ] && [ ! -e "$G/newdir/bad|name" ] && echo 1)"

# ---- R-O: 外层 O 目录不得复制嵌套挂载对的内容 ----
T=$B/raw_nested; mk "$T" rawcopy; mkdir -p "$T/outer/app/inner" "$T/elsewhere" "$T/tgt/app"
printf '%s\n' "$T/outer:$T/tgt" "$T/outer/app/inner:$T/elsewhere" > "$T/mod/mount_pairs.conf"
: > "$T/outer/app/.opaque_marker"; echo INNER > "$T/outer/app/inner/secret"
run "$T"; D=$(ls -d "$T"/tmp/magisk_fb_stage_*/d_* 2>/dev/null | head -1)
ck "R-O 外层 O 副本不含嵌套对内容" "$([ -n "$D" ] && [ ! -e "$D/inner/secret" ] && echo 1)"

# ---- R-P: 合法非 whiteout 字符设备不得在 O 副本中被误删 ----
T=$B/raw_char; mk "$T" rawcopy; mkdir -p "$T/src/app" "$T/tgt/app"
echo "$T/src:$T/tgt" > "$T/mod/mount_pairs.conf"
: > "$T/src/app/.opaque_marker"; mknod "$T/src/app/null" c 1 3
run "$T"; D=$(ls -d "$T"/tmp/magisk_fb_stage_*/d_* 2>/dev/null | head -1)
ck "R-P 合法字符设备保留" "$([ -n "$D" ] && [ -c "$D/null" ] && echo 1)"

# ---- R-Q: FB_STAGE tmpfs 失败时根与吸收闭包都记失败 ----
T=$B/stagetmpfs; mk "$T" stagefail; mkdir -p "$T/a" "$T/b/app" "$T/tgt/app"
printf '%s\n' "$T/a:$T/tgt" "$T/b:$T/tgt" > "$T/mod/mount_pairs.conf"
WH "$T/a/app"; echo X > "$T/b/app/x.txt"
run "$T"
ck "R-Q 根记录 stage tmpfs 失败" "$(grep -q "|$T/tgt/app|fail|stage tmpfs mount failed" "$T/mod/mount_status.txt" && echo 1)"
ck "R-Q 吸收条目记录 stage tmpfs 失败" "$(grep -q "|$T/tgt/app/x.txt|fail|stage tmpfs mount failed" "$T/mod/mount_status.txt" && echo 1)"

# ---- R-R: engine.conf 与 WebUI 统一解析大写/空白/引号 ----
T=$B/engineconf; mk "$T" markers; mkdir -p "$T/src" "$T/tgt"
echo "$T/src:$T/tgt" > "$T/mod/mount_pairs.conf"
printf '%s\n' 'empty_file_whiteout = "TRUE" # last wins' > "$T/mod/engine.conf"
WH "$T/src/f"; echo OLD > "$T/tgt/f"
run "$T"; F=$(ls "$T"/tmp/magisk_fb_stage_*/f_* 2>/dev/null | head -1)
ck "R-R 宽松布尔值按 E 型空文件处理" "$([ -n "$F" ] && [ -f "$F" ] && [ ! -s "$F" ] && echo 1)"

# ---- R-S: 保留 trap 正常退出后无临时文件残留 ----
T=$B/cleanup; mk "$T" trapkeep; mkdir -p "$T/src1" "$T/tgt1" "$T/src2" "$T/tgt2"
printf '%s\n' "$T/src1:$T/tgt1" "$T/src2:$T/tgt2" > "$T/mod/mount_pairs.conf"
echo NEW > "$T/src1/new"; echo NEW > "$T/src2/f"; echo OLD > "$T/tgt2/f"
run "$T"
left=$(find "$T/tmp" -name 'magisk_*' -print 2>/dev/null)
ck "R-S 正常退出无 magisk 临时残留" "$([ -z "$left" ] && echo 1)"

# ---- R-T: 早于外根的中间 W/O 根不得吞掉更晚后代 ----
T=$B/nested_order; mk "$T" rawcopy; mkdir -p "$T/src0/null/b" "$T/src1" "$T/src2/null/b" "$T/target/null/b"
printf '%s\n' "$T/src0:$T/target" "$T/src1:$T/target" "$T/src2:$T/target" > "$T/mod/mount_pairs.conf"
: > "$T/src0/null/b/.opaque_marker"; echo OLD > "$T/src0/null/b/old"
WH "$T/src1/null"; echo LATER > "$T/src2/null/b/c"; echo BASE > "$T/target/null/b/base"
run "$T"; D=$(ls -d "$T"/tmp/magisk_fb_stage_*/d_* 2>/dev/null | head -1)
ck "R-T 外根之后仍回放更晚后代" "$([ -n "$D" ] && [ "$(cat "$D/b/c" 2>/dev/null)" = LATER ] && echo 1)"
ck "R-T 早于外根的中间根内容不得复活" "$([ -n "$D" ] && [ ! -e "$D/b/old" ] && echo 1)"

# ---- R-U: staged 符号链接不得把后续写入引导到外部目录 ----
T=$B/link_escape; mk "$T" rawcopy; mkdir -p "$T/src0/a" "$T/src1/a/link" "$T/target/a" "$T/external"
printf '%s\n' "$T/src0:$T/target" "$T/src1:$T/target" > "$T/mod/mount_pairs.conf"
: > "$T/src0/a/.opaque_marker"; ln -s "$T/external" "$T/src0/a/link"
echo ORIGINAL > "$T/external/payload"; echo SENTINEL > "$T/external/sentinel"
echo LATER > "$T/src1/a/link/payload"
run "$T"; D=$(ls -d "$T"/tmp/magisk_fb_stage_*/d_* 2>/dev/null | head -1)
ck "R-U 外部 payload 未被 staged 写入" "$([ "$(cat "$T/external/payload" 2>/dev/null)" = ORIGINAL ] && echo 1)"
ck "R-U 外部 sentinel 未受影响" "$([ "$(cat "$T/external/sentinel" 2>/dev/null)" = SENTINEL ] && echo 1)"
ck "R-U 后续真实目录与文件保留在 staged 内" "$([ -n "$D" ] && [ -d "$D/link" ] && [ ! -L "$D/link" ] && [ "$(cat "$D/link/payload" 2>/dev/null)" = LATER ] && echo 1)"

# ---- R-V: 自定义源根为目录链接时仍能收集 ----
T=$B/source_link; mk "$T" none; mkdir -p "$T/real" "$T/tgt"
ln -s "$T/real" "$T/src-link"; echo "$T/src-link:$T/tgt" > "$T/mod/mount_pairs.conf"
echo NEW > "$T/real/f"; echo OLD > "$T/tgt/f"
run "$T"; F=$(ls "$T"/tmp/magisk_fb_stage_*/f_* 2>/dev/null | head -1)
ck "R-V 源根链接内容被收集" "$([ -n "$F" ] && [ "$(cat "$F" 2>/dev/null)" = NEW ] && echo 1)"

# ---- R-W: 真正的新子目录触发组时, 链接目标根内的写入不得引到外部 ----
T=$B/group_link; mk "$T" none; mkdir -p "$T/src/a/link/newdir" "$T/tgt/a" "$T/external"
ln -s "$T/external" "$T/tgt/a/link"
echo "$T/src:$T/tgt" > "$T/mod/mount_pairs.conf"
echo ORIGINAL > "$T/external/payload"; echo LATER > "$T/src/a/link/payload"
echo NEW > "$T/src/a/link/newdir/newfile"
run "$T"; G=$(ls -d "$T"/tmp/magisk_bind_mount_* 2>/dev/null | head -1)
ck "R-W 组路径不改写外部 payload" "$([ "$(cat "$T/external/payload" 2>/dev/null)" = ORIGINAL ] && echo 1)"
ck "R-W 组内真实目录和文件正确" "$([ -n "$G" ] && [ "$(cat "$G/payload" 2>/dev/null)" = LATER ] && [ "$(cat "$G/newdir/newfile" 2>/dev/null)" = NEW ] && echo 1)"

# ---- R-X: 内外 W/O 根与晚后代的全部序号排列 ----
for seq in 'I O F' 'I F O' 'O I F' 'O F I' 'F I O' 'F O I'; do
    name=$(echo "$seq" | tr ' ' '_'); T=$B/perm_$name; mk "$T" rawcopy
    mkdir -p "$T/srcI/null/b" "$T/srcO" "$T/srcF/null/b" "$T/target/null/b"
    : > "$T/srcI/null/b/.opaque_marker"; echo OLD > "$T/srcI/null/b/old"
    WH "$T/srcO/null"; echo LATER > "$T/srcF/null/b/c"; echo BASE > "$T/target/null/b/base"
    : > "$T/mod/mount_pairs.conf"
    for token in $seq; do
        echo "$T/src$token:$T/target" >> "$T/mod/mount_pairs.conf"
    done
    run "$T"; D=$(ls -d "$T"/tmp/magisk_fb_stage_*/d_* 2>/dev/null | head -1)
    case "$seq" in
        'O I F') want_c=1; want_old=1 ;;
        'I O F') want_c=1; want_old=0 ;;
        'O F I'|'F O I') want_c=0; want_old=1 ;;
        *) want_c=0; want_old=0 ;;
    esac
    [ -f "$D/b/c" ] && got_c=1 || got_c=0
    [ -f "$D/b/old" ] && got_old=1 || got_old=0
    ck "R-X $seq 晚后代可见性正确" "$([ "$got_c" = "$want_c" ] && echo 1)"
    ck "R-X $seq 中间根内容可见性正确" "$([ "$got_old" = "$want_old" ] && echo 1)"
    if [ "$want_c" = 0 ]; then
        ck "R-X $seq 被遮蔽后代不记 ok" "$(grep -q "|$T/target/null/b/c|ok|" "$T/mod/mount_status.txt" && echo 0 || echo 1)"
    fi
    if [ "$want_old" = 0 ]; then
        ck "R-X $seq 被遮蔽中间根内容不记 ok" "$(grep -q "|$T/target/null/b/old|ok|" "$T/mod/mount_status.txt" && echo 0 || echo 1)"
    fi
done

# ---- R-Y: 已有文件位于符号链接分区下时, 不得为祖先目录创建组分支 ----
T=$B/symlink_partition; mk "$T" none
mkdir -p "$T/src/product/app/ExampleApp" "$T/system" "$T/real_product/app/ExampleApp"
ln -s "$T/real_product" "$T/system/product"
echo "$T/src:$T/system" > "$T/mod/mount_pairs.conf"
echo NEW > "$T/src/product/app/ExampleApp/ExampleApp.apk"
echo OLD > "$T/real_product/app/ExampleApp/ExampleApp.apk"
dd if=/dev/zero of="$T/system/big.bin" bs=1024 count=8 2>/dev/null
MAX_GROUP_COPY_KB=1 TMP_BASE=$T/tmp MODULES_DIR=$T/modules $TEST_SHELL "$T/mod/metamount.sh" >/dev/null 2>&1
ck "R-Y 链接分区的已有目录不产生祖先过大错误" "$(grep -q "|$T/system/product|fail|ancestor too large" "$T/mod/mount_status.txt" && echo 0 || echo 1)"
ck "R-Y 仅已有 APK 走文件 bind 并记 ok" "$([ "$(grep -c '^[mc]|' "$T/mod/mount_status.txt")" = 1 ] && grep -q "|$T/system/product/app/ExampleApp/ExampleApp.apk|ok|" "$T/mod/mount_status.txt" && echo 1)"
found=
for d in "$T"/tmp/magisk_bind_mount_*; do [ -e "$d" ] && found=1; done
ck "R-Y 不创建任何组目录暂存" "$([ -z "$found" ] && echo 1)"

# ---- R-Z: 真正新增嵌套目录时, 组根必须是最近已存在父目录而非分区根 ----
T=$B/nearest_parent; mk "$T" none
mkdir -p "$T/src/product/app/ExampleApp/New" "$T/system" "$T/real_product/app"
ln -s "$T/real_product" "$T/system/product"
echo "$T/src:$T/system" > "$T/mod/mount_pairs.conf"
echo NEW > "$T/src/product/app/ExampleApp/New/ExampleApp.apk"
run "$T"
G=$(ls -d "$T"/tmp/magisk_bind_mount_*system_product_app_* 2>/dev/null | head -1)
ck "R-Z 新目录组根为最近已存在的 app" "$([ -n "$G" ] && [ "$(cat "$G/ExampleApp/New/ExampleApp.apk" 2>/dev/null)" = NEW ] && echo 1)"
ck "R-Z 不得为 product 链接额外开 system 组" "$(grep -q "|$T/system/product|fail|" "$T/mod/mount_status.txt" && echo 0 || echo 1)"

# ---- R-AA: 其它新增文件开组时, 原分区链接保持链接且 S 不写状态 ----
T=$B/mixed_partition; mk "$T" none
mkdir -p "$T/src/product/app/ExampleApp" "$T/system" "$T/real_product/app/ExampleApp"
ln -s "$T/real_product" "$T/system/product"
echo "$T/src:$T/system" > "$T/mod/mount_pairs.conf"
echo NEW > "$T/src/product/app/ExampleApp/ExampleApp.apk"
echo OLD > "$T/real_product/app/ExampleApp/ExampleApp.apk"
echo ADD > "$T/src/newfile"
run "$T"; G=$(ls -d "$T"/tmp/magisk_bind_mount_*_system_* 2>/dev/null | head -1)
ck "R-AA 共组后 product 仍为目标分区链接" "$([ -n "$G" ] && [ -L "$G/product" ] && [ "$(readlink "$G/product")" = "$T/real_product" ] && echo 1)"
ck "R-AA S 目录不产生多余状态" "$(grep -q "|$T/system/product|" "$T/mod/mount_status.txt" && echo 0 || echo 1)"
ck "R-AA 新增文件与已有 APK 分别成功" "$(grep -q "|$T/system/newfile|ok|" "$T/mod/mount_status.txt" && grep -q "|$T/system/product/app/ExampleApp/ExampleApp.apk|ok|" "$T/mod/mount_status.txt" && echo 1)"

# ---- R-AB: 早模块链接不得压住晚模块真实目录 ----
T=$B/priority_dir; mk "$T" none
mkdir -p "$T/srcA" "$T/srcB/product" "$T/system" "$T/real_product" "$T/payload-a"
ln -s "$T/real_product" "$T/system/product"
ln -s "$T/payload-a" "$T/srcA/product"
printf '%s\n' "$T/srcA:$T/system" "$T/srcB:$T/system" > "$T/mod/mount_pairs.conf"
run "$T"; G=$(ls -d "$T"/tmp/magisk_bind_mount_*_system_* 2>/dev/null | head -1)
ck "R-AB 晚真实目录覆盖早模块链接" "$([ -n "$G" ] && [ -d "$G/product" ] && [ ! -L "$G/product" ] && echo 1)"

# ---- R-AC: 晚模块链接仍按模块顺序覆盖早真实目录 ----
T=$B/priority_link; mk "$T" none
mkdir -p "$T/srcA/product" "$T/srcB" "$T/system" "$T/real_product" "$T/payload-b"
ln -s "$T/real_product" "$T/system/product"
ln -s "$T/payload-b" "$T/srcB/product"
printf '%s\n' "$T/srcA:$T/system" "$T/srcB:$T/system" > "$T/mod/mount_pairs.conf"
run "$T"; G=$(ls -d "$T"/tmp/magisk_bind_mount_*_system_* 2>/dev/null | head -1)
ck "R-AC 晚模块链接覆盖早真实目录" "$([ -n "$G" ] && [ -L "$G/product" ] && [ "$(readlink "$G/product")" = "$T/payload-b" ] && echo 1)"

# ---- R-AD: 默认 overlay 路径挂载失败 -> 整组 fail, 原目录不动 ----
T=$B/ovlfail; mk "$T" ovlfail; mkdir -p "$T/src/newdir" "$T/tgt"
echo "$T/src:$T/tgt" > "$T/mod/mount_pairs.conf"
echo NEW > "$T/src/newdir/f"; echo OLD > "$T/tgt/old"
dd if=/dev/zero of="$T/tgt/big.bin" bs=1024 count=8 2>/dev/null
MAX_GROUP_COPY_KB=1 TMP_BASE=$T/tmp MODULES_DIR=$T/modules $TEST_SHELL "$T/mod/metamount.sh" >/dev/null 2>&1
ck "R-AD overlay 挂载失败记 fail" "$(grep -q "|$T/tgt/newdir/f|fail|overlay mount failed" "$T/mod/mount_status.txt" && echo 1)"
ck "R-AD overlay 挂载失败不得记 ok" "$(grep -q "|$T/tgt/newdir/f|ok|" "$T/mod/mount_status.txt" && echo 0 || echo 1)"
ck "R-AD 挂载失败后原目录未被遮蔽" "$([ "$(cat "$T/tgt/old" 2>/dev/null)" = OLD ] && [ ! -e "$T/tgt/newdir" ] && echo 1)"

# ---- R-AE: 默认 overlay 路径构造失败 -> 不挂载, 整组 fail ----
T=$B/ovlstage; mk "$T" ovlstage; mkdir -p "$T/src/newdir" "$T/tgt"
echo "$T/src:$T/tgt" > "$T/mod/mount_pairs.conf"
echo NEW > "$T/src/newdir/f"; echo OLD > "$T/tgt/old"
dd if=/dev/zero of="$T/tgt/big.bin" bs=1024 count=8 2>/dev/null
MAX_GROUP_COPY_KB=1 TMP_BASE=$T/tmp MODULES_DIR=$T/modules $TEST_SHELL "$T/mod/metamount.sh" >/dev/null 2>&1
ck "R-AE overlay 构造失败记 fail" "$(grep -q "|$T/tgt/newdir/f|fail|overlay staging failed" "$T/mod/mount_status.txt" && echo 1)"
ck "R-AE overlay 构造失败不得记 ok" "$(grep -q "|$T/tgt/newdir/f|ok|" "$T/mod/mount_status.txt" && echo 0 || echo 1)"
ck "R-AE 构造失败后原目录未被遮蔽" "$([ "$(cat "$T/tgt/old" 2>/dev/null)" = OLD ] && [ ! -e "$T/tgt/newdir" ] && echo 1)"

echo "RESULT: $pass passed, $fail failed"
[ "$fail" = 0 ]
