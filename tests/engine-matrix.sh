#!/bin/sh
# 普通模块端到端矩阵: 收集/分类 -> 合并 -> mount 调用与 staged 内容 -> 状态。
SCRIPT_DIR=$(CDPATH='' cd -P "$(dirname "$0")" && pwd) || exit 1
M="$SCRIPT_DIR/.."
TEST_SHELL=${TEST_SHELL:-sh}
B=$(mktemp -d) || exit 1
trap 'rm -rf "$B"' EXIT
trap 'exit 1' HUP INT TERM
pass=0; fail=0
ck() { if [ "$2" = "1" ]; then pass=$((pass+1)); else fail=$((fail+1)); echo "FAIL[$CURRENT]: $1"; fi; }
new_case() {
    CURRENT=$1; T=$B/$CURRENT
    mkdir -p "$T/mod" "$T/tmp" "$T/modules" "$T/target"
    : > "$T/mount.log"
    python3 - "$M/metamount.sh" "$T/mod/metamount.sh" <<'PY'
import sys,re
src,dst=sys.argv[1:]
s=open(src).read()
s=s.replace('mount -t tmpfs "$MOUNT_SOURCE"','mock_mount -t tmpfs "$MOUNT_SOURCE"').replace('mount -o bind','mock_mount -o bind')
# overlay 回退: mock 挂载调用; 沙箱无 setfattr, opaque 标记改用 marker 文件
s=s.replace('mount -t overlay -o','mock_mount -t overlay -o')
s=s.replace('setfattr -n trusted.overlay.opaque -v y "$1" 2>/dev/null','touch "$1/.opaque_marker"')
# 沙箱禁止 mknod 0:0(whiteout 设备号): mock 成 marker 文件验证流程; 真机走真实 whiteout
s=s.replace('mknod "$oup" c 0 0 2>/dev/null || ovl_failed=1','touch "$oup.whiteout_marker"')
s=s.replace('trap cleanup EXIT','# trap off').replace("trap 'cleanup; exit 1' HUP INT TERM",'# trap off')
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
# 自动模块对的真实目标根改到 fixture; 状态分组同步识别 fixture 根。
s=s.replace('[ -d "$src" ] && echo "$src:/$part"','[ -d "$src" ] && echo "$src:$TARGET_ROOT/$part"')
s=s.replace('printf \'%s|%s|%s|%s|/%s\\n\' "/$part/$conflict_rel" "$module_id" "$conflict_file" "$src" "$part"',
            'printf \'%s|%s|%s|%s|%s\\n\' "$TARGET_ROOT/$part/$conflict_rel" "$module_id" "$conflict_file" "$src" "$TARGET_ROOT/$part"')
s=s.replace("awk -F'|' -v md=\"$MODULES_DIR/\" '", "awk -F'|' -v md=\"$MODULES_DIR/\" -v tr=\"$TARGET_ROOT\" '")
s=s.replace("awk -F'|' -v cm=\"$CONFLICT_MODULES\" -v sr=\"$STATUS_RAW\" '", "awk -F'|' -v cm=\"$CONFLICT_MODULES\" -v sr=\"$STATUS_RAW\" -v tr=\"$TARGET_ROOT\" '")
s=s.replace('stgt == "/" part', 'stgt == tr "/" part')
s=s.replace('tgts[n]="/" part', 'tgts[n]=tr part')
s=s.replace('[ "$iap_rel" = "$iap_id/$iap_part" ] && [ "$2" = "/$iap_part" ]', '[ "$iap_rel" = "$iap_id/$iap_part" ] && { [ "$2" = "/$iap_part" ] || [ "$2" = "$TARGET_ROOT/$iap_part" ]; }')
s=s.replace('#!/system/bin/sh','#!/system/bin/sh\nmock_mount() { case "$*" in *ovl_probe_lower*) return 0;; esac; printf \'%s\\n\' "$*" >> "$MOUNT_LOG"; return 0; }',1)
open(dst,'w').write(s)
PY
}
run_engine() {
    : > "$T/mount.log"
    TMP_BASE="$T/tmp" MODULES_DIR="$T/modules" TARGET_ROOT="$T/target" MOUNT_LOG="$T/mount.log" $TEST_SHELL "$T/mod/metamount.sh" >/dev/null 2>&1
}
run_engine_apatch() {
    : > "$T/mount.log"
    APATCH=true KSU= TMP_BASE="$T/tmp" MODULES_DIR="$T/modules" TARGET_ROOT="$T/target" MOUNT_LOG="$T/mount.log" $TEST_SHELL "$T/mod/metamount.sh" >/dev/null 2>&1
}
mod_file() { mkdir -p "$T/modules/$1/$(dirname "$2")"; printf '%s\n' "$3" > "$T/modules/$1/$2"; }
mod_whiteout() { mkdir -p "$T/modules/$1/$(dirname "$2")"; printf 'WHITEOUT_MARKER\n' > "$T/modules/$1/$2"; }
target_file() { mkdir -p "$T/target/$(dirname "$1")"; printf '%s\n' "$2" > "$T/target/$1"; }
module_prop() { mkdir -p "$T/modules/$1"; printf 'id=%s\n' "$1" > "$T/modules/$1/module.prop"; }
bind_count() { awk -v t="$1" '$1=="-o" && $2=="bind" && $NF==t {n++} END{print n+0}' "$T/mount.log"; }
# overlay 视图辅助: 目标 t 的 overlay 挂载的 upperdir 与次数(探测调用已被 mock 静默)
ovl_upper_of() { awk -v t="$1" '$1=="-t" && $2=="overlay" && $NF==t' "$T/mount.log" | grep -o 'upperdir=[^,]*' | head -1 | cut -d= -f2; }
ovl_count_for() { awk -v t="$1" '$1=="-t" && $2=="overlay" && $NF==t {n++} END{print n+0}' "$T/mount.log"; }
bind_source() { awk -v t="$1" '$1=="-o" && $2=="bind" && $NF==t {s=$(NF-1)} END{print s}' "$T/mount.log"; }
all_bind_count() { awk '$1=="-o" && $2=="bind" {n++} END{print n+0}' "$T/mount.log"; }
status_count() { grep -c '^m|' "$T/mod/mount_status.txt" 2>/dev/null || true; }
auto_list() { cat "$T/mod/conflict_modules.list" 2>/dev/null || true; }

# 1. 单模块单文件(且 /system/product 是指向真实分区的链接): 只能有文件 bind。
new_case 01-single-file
module_prop modA
mod_file modA system/product/app/test.apk NEW_APK
mkdir -p "$T/target/system" "$T/target/real_product/app"
ln -s "$T/target/real_product" "$T/target/system/product"
target_file real_product/app/test.apk OLD_APK
run_engine
P="$T/target/system/product/app/test.apk"; S=$(bind_source "$P")
ck "1 仅一次文件 bind" "$([ "$(all_bind_count)" = 1 ] && [ "$(bind_count "$P")" = 1 ] && echo 1)"
ck "1 staged 文件内容正确" "$([ "$(cat "$S" 2>/dev/null)" = NEW_APK ] && echo 1)"
ck "1 不生成任何祖先目录 bind" "$([ "$(bind_count "$T/target/system")" = 0 ] && [ "$(bind_count "$T/target/system/product")" = 0 ] && [ "$(bind_count "$T/target/system/product/app")" = 0 ] && echo 1)"
TM=$(cat "$T"/tmp/magisk_types_*.txt 2>/dev/null)
ck "1 分类仅一个 F 且无 G" "$(printf '%s\n' "$TM" | grep -q '|F|' && ! printf '%s\n' "$TM" | grep -q '|G|' && echo 1)"
ck "1 状态仅模块文件 ok" "$([ "$(status_count)" = 1 ] && grep -q "^m|modA|.*|$P|ok|" "$T/mod/mount_status.txt" && echo 1)"

# 2. 单模块同目录多文件。
new_case 02-same-dir-multi
module_prop modA
mod_file modA system/product/app/test1.apk A1; mod_file modA system/product/app/test2.apk A2
target_file system/product/app/test1.apk OLD1; target_file system/product/app/test2.apk OLD2
run_engine
P1="$T/target/system/product/app/test1.apk"; P2="$T/target/system/product/app/test2.apk"
ck "2 两个文件分别 bind" "$([ "$(all_bind_count)" = 2 ] && [ "$(bind_count "$P1")" = 1 ] && [ "$(bind_count "$P2")" = 1 ] && echo 1)"
ck "2 不生成父目录 bind" "$([ "$(bind_count "$T/target/system/product/app")" = 0 ] && echo 1)"
ck "2 内容分别正确" "$([ "$(cat "$(bind_source "$P1")")" = A1 ] && [ "$(cat "$(bind_source "$P2")")" = A2 ] && echo 1)"

# 3. 单模块不同目录单文件。
new_case 03-different-dir-single
module_prop modA
mod_file modA system/product/app/test.apk SYS_A; mod_file modA vendor/app/test/test.apk VEN_A
target_file system/product/app/test.apk OLD_S; target_file vendor/app/test/test.apk OLD_V
run_engine
PS="$T/target/system/product/app/test.apk"; PV="$T/target/vendor/app/test/test.apk"
ck "3 不同分区文件各自 bind" "$([ "$(all_bind_count)" = 2 ] && [ "$(bind_count "$PS")" = 1 ] && [ "$(bind_count "$PV")" = 1 ] && echo 1)"
ck "3 不同分区内容正确" "$([ "$(cat "$(bind_source "$PS")")" = SYS_A ] && [ "$(cat "$(bind_source "$PV")")" = VEN_A ] && echo 1)"

# 4. 单模块不同目录多文件。
new_case 04-different-dir-multi
module_prop modA
for f in a b; do mod_file modA "system/product/app/$f.apk" "S_$f"; mod_file modA "vendor/app/test/$f.apk" "V_$f"; target_file "system/product/app/$f.apk" OLD; target_file "vendor/app/test/$f.apk" OLD; done
run_engine
ck "4 四个文件各自 bind" "$([ "$(all_bind_count)" = 4 ] && echo 1)"
ck "4 无目录 bind" "$(awk '$1=="-o" && $2=="bind" && $NF !~ /\.apk$/ {bad=1} END{exit bad?1:0}' "$T/mount.log" && echo 1)"
ck "4 四条状态均 ok" "$([ "$(grep -c '^m|modA|.*|ok|$' "$T/mod/mount_status.txt")" = 4 ] && echo 1)"

# 5. 同父目录不同子目录多文件。
new_case 05-sibling-subdirs
module_prop modA
for p in sub1/a sub1/b sub2/c sub2/d; do mod_file modA "system/product/app/$p.apk" "N_$p"; target_file "system/product/app/$p.apk" OLD; done
run_engine
ck "5 四子目录文件分别 bind" "$([ "$(all_bind_count)" = 4 ] && echo 1)"
ck "5 不合并成父目录 bind" "$([ "$(bind_count "$T/target/system/product/app")" = 0 ] && [ "$(bind_count "$T/target/system/product/app/sub1")" = 0 ] && echo 1)"

# 6. 单模块文件移除: 需要父目录组, 删除 whiteout 且保留 sibling。
new_case 06-file-remove
module_prop modA
mod_whiteout modA system/product/app/remove.me
target_file system/product/app/remove.me OLD; target_file system/product/app/keep.me KEEP
run_engine
D="$T/target/system/product/app"; U=$(ovl_upper_of "$D")
ck "6 文件删除使用最近父目录组" "$([ "$(ovl_count_for "$D")" = 1 ] && [ "$(all_bind_count)" = 0 ] && echo 1)"
ck "6 upper 构造 whiteout 且 sibling 走 lower 透传" "$([ -f "$U/remove.me.whiteout_marker" ] && [ ! -e "$U/keep.me" ] && echo 1)"
ck "6 删除状态为 ok" "$(grep -q "|$D/remove.me|ok|" "$T/mod/mount_status.txt" && echo 1)"

# 7. 单模块目录移除: 直接空目录 bind, 不复制整个父目录。
new_case 07-dir-remove
module_prop modA
mod_whiteout modA system/product/app/RemoveApp
target_file system/product/app/RemoveApp/old.so OLD; target_file system/product/app/keep.me KEEP
run_engine
D="$T/target/system/product/app/RemoveApp"; G=$(bind_source "$D")
ck "7 目录删除仅 bind 删除目标" "$([ "$(bind_count "$D")" = 1 ] && [ "$(all_bind_count)" = 1 ] && echo 1)"
ck "7 staged 为空目录" "$([ -d "$G" ] && [ -z "$(ls -A "$G")" ] && echo 1)"
ck "7 不 bind 父目录" "$([ "$(bind_count "$T/target/system/product/app")" = 0 ] && echo 1)"

# 8. 两模块同目录不同单文件: 正常合并。
new_case 08-two-modules-different-file
module_prop modA; module_prop modB
mod_file modA system/product/app/a.apk A; mod_file modB system/product/app/b.apk B
target_file system/product/app/a.apk OLD; target_file system/product/app/b.apk OLD
run_engine
ck "8 两模块不同文件均挂载" "$([ "$(all_bind_count)" = 2 ] && echo 1)"
ck "8 无冲突且自动名单为空" "$([ -z "$(auto_list)" ] && ! grep -q '|conflict|' "$T/mod/mount_status.txt" && echo 1)"
ck "8 两模块各一条 ok" "$(grep -q '^m|modA|.*|ok|$' "$T/mod/mount_status.txt" && grep -q '^m|modB|.*|ok|$' "$T/mod/mount_status.txt" && echo 1)"

# 9. 两模块同目录同单文件: 两模块整体停用; 冲突消失后自动恢复。
new_case 09-same-file-conflict
module_prop modA; module_prop modB; module_prop modC
mod_file modA system/product/app/test.apk A; mod_file modB system/product/app/test.apk B
mod_file modA system/product/app/a-only.apk A_ONLY; mod_file modB system/product/app/b-only.apk B_ONLY
mod_file modC system/product/app/c-only.apk C_ONLY
for f in test a-only b-only c-only; do target_file "system/product/app/$f.apk" OLD; done
run_engine
ck "9 冲突模块所有文件均不挂载, 第三方正常" "$([ "$(all_bind_count)" = 1 ] && [ "$(bind_count "$T/target/system/product/app/c-only.apk")" = 1 ] && echo 1)"
ck "9 自动关闭名单包含 A/B" "$(printf '%s\n' "$(auto_list)" | grep -qx modA && printf '%s\n' "$(auto_list)" | grep -qx modB && echo 1)"
ck "9 两模块均报告冲突及双方名称" "$(grep -q '^m|modA|.*|conflict|module conflict: modA,modB' "$T/mod/mount_status.txt" && grep -q '^m|modB|.*|conflict|module conflict: modA,modB' "$T/mod/mount_status.txt" && echo 1)"
# 冲突消失: 不写 skip_mount 的 A 应自动恢复, B 的非冲突文件也恢复。
rm "$T/modules/modB/system/product/app/test.apk"
run_engine
ck "9 冲突消失后自动名单清空" "$([ -z "$(auto_list)" ] && echo 1)"
ck "9 A/B 自动恢复且不再冲突" "$([ "$(all_bind_count)" = 4 ] && ! grep -q '|conflict|' "$T/mod/mount_status.txt" && echo 1)"
# 手动关闭 A 后仍保持手动关闭, 不影响 B。
touch "$T/modules/modA/skip_mount"
run_engine
ck "9 手动关闭不被自动打开" "$([ "$(all_bind_count)" = 2 ] && [ "$(bind_count "$T/target/system/product/app/b-only.apk")" = 1 ] && [ "$(bind_count "$T/target/system/product/app/c-only.apk")" = 1 ] && echo 1)"

# 10. 两模块同目录不同多文件。
new_case 10-two-modules-different-multi
module_prop modA; module_prop modB
for f in a1 a2; do mod_file modA "system/product/app/$f.apk" "A_$f"; target_file "system/product/app/$f.apk" OLD; done
for f in b1 b2; do mod_file modB "system/product/app/$f.apk" "B_$f"; target_file "system/product/app/$f.apk" OLD; done
run_engine
ck "10 四文件正常合并且无冲突" "$([ "$(all_bind_count)" = 4 ] && [ -z "$(auto_list)" ] && echo 1)"

# 11. 两模块同目录同多文件: 两模块整体停用。
new_case 11-same-multi-conflict
module_prop modA; module_prop modB
for f in common1 common2; do mod_file modA "system/product/app/$f.apk" "A_$f"; mod_file modB "system/product/app/$f.apk" "B_$f"; target_file "system/product/app/$f.apk" OLD; done
mod_file modA system/product/app/a-only.apk A; mod_file modB system/product/app/b-only.apk B
target_file system/product/app/a-only.apk OLD; target_file system/product/app/b-only.apk OLD
run_engine
ck "11 两模块所有文件均不挂载" "$([ "$(all_bind_count)" = 0 ] && echo 1)"
ck "11 每个冲突路径归属两模块" "$([ "$(grep -c '^m|modA|.*|conflict|' "$T/mod/mount_status.txt")" = 2 ] && [ "$(grep -c '^m|modB|.*|conflict|' "$T/mod/mount_status.txt")" = 2 ] && echo 1)"
ck "11 自动关闭 A/B" "$(printf '%s\n' "$(auto_list)" | grep -qx modA && printf '%s\n' "$(auto_list)" | grep -qx modB && echo 1)"

# 12. 两模块不同目录不同多文件。
new_case 12-two-modules-different-dirs
module_prop modA; module_prop modB
for f in a1 a2; do mod_file modA "system/product/app/$f.apk" "A_$f"; target_file "system/product/app/$f.apk" OLD; done
for f in b1 b2; do mod_file modB "vendor/app/test/$f.apk" "B_$f"; target_file "vendor/app/test/$f.apk" OLD; done
run_engine
ck "12 不同目录四文件正常挂载" "$([ "$(all_bind_count)" = 4 ] && [ -z "$(auto_list)" ] && echo 1)"

# 13a. 两模块移除同目录不同文件: 合并删除。
new_case 13a-remove-different
module_prop modA; module_prop modB
mod_whiteout modA system/product/app/a.old; mod_whiteout modB system/product/app/b.old
target_file system/product/app/a.old A; target_file system/product/app/b.old B; target_file system/product/app/keep KEEP
run_engine
D="$T/target/system/product/app"; U=$(ovl_upper_of "$D")
ck "13a 同组移除两个不同文件" "$([ "$(ovl_count_for "$D")" = 1 ] && [ -f "$U/a.old.whiteout_marker" ] && [ -f "$U/b.old.whiteout_marker" ] && [ ! -e "$U/keep" ] && echo 1)"
ck "13a 不同删除路径不冲突" "$([ -z "$(auto_list)" ] && echo 1)"

# 13b. 两模块移除同一文件: 删除动作合并, 只执行一次, 不判冲突。
new_case 13b-remove-same-file
module_prop modA; module_prop modB
mod_whiteout modA system/product/app/same.old; mod_whiteout modB system/product/app/same.old
target_file system/product/app/same.old OLD; target_file system/product/app/keep.me KEEP
run_engine
D="$T/target/system/product/app"; U=$(ovl_upper_of "$D")
ck "13b 同文件删除合并为一次目录组挂载" "$([ "$(ovl_count_for "$D")" = 1 ] && [ -f "$U/same.old.whiteout_marker" ] && echo 1)"
ck "13b 同文件删除不判冲突且双方记 ok" "$([ -z "$(auto_list)" ] && [ "$(grep -c '^m|modA|.*|ok|$' "$T/mod/mount_status.txt")" = 1 ] && [ "$(grep -c '^m|modB|.*|ok|$' "$T/mod/mount_status.txt")" = 1 ] && echo 1)"
ck "13b 合并删除后目标消失且 sibling 保留" "$([ -n "$U" ] && [ ! -e "$U/same.old" ] && [ ! -e "$U/keep.me" ] && echo 1)"

# 13c. 两模块移除同一目录: 合并成一次空目录 bind。
new_case 13c-remove-same-dir
module_prop modA; module_prop modB
mod_whiteout modA system/product/app/RemoveApp; mod_whiteout modB system/product/app/RemoveApp
target_file system/product/app/RemoveApp/old OLD
run_engine
D="$T/target/system/product/app/RemoveApp"; G=$(bind_source "$D")
ck "13c 同目录删除合并为一次 bind" "$([ "$(all_bind_count)" = 1 ] && [ "$(bind_count "$D")" = 1 ] && echo 1)"
ck "13c 同目录删除不判冲突且双方记 ok" "$([ -z "$(auto_list)" ] && [ "$(grep -c '^m|modA|.*|ok|$' "$T/mod/mount_status.txt")" = 1 ] && [ "$(grep -c '^m|modB|.*|ok|$' "$T/mod/mount_status.txt")" = 1 ] && echo 1)"
ck "13c 合并后目录为空" "$([ -n "$G" ] && [ -z "$(ls -A "$G")" ] && echo 1)"

# 14. ksud 安装器生成的 system/<part> -> ../<part> 不是挂载负载, 不得开 /system 组。
new_case 14-installer-partition-link
module_prop modA
mod_file modA system/etc/audio_effects.xml NEW_XML
mkdir -p "$T/modules/modA/vendor" "$T/target/system/etc" "$T/target/vendor"
ln -s ../vendor "$T/modules/modA/system/vendor"
ln -s ../vendor "$T/target/system/vendor"
target_file system/etc/audio_effects.xml OLD_XML
dd if=/dev/zero of="$T/target/system/big.bin" bs=1024 count=8 2>/dev/null
MAX_GROUP_COPY_KB=1 run_engine
ck "14 安装器分区链接不产生目录状态" "$(grep -q "|$T/target/system/vendor|" "$T/mod/mount_status.txt" && echo 0 || echo 1)"
ck "14 不创建 /system 目录 bind" "$([ "$(bind_count "$T/target/system")" = 0 ] && echo 1)"
ck "14 仅有真实文件负载执行 bind" "$([ "$(all_bind_count)" = 1 ] && [ "$(bind_count "$T/target/system/etc/audio_effects.xml")" = 1 ] && echo 1)"

# 15. 组桶默认 overlay 视图(探测通过): lower=原目录, upper 只装模块内容。
# 第二段用 OVL_PROBE_FAIL=1 模拟无 overlay 内核: 回退 tmpfs 复制, 超限直接跳过。
new_case 15-overlay-fallback
module_prop modA
mod_file modA system/effect_mount/lib/foo.so NEW_SO
mod_whiteout modA system/old.so
mod_file modA system/keep.conf KEEP_CONF
target_file system/old.so OLD
target_file system/keep.conf OLD_CONF
dd if=/dev/zero of="$T/target/system/big.bin" bs=1024 count=8 2>/dev/null
MAX_GROUP_COPY_KB=1 run_engine
OV=$(grep -o 'upperdir=[^,]*' "$T/mount.log" | head -1 | cut -d= -f2)
ck "15 回退走 overlay 挂载且 source 为 KSU" "$(grep -q -- '-t overlay.*KSU '"$T/target/system"'$' "$T/mount.log" && echo 1)"
ck "15 overlay 的 lower 为原目录" "$(grep -q "lowerdir=$T/target/system," "$T/mount.log" && echo 1)"
ck "15 upper 落盘新目录树内容" "$([ -n "$OV" ] && [ "$(cat "$OV/effect_mount/lib/foo.so" 2>/dev/null)" = NEW_SO ] && echo 1)"
ck "15 upper 构造文件删除条目" "$([ -n "$OV" ] && [ -f "$OV/old.so.whiteout_marker" ] && echo 1)"
ck "15 组内条目全部记 ok" "$(grep -q "|$T/target/system/effect_mount/lib/foo.so|ok|" "$T/mod/mount_status.txt" && grep -q "|$T/target/system/old.so|ok|" "$T/mod/mount_status.txt" && echo 1)"
ck "15 组内已有文件由组 upper 处理" "$([ -n "$OV" ] && [ "$(cat "$OV/keep.conf" 2>/dev/null)" = KEEP_CONF ] && echo 1)"
ck "15 组内文件不产生独立 bind" "$([ "$(bind_count "$T/target/system/keep.conf")" = 0 ] && echo 1)"
ck "15 原目录条目不复制进 upper(由 lower 透传)" "$([ -n "$OV" ] && [ ! -e "$OV/big.bin" ] && [ ! -e "$OV/old.so" ] && echo 1)"
ck "15 原目录未被实际改动" "$([ -f "$T/target/system/big.bin" ] && [ "$(cat "$T/target/system/old.so" 2>/dev/null)" = OLD ] && echo 1)"
# 探测失败(模拟无 overlay 内核): 走 tmpfs 整树副本路径, 保留旧版超限语义。
OVL_PROBE_FAIL=1 MAX_GROUP_COPY_KB=1 run_engine
ck "15 探测失败+超限: 整组记 ancestor too large" "$(grep -q "|$T/target/system/effect_mount/lib/foo.so|fail|ancestor too large" "$T/mod/mount_status.txt" && echo 1)"
ck "15 探测失败+超限: 不产生 overlay 挂载" "$(grep -q -- '-t overlay' "$T/mount.log" && echo 0 || echo 1)"
ck "15 探测失败+超限: 上限照常生效(跳过该组)" "$(grep -q "|$T/target/system/effect_mount/lib/foo.so|fail|ancestor too large" "$T/mod/mount_status.txt" && echo 1)"

# 16. 双模块安装器链接不构成冲突: 预扫描与收集阶段使用同一过滤。
new_case 16-installer-link-no-conflict
module_prop modA
module_prop modB
mod_file modA vendor/etc/a.conf A
mod_file modB vendor/etc/b.conf B
mkdir -p "$T/modules/modA/system" "$T/modules/modB/system"
ln -s ../vendor "$T/modules/modA/system/vendor"
ln -s ../vendor "$T/modules/modB/system/vendor"
target_file vendor/etc/a.conf OLD_A
target_file vendor/etc/b.conf OLD_B
run_engine
ck "16 安装器链接不触发模块冲突" "$([ -z "$(auto_list)" ] && ! grep -q '|conflict|' "$T/mod/mount_status.txt" && echo 1)"
ck "16 两模块各自文件均挂载" "$([ "$(all_bind_count)" = 2 ] && [ "$(bind_count "$T/target/vendor/etc/a.conf")" = 1 ] && [ "$(bind_count "$T/target/vendor/etc/b.conf")" = 1 ] && echo 1)"

# 17. .remove 基本语义: 删除所在目录、跳过后代、分区根标记无效。
new_case 17-dot-remove-basic
module_prop modA
mkdir -p "$T/modules/modA/system/product/app/RemoveApp" "$T/modules/modA/system/product/app/NoTarget"
: > "$T/modules/modA/system/product/app/RemoveApp/.remove"
: > "$T/modules/modA/system/product/app/NoTarget/.remove"
: > "$T/modules/modA/system/.remove"
mod_file modA system/product/app/RemoveApp/hidden.so HIDDEN
mod_file modA system/product/app/NoTarget/hidden.so HIDDEN
mod_file modA system/product/app/keep.conf KEEP
target_file system/product/app/RemoveApp/old.so OLD
target_file system/product/app/keep.conf OLD_KEEP
run_engine
R="$T/target/system/product/app/RemoveApp"; G=$(bind_source "$R")
ck "17 .remove 目录执行一次空目录 bind" "$([ "$(bind_count "$R")" = 1 ] && [ -n "$G" ] && [ -z "$(ls -A "$G")" ] && echo 1)"
ck "17 .remove 后代不产生条目或额外挂载" "$( ! grep -q 'hidden.so' "$T/mod/mount_status.txt" && [ "$(all_bind_count)" = 2 ] && echo 1)"
ck "17 .remove 自身不作为文件挂载" "$( ! grep -q '/.remove|' "$T/mod/mount_status.txt" && echo 1)"
ck "17 分区根 .remove 不删除整个分区" "$([ "$(bind_count "$T/target/system")" = 0 ] && [ "$(bind_count "$T/target/system/product/app/keep.conf")" = 1 ] && echo 1)"
ck "17 目标不存在时无需动作且不记状态" "$( ! grep -q 'NoTarget' "$T/mod/mount_status.txt" && echo 1)"

# 18. 0:0 whiteout 与 .remove 同路径: 合并为一次删除, 不判冲突。
new_case 18-mixed-delete-merge
module_prop modA; module_prop modB
mod_whiteout modA system/product/app/RemoveApp
mkdir -p "$T/modules/modB/system/product/app/RemoveApp"
: > "$T/modules/modB/system/product/app/RemoveApp/.remove"
mod_file modB system/product/app/RemoveApp/hidden.so HIDDEN
target_file system/product/app/RemoveApp/old.so OLD
run_engine
R="$T/target/system/product/app/RemoveApp"
ck "18 两种删除表达合并为一次 bind" "$([ "$(all_bind_count)" = 1 ] && [ "$(bind_count "$R")" = 1 ] && echo 1)"
ck "18 删除合并不停用且双方记 ok" "$([ -z "$(auto_list)" ] && [ "$(grep -c '^m|modA|.*|ok|$' "$T/mod/mount_status.txt")" = 1 ] && [ "$(grep -c '^m|modB|.*|ok|$' "$T/mod/mount_status.txt")" = 1 ] && echo 1)"
ck "18 合并删除的结果目录为空" "$(G=$(bind_source "$R"); [ -n "$G" ] && [ -z "$(ls -A "$G")" ] && echo 1)"

# 19. 目录删除与其他模块的后代内容冲突: 涉事双方停用, 第三方不受影响。
new_case 19-remove-content-conflict
module_prop modA; module_prop modB; module_prop modC
mkdir -p "$T/modules/modA/system/product/app/ConfDir"
: > "$T/modules/modA/system/product/app/ConfDir/.remove"
mod_file modB system/product/app/ConfDir/new.so NEW
mod_file modC system/product/app/c.conf C
target_file system/product/app/ConfDir/old.so OLD
target_file system/product/app/c.conf OLD_C
run_engine
ck "19 删除与后代内容冲突停用双方" "$(printf '%s\n' "$(auto_list)" | grep -qx modA && printf '%s\n' "$(auto_list)" | grep -qx modB && echo 1)"
ck "19 仅第三方文件执行挂载" "$([ "$(all_bind_count)" = 1 ] && [ "$(bind_count "$T/target/system/product/app/c.conf")" = 1 ] && echo 1)"
ck "19 冲突状态分别指向删除目录与内容文件" "$(grep -q '^m|modA|.*|/system/product/app/ConfDir|conflict|' "$T/mod/mount_status.txt" && grep -q '^m|modB|.*|/system/product/app/ConfDir/new.so|conflict|' "$T/mod/mount_status.txt" && echo 1)"

# 20. .remove 优先于 opaque/.replace, 最终目录为空而非模块内容。
new_case 20-remove-beats-replace
module_prop modA
mkdir -p "$T/modules/modA/system/product/app/ReplaceMe"
: > "$T/modules/modA/system/product/app/ReplaceMe/.remove"
: > "$T/modules/modA/system/product/app/ReplaceMe/.opaque_marker"
mod_file modA system/product/app/ReplaceMe/hidden.so HIDDEN
target_file system/product/app/ReplaceMe/old.so OLD
run_engine
R="$T/target/system/product/app/ReplaceMe"; G=$(bind_source "$R")
ck "20 .remove 优先于 opaque 并产生空目录" "$([ "$(all_bind_count)" = 1 ] && [ -n "$G" ] && [ -z "$(ls -A "$G")" ] && echo 1)"

# 21. opaque 父目录整树复制时, 嵌套 .remove 子树必须被裁剪并保持为空。
new_case 21-remove-prune-in-opaque
module_prop modA
mkdir -p "$T/modules/modA/system/product/app/Outer/Nested"
: > "$T/modules/modA/system/product/app/Outer/.opaque_marker"
: > "$T/modules/modA/system/product/app/Outer/Nested/.remove"
mod_file modA system/product/app/Outer/keep.so KEEP
mod_file modA system/product/app/Outer/Nested/hidden.so HIDDEN
target_file system/product/app/Outer/old.so OLD
target_file system/product/app/Outer/Nested/old.so OLD
run_engine
R="$T/target/system/product/app/Outer"; G=$(bind_source "$R")
ck "21 opaque 父目录内容保留" "$([ -n "$G" ] && [ "$(cat "$G/keep.so")" = KEEP ] && echo 1)"
ck "21 嵌套 .remove 子树裁剪后为空" "$([ -n "$G" ] && [ -d "$G/Nested" ] && [ -z "$(ls -A "$G/Nested")" ] && echo 1)"
ck "21 嵌套 .remove 不遗留标记或隐藏文件" "$([ ! -e "$G/Nested/.remove" ] && [ ! -e "$G/Nested/hidden.so" ] && echo 1)"

# 22. APatch 下 tmpfs source 必须为 APatch。
new_case 22-apatch-bind-source
module_prop modA
mod_file modA system/etc/ap.conf AP
target_file system/etc/ap.conf OLD
run_engine_apatch
ck "22 APatch 文件 bind 正常" "$([ "$(all_bind_count)" = 1 ] && [ "$(bind_count "$T/target/system/etc/ap.conf")" = 1 ] && echo 1)"
ck "22 APatch tmpfs source 正确" "$(grep -q -- '-t tmpfs APatch ' "$T/mount.log" && ! grep -q -- '-t tmpfs KSU ' "$T/mount.log" && echo 1)"

# 23. APatch 下 overlay 回退 source 同样必须为 APatch。
new_case 23-apatch-overlay-source
module_prop modA
mod_file modA system/effect_mount/lib/foo.so NEW_SO
target_file system/keep.conf OLD
dd if=/dev/zero of="$T/target/system/big.bin" bs=1024 count=8 2>/dev/null
MAX_GROUP_COPY_KB=1 run_engine_apatch
ck "23 APatch overlay source 正确" "$(grep -q -- '-t overlay.*APatch '"$T/target/system"'$' "$T/mount.log" && echo 1)"
ck "23 APatch overlay upper 内容正确" "$(OV=$(grep -o 'upperdir=[^,]*' "$T/mount.log" | head -1 | cut -d= -f2); [ -n "$OV" ] && [ "$(cat "$OV/effect_mount/lib/foo.so")" = NEW_SO ] && echo 1)"

printf 'RESULT: %s passed, %s failed\n' "$pass" "$fail"
[ "$fail" = 0 ]
