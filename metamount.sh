#!/system/bin/sh
# KernelSU 元模块挂载处理器 (metamount.sh)
# 时机: post-fs-data 阶段末尾(所有模块 post-fs-data.sh 与 system.prop 之后)；
#       ksud 阻塞等待本脚本完成后才进入 post-mount 阶段，因此必须尽快结束
# 约束: 元模块规范要求所有挂载的 source 为 "KSU"——本引擎将 tmpfs 的 source
#       设为 KSU, 由它派生的 bind 挂载在 /proc/mounts 中继承同一标识,
#       内核/zygisksu 据此识别并在需要时卸载

MODDIR=${0%/*}
# ksud 以 `busybox sh <绝对路径>` 执行本脚本, $0 可靠; 兜底走元模块符号链接
[ -d "$MODDIR" ] || MODDIR=/data/adb/metamodule

# 引擎配置(engine.conf, 由 WebUI 写入): empty_file_whiteout=1 时
# 文件 whiteout 目标显示为 0 字节空文件而非消失, 免复制父目录; 默认关闭
EMPTY_FILE_WHITEOUT=0
[ -f "$MODDIR/engine.conf" ] && . "$MODDIR/engine.conf"
# conf 键为小写, 桥接到引擎大写变量
EMPTY_FILE_WHITEOUT=${empty_file_whiteout:-$EMPTY_FILE_WHITEOUT}
case "$EMPTY_FILE_WHITEOUT" in
    1|true|yes|on) EMPTY_FILE_WHITEOUT=1 ;;
    *) EMPTY_FILE_WHITEOUT=0 ;;
esac

# exec > /data/local/tmp/metamount.log 2>&1
# exec 2>&1

# 临时文件基目录(默认为 Android 约定路径)
TMP_BASE=${TMP_BASE:-/data/local/tmp}
# 普通模块根目录(ksud 执行 metamount.sh 时会注入 MODULE_DIR=/data/adb/modules/)
MODULES_DIR=${MODULES_DIR:-${MODULE_DIR:-/data/adb/modules}}
# 去掉尾斜杠(否则状态分组的前缀比对会出现双斜杠, 模块条目被归为自定义对)
MODULES_DIR=$(printf '%s' "$MODULES_DIR" | sed 's#//*#/#g; s#/$##')
# 新增路径需要目录视图: 引擎会把目标祖先目录整树复制进 tmpfs(=RAM)。
# 超过上限就不复制不挂载并如实记失败, 避免吃光设备内存(OOM 比不挂更糟)。
# 可用环境变量 MAX_GROUP_COPY_KB 覆盖(单位 KB, 默认 64MB)。
MAX_GROUP_COPY_KB=${MAX_GROUP_COPY_KB:-65536}

# ================ 挂载对配置 ================

# 自定义挂载对: 读自 $MODDIR/mount_pairs.conf(文件不存在则没有自定义对)
# 作用: 用与普通模块相同的引擎, 把任意源目录的文件覆盖到任意目标路径,
#       不限于六个分区目录(典型用途如替换 /apex 下的组件)
# 作用域: conf 位于本元模块目录内(/data/adb/modules/meta-bindmount/),
#         随 zip 打包或装后编辑均可, 仅本元模块读取, 重启生效
# 格式: 每行一个挂载对 "源目录:目标目录"; # 开头的行与空行忽略; 路径不能含空格
# 示例: /data/adb/modules/meta-bindmount/apex:/apex
# 限制: 仅文件、保留源目录结构; 目标父目录须在 10 秒内出现, 否则该文件跳过
get_custom_mount_pairs() {
    if [ -f "$MODDIR/mount_pairs.conf" ]; then
        grep -v '^[[:space:]]*#' "$MODDIR/mount_pairs.conf" | grep -v '^[[:space:]]*$'
    fi
}

# 普通模块挂载对：遍历已启用模块，把各分区目录映射到对应系统分区
# 跳过符号链接形态的 vendor/product/system_ext——它们是安装器生成的镜像,
# 指向 system/ 内部; 该内容已由 system 挂载对覆盖(设备上 /system/<part> 是
# 指向真实分区的符号链接, bind 时按解析后的真实路径落地), 重复映射会对
# 同一父目录造成双重挂载
get_module_mount_pairs() {
    for module in "$MODULES_DIR"/*; do
        [ -d "$module" ] || continue
        # 只认带 module.prop 的目录, 防 modules/ 下杂项目录被误挂载(同 meta-overlayfs 惯例)
        [ -f "$module/module.prop" ] || continue
        # 状态标记与 ksud 的模块遍历保持一致
        [ -f "$module/disable" ] && continue
        [ -f "$module/remove" ] && continue
        # 模块级跳过挂载标记
        [ -f "$module/skip_mount" ] && continue
        for part in system vendor product system_ext odm oem; do
            src="$module/$part"
            [ -L "$src" ] && continue
            [ -d "$src" ] && echo "$src:/$part"
        done
    done
}

# 全部挂载对 = 普通模块 + 自定义
get_mount_pairs() {
    get_module_mount_pairs
    get_custom_mount_pairs
}

#以下为挂载执行层
# BRE 元字符转义: 路径用作 grep 模式前转义 . \ * [ , 防目录名中的点号等被当作通配符误匹配
regex_escape() {
    printf '%s' "$1" | sed -e 's/\\/\\\\/g' -e 's/\./\\./g' -e 's/\*/\\*/g' -e 's/\[/\\[/g'
}
# 清理函数
cleanup() {
    # 清理临时目录挂载
    for temp_dir in "$TMP_BASE"/magisk_bind_mount_*_$$; do
        if [ -d "$temp_dir" ] && grep -q " $(regex_escape "$temp_dir") " /proc/mounts 2>/dev/null; then
            umount "$temp_dir" 2>/dev/null
            rmdir "$temp_dir" 2>/dev/null
        fi
    done   
    # 清理临时文件
    rm -f "$TMP_BASE/magisk_parent_dirs_$$.txt" 2>/dev/null
    rm -f "$TMP_BASE/magisk_parent_dirs_$$.txt.unique" 2>/dev/null
    rm -f "$TMP_BASE"/magisk_files_$$_*.txt 2>/dev/null
    rm -f "$TMP_BASE"/magisk_parent_files_$$_*.txt 2>/dev/null
    rm -f "$TMP_BASE"/magisk_opaque_$$.txt 2>/dev/null
    rm -f "$TMP_BASE"/magisk_types_$$.txt 2>/dev/null
    rm -f "$TMP_BASE"/magisk_types_$$.new 2>/dev/null
    rm -f "$TMP_BASE"/magisk_group_buckets_$$.txt 2>/dev/null
    rm -f "$TMP_BASE"/magisk_wait_ok_$$.txt 2>/dev/null
    rm -f "$TMP_BASE"/magisk_wait_miss_$$.txt 2>/dev/null
    rm -f "$TMP_BASE"/magisk_status_$$.txt 2>/dev/null
    rm -f "$TMP_BASE"/magisk_pairs_$$.txt 2>/dev/null
    rm -f "$TMP_BASE"/magisk_seen_src_$$.txt 2>/dev/null
    rm -f "$TMP_BASE"/magisk_file_bind_$$.txt 2>/dev/null
    # FB_STAGE 若仍挂载(异常退出), 先卸载再清理(直接 rm 会删除被 bind 引用的 staged 内容);
    # umount 失败时保留现场, 不递归删除仍被挂载引用的内容
    if [ -d "$TMP_BASE/magisk_fb_stage_$$" ] && grep -q " $(regex_escape "$TMP_BASE/magisk_fb_stage_$$") " /proc/mounts 2>/dev/null; then
        if umount "$TMP_BASE/magisk_fb_stage_$$" 2>/dev/null && ! grep -q " $(regex_escape "$TMP_BASE/magisk_fb_stage_$$") " /proc/mounts 2>/dev/null; then
            rm -rf "$TMP_BASE"/magisk_fb_stage_$$ 2>/dev/null
        fi
    else
        rm -rf "$TMP_BASE"/magisk_fb_stage_$$ 2>/dev/null
    fi
}
# 注册清理函数, 确保脚本退出时清理资源
trap cleanup EXIT
# 信号处理: 清理后必须退出, 否则主流程会带着已删除的中间文件继续挂载
trap 'cleanup; exit 1' HUP INT TERM
# SELinux 上下文处理: 只标注"本次新增/替换的内容", 不整体改写副本。
# 暂存根目录(对应 bind 目标)套目标目录的标签; 原内容副本保留各自原有类型
# (整体 chcon -R 会把 /vendor 下的 vendor_file 等统一成父目录类型, 影响域访问)。
# 取不到目标标签时不做标注: 强贴 system_file 对 vendor/apex 等目标是错误标签。
# 输出目标目录的标签到 stdout, 供调用方逐项套用; 取不到则输出空串。
target_context() {
    [ "$(getenforce)" = "Enforcing" ] || { printf '%s' ""; return 0; }
    ctx=$(ls -Zd "$1" 2>/dev/null | awk '{print $1}')
    if [ -z "$ctx" ] || [ "$ctx" = "?" ]; then
        # 目标自身取不到时退到父目录标签, 再取不到就不标注
        pctx=$(ls -Zd "$(dirname "$1")" 2>/dev/null | awk '{print $1}')
        if [ -n "$pctx" ] && [ "$pctx" != "?" ]; then
            ctx="$pctx"
        else
            ctx=""
        fi
    fi
    printf '%s' "$ctx"
}
# whiteout 判定: 字符设备且主/次设备号均为 0(mknod c 0 0, Magisk/KSU 的删除标记)
# 符号链接不是 whiteout(即使其目标为字符设备, 链接本身应按内容保留)
is_whiteout() {
    [ -L "$1" ] && return 1
    [ -c "$1" ] || return 1
    [ "$(stat -c '%t%T' "$1" 2>/dev/null)" = "00" ] || return 1
    return 0
}
# opaque 目录判定: 目录带 trusted.overlay.opaque="y"(安装器 REPLACE 机制写入)
# 符号链接不是 opaque 目录(链接本身按 G 型保留, 不跟随其目标判定)
# getfattr 不可用或属性缺失时返回假, 仅降级为普通目录, 不影响其余挂载
is_opaque_dir() {
    [ -L "$1" ] && return 1
    [ -d "$1" ] || return 1
    getfattr -n trusted.overlay.opaque "$1" 2>/dev/null | grep -q 'trusted.overlay.opaque="y"'
}
# 在挂载对中为文件找最长前缀匹配, 输出 "src:tgt" 一行或无输出
# (经 $( ) 调用运行于子 shell, 内部变量不污染调用方)
find_pair_for() {
    best=""
    best_len=0
    for pair in $(cat "$PAIR_LIST"); do
        case "$pair" in
            \#*|'') continue ;;
        esac
        src="${pair%:*}"
        tgt="${pair#*:}"
        # 去首尾空白: 不能用 xargs(引号是 xargs 的语法字符, 含引号路径会报错变空)
        src=$(printf '%s' "$src" | sed 's/^[[:space:]]*//; s/[[:space:]]*$//')
        tgt=$(printf '%s' "$tgt" | sed 's/^[[:space:]]*//; s/[[:space:]]*$//')
        # 规范化: 合并连续斜杠并去尾斜杠(尾斜杠会使 file#$src/ 前缀换算失效)
        src=$(printf '%s' "$src" | sed 's#//*#/#g; s#/$##')
        tgt=$(printf '%s' "$tgt" | sed 's#//*#/#g; s#/$##')
        valid_pair_paths "$src" "$tgt" || continue
        if [ "${1#"$src"/}" != "$1" ] || [ "$1" = "$src" ]; then
            if [ "${#src}" -gt "$best_len" ]; then
                best="$src:$tgt"
                best_len=${#src}
            fi
        fi
    done
    [ -n "$best" ] && printf '%s\n' "$best"
}
# 路径合法性: 仅绝对路径; 根目录、点路径段与冒号均拒绝。
# 点路径段可绕过前缀/重叠判断并逃逸目标根, 冒号是挂载对分隔符。
valid_pair_paths() {
    [ -n "$1" ] && [ -n "$2" ] || return 1
    case "$1" in /*) ;; *) return 1 ;; esac
    case "$2" in /*) ;; *) return 1 ;; esac
    case "$1/" in */../*|*/./*) return 1 ;; esac
    case "$2/" in */../*|*/./*) return 1 ;; esac
    case "$1$2" in *:*) return 1 ;; esac
    return 0
}
# 为条目选择要构造并 bind 的目标父目录。
# 新增嵌套目录树时, 立即父目录在磁盘上不存在, 不能在只读目标上 mkdir;
# 若缺失的各级目录都由模块源树提供, 上移到最近已存在的目标祖先, 在组视图内创建。
# 若目标根本身尚未出现(如 /apex 未挂载), 保持原父目录, 仍走限时等待。
map_parent_dir() {
    mp_mount="$1"
    mp_tgt="$2"
    mp_src="$3"
    mp_parent=$(dirname "$mp_mount")
    mp_probe="$mp_parent"
    while [ ! -d "$mp_probe" ]; do
        [ "$mp_probe" = "$mp_tgt" ] && break
        mp_rel="${mp_probe#"$mp_tgt"/}"
        [ "$mp_rel" = "$mp_probe" ] && break
        [ -d "$mp_src/$mp_rel" ] || break
        mp_probe=$(dirname "$mp_probe")
    done
    if [ -d "$mp_probe" ]; then
        printf '%s\n' "$mp_probe"
    else
        printf '%s\n' "$mp_parent"
    fi
}
# 条目基础分类: F=替换(target 存在的文件) W=删除目录(空 bind, 无条件)
#               O=opaque 目录(内容 bind, 无条件) E=空文件 whiteout(开关开启)
#               H=whiteout 文件(开关关闭, 组语义) G=新增(需目录视图) S=跳过
# W/O 无条件: 其下的深层条目由 staged 吸收处理器统一构造(不再因冲突回退组)
classify() {
    if is_whiteout "$1"; then
        if [ -d "$2" ]; then
            echo W
        elif [ -f "$2" ]; then
            if [ "$EMPTY_FILE_WHITEOUT" = "1" ]; then echo E; else echo H; fi
        else
            echo S
        fi
    elif [ -L "$1" ]; then
        # 链接必须经组视图保留链接本身; 单文件 bind 会解析链接且无法创造新路径
        echo G
    elif [ -d "$1" ]; then
        if is_opaque_dir "$1"; then
            # opaque 新目录没有可 bind 的目标, 回退组视图创建; 已存在目录才走 O 遮蔽
            if [ -d "$2" ]; then echo O; else echo G; fi
        elif [ -d "$2" ]; then
            echo S
        else
            # 普通新目录(含空目录)也需组视图创建
            echo G
        fi
    elif [ -f "$2" ]; then
        echo F
    else
        echo G
    fi
}
# 创建临时文件存储父目录和文件映射; OPQ_LIST 记录 opaque/目录 whiteout 的目标路径
# TYPE_MAP 记录 file|base|target|absorbed_by 全量分类表(staged 吸收与桶型判定用)
PARENT_DIR_MAP="$TMP_BASE/magisk_parent_dirs_$$.txt"
OPQ_LIST="$TMP_BASE/magisk_opaque_$$.txt"
TYPE_MAP="$TMP_BASE/magisk_types_$$.txt"
GROUP_BUCKETS="$TMP_BASE/magisk_group_buckets_$$.txt"
# 父目录等待结果缓存(每个父目录只等待一次)
WAIT_OK="$TMP_BASE/magisk_wait_ok_$$.txt"
WAIT_MISS="$TMP_BASE/magisk_wait_miss_$$.txt"
# 逐条目挂载结果(WebUI 挂载状态): file|pair_src|pair_tgt|target_path|result|reason
STATUS_RAW="$TMP_BASE/magisk_status_$$.txt"
PAIR_LIST="$TMP_BASE/magisk_pairs_$$.txt"
PAIR_INDEX="$TMP_BASE/magisk_pair_index_$$.txt"
SEEN_SRC="$TMP_BASE/magisk_seen_src_$$.txt"
rm -f "$PARENT_DIR_MAP" "$OPQ_LIST" "$TYPE_MAP" "$GROUP_BUCKETS" "$WAIT_OK" "$WAIT_MISS" "$STATUS_RAW" "$PAIR_LIST" "$PAIR_INDEX" "$SEEN_SRC"
: > "$WAIT_OK"; : > "$WAIT_MISS"; : > "$STATUS_RAW"; : > "$PAIR_LIST"; : > "$PAIR_INDEX"; : > "$SEEN_SRC"
pair_index=0
# 有效挂载对只计算一次: 统一规范化/校验/物理重叠检查/同源去重后缓存。
# 收集与 find_pair_for 共用此表, 避免无效或被跳过的对仍参与最长前缀匹配,
# 同时避免逐条目重复扫描全部模块目录。
for pair in $(get_mount_pairs); do
    case "$pair" in
        \#*|'') continue ;;
    esac
    src="${pair%:*}"
    tgt="${pair#*:}"
    src=$(printf '%s' "$src" | sed 's/^[[:space:]]*//; s/[[:space:]]*$//')
    tgt=$(printf '%s' "$tgt" | sed 's/^[[:space:]]*//; s/[[:space:]]*$//')
    src=$(printf '%s' "$src" | sed 's#//*#/#g; s#/$##')
    tgt=$(printf '%s' "$tgt" | sed 's#//*#/#g; s#/$##')
    valid_pair_paths "$src" "$tgt" || continue
    [ -d "$src" ] || continue
    case "$pair" in
        *\|*) continue ;;
    esac
    # 同源多目标无法按 file 唯一换算, 仅保留首个有效对(普通模块优先于自定义对)
    grep -qxF "$src" "$SEEN_SRC" && continue
    # 已存在的符号链接按物理路径检测重叠; 不存在的目标保留词法路径兜底
    src_check=$(readlink -f "$src" 2>/dev/null)
    tgt_check=$(readlink -f "$tgt" 2>/dev/null)
    [ -n "$src_check" ] || src_check="$src"
    [ -n "$tgt_check" ] || tgt_check="$tgt"
    src_esc=$(regex_escape "$src_check")
    tgt_esc=$(regex_escape "$tgt_check")
    if echo "$src_check" | grep -q "^$tgt_esc/" || echo "$tgt_check" | grep -q "^$src_esc/" || [ "$src_check" = "$tgt_check" ]; then
        continue
    fi
    echo "$src" >> "$SEEN_SRC"
    echo "$src:$tgt" >> "$PAIR_LIST"
    echo "$pair_index|$src" >> "$PAIR_INDEX"
    pair_index=$((pair_index + 1))
done
for pair in $(cat "$PAIR_LIST"); do
    # PAIR_LIST 已完成统一校验/规范化/去重, 此处只做收集
    src="${pair%:*}"
    tgt="${pair#*:}"
    # 收集文件、字符设备(whiteout)、目录与符号链接(链接按内容保留)
    SRC_TEMP_FILE="$TMP_BASE/magisk_files_$$_$(echo "$src" | tr '/' '_' | tr -C '[:alnum:]_' '_').txt"
    find "$src" \( -type f -o -type c -o -type d -o -type l \) > "$SRC_TEMP_FILE"
    while IFS= read -r file; do
        [ -z "$file" ] && continue
        # 排除源目录自身
        [ "$file" = "$src" ] && continue
        # 文件名含 | 会破坏 MAP 的字段切分, 跳过(与挂载对的 | 检查同因)
        case "$file" in
            *\|*) continue ;;
        esac
        rel_path="${file#"$src"/}"
        # 只处理该文件的规范挂载对(最长前缀); 嵌套源时由更长的对负责, 避免父桶与目标不一致
        canonical=$(find_pair_for "$file")
        [ -n "$canonical" ] || continue
        csrc="${canonical%:*}"
        ctgt="${canonical#*:}"
        [ "$csrc" = "$src" ] || continue
        mount_point="$ctgt/$rel_path"
        parent_dir=$(map_parent_dir "$mount_point" "$ctgt" "$csrc")
        # 等待父目录出现(每个父目录只等待一次, 结果缓存;
        # 防同一缺失父目录下多文件反复等待导致开机阻塞时间按文件数累乘)
        # 超时记录用规范化后的 src/tgt, 与 bind 侧记录保持同组(否则分组 id 分裂)
        if grep -qxF "$parent_dir" "$WAIT_MISS"; then
            # 缓存的是"上次等待超时"; 目录可能已在等待结束后出现, 先复查再判定
            if [ -d "$parent_dir" ]; then
                # 固定字符串重建, 不用 sed 正则(路径含 . * [ 会误删其他行)
                grep -vxF "$parent_dir" "$WAIT_MISS" > "$WAIT_MISS.new" 2>/dev/null && mv "$WAIT_MISS.new" "$WAIT_MISS"
                echo "$parent_dir" >> "$WAIT_OK"
            else
                echo "$file|$src|$tgt|$mount_point|fail|parent dir timeout" >> "$STATUS_RAW"
                continue
            fi
        fi
        if ! grep -qxF "$parent_dir" "$WAIT_OK"; then
            count=0
            while [ ! -d "$parent_dir" ] && [ $count -lt 100 ]; do
                sleep 0.1
                count=$((count + 1))
            done
            # 以目录当前是否存在判定成败, 不只看计数(第 100 次 sleep 后目录出现也算成功)
            if [ ! -d "$parent_dir" ]; then
                echo "$parent_dir" >> "$WAIT_MISS"
                echo "$file|$src|$tgt|$mount_point|fail|parent dir timeout" >> "$STATUS_RAW"
                continue
            fi
            echo "$parent_dir" >> "$WAIT_OK"
        elif [ ! -d "$parent_dir" ]; then
            # 已等待过且当时存在, 此刻又消失(开机早期目录被撤): 同样按超时记, 不静默丢
            echo "$file|$src|$tgt|$mount_point|fail|parent dir missing" >> "$STATUS_RAW"
            continue
        fi
        # 将父目录和文件信息存储到临时文件
        echo "$parent_dir|$file" >> "$PARENT_DIR_MAP"
        # opaque 目录: 记录其目标路径, 分组阶段据此跳过其子级组的原内容复制
        # (否则子级组会从原目标重新复制内容, bind 叠加后 opaque 失效)
        if [ -d "$file" ] && is_opaque_dir "$file"; then
            echo "$mount_point" >> "$OPQ_LIST"
        fi
        # 目录 whiteout(字符设备且目标为目录)走组时同理: 子级组不得复制原内容,
        # 否则删除会被子级组的重新复制穿透(同 opaque 穿透问题)。
        # 无冲突时目录 whiteout 直接空 bind, 其下无子级组, 此记录无副作用
        if is_whiteout "$file" && [ -d "$mount_point" ]; then
            echo "$mount_point" >> "$OPQ_LIST"
        fi
    done < "$SRC_TEMP_FILE"
    rm -f "$SRC_TEMP_FILE"
done
# 按父目录分组处理文件
if [ -f "$PARENT_DIR_MAP" ]; then
    # 文件级 bind 条目表(纯替换组)
    FILE_BIND_MAP="$TMP_BASE/magisk_file_bind_$$.txt"
    : > "$FILE_BIND_MAP"
    # ---- 全量分类表: 逐条目计算 base 类型与目标路径 ----
    while IFS= read -r pline; do
        [ -z "$pline" ] && continue
        pfile=$(echo "$pline" | cut -d'|' -f2)
        ppair=$(find_pair_for "$pfile")
        [ -z "$ppair" ] && continue
        psrc="${ppair%:*}"
        ptgt="${ppair#*:}"
        ptarget="$ptgt/${pfile#"$psrc"/}"
        # 记录条目所属挂载对与该对在 PAIR_LIST 中的序号(模块顺序: 后者胜)
        pidx=$(awk -F'|' -v s="$psrc" '$2 == s { print $1; exit }' "$PAIR_INDEX")
        echo "$pfile|$(classify "$pfile" "$ptarget")|$ptarget|$psrc|$ptgt|$pidx" >> "$TYPE_MAP"
    done < "$PARENT_DIR_MAP"
    # ---- absorbed_by 标注(最深 W/O 根) + 取消传播 + 组桶判定(awk 一次完成) ----
    # 吸收语义: 落在 W/O 根 target 之下的条目改由该根的 staged 统一构造, 不独立 bind
    # 取消传播: 根所在桶需走组时, 根及其吸收闭包全部取消(回退组语义保证正确性)
    awk -F'|' -v gb="$GROUP_BUCKETS" '
        { n++; files[n]=$1; base[n]=$2; tgt[n]=$3; psrc[n]=$4; ptgt[n]=$5; pidx[n]=$6
          if ($2=="W" || $2=="O") { roots[++nr]=$3; isroot[n]=1 }
          # 目标路径深度(按 / 计数): 吸收链上父根的深度必然小于子根
          d=gsub(/\//, "/", tgt[n]); depth[n]=d
          if (d > maxdepth) maxdepth=d
        }
        END {
          # absorbed_by: 最深根(排除自身)
          for (i=1;i<=n;i++) {
            best=""; bl=0
            for (j=1;j<=nr;j++) {
              if (tgt[i] != roots[j] && index(tgt[i], roots[j] "/") == 1 && length(roots[j]) > bl) {
                best=roots[j]; bl=length(roots[j])
              }
            }
            ab[i]=best
          }
          # 初始组桶: 桶内存在未被吸收且 base 为 G/H 的条目
          for (i=1;i<=n;i++) {
            p=tgt[i]; sub(/\/[^\/]*$/, "", p)
            if (ab[i]=="" && (base[i]=="G" || base[i]=="H")) gbset[p]=1
          }
          # 取消闭包: 组桶内的独立 W/O 根 → 其吸收链全部取消
          # 注意用 (p in gbset) 存在性测试: 直接读 gbset[p] 会把该键创建进数组(awk 引用即创建),
          # 导致 for-in 把空值键当作组桶输出
          for (i=1;i<=n;i++) {
            p=tgt[i]; sub(/\/[^\/]*$/, "", p)
            if (ab[i]=="" && isroot[i] && (p in gbset)) { rm[i]=1; rmtgt[tgt[i]]=1 }
          }
          # 沿吸收链向下传播: 父根的取消状态按路径深度升序传递(父深度更小, 先于子算出)。
          # 单遍深度序即可覆盖任意嵌套层级, 不必反复扫描全表(原实现最坏 O(n^3))
          for (d=1; d<=maxdepth; d++) {
            for (i=1;i<=n;i++) {
              if (depth[i] != d) continue
              if (ab[i] == "") continue
              if (rmtgt[ab[i]]) { rm[i]=1; rmtgt[tgt[i]]=1 }
            }
          }
          # 取消条目 G 化(回退组语义: 由组逻辑+OPQ 保护兜底, 防 DEFER bind ENOENT 丢失深层条目)
          for (i=1;i<=n;i++) if (rm[i]) { base[i]="G"; ab[i]="" }
          # 重算组桶(G 化后的 G/H 条目拉其桶走组)
          for (i=1;i<=n;i++) {
            p=tgt[i]; sub(/\/[^\/]*$/, "", p)
            if (ab[i]=="" && (base[i]=="G" || base[i]=="H")) gbset[p]=1
          }
          # 输出: TYPE_MAP 走 stdout(外层重定向 .new, 避免读写同名文件)
          # 字段: file|base|target|absorbed_by|pair_src|pair_tgt|pair_index
          for (i=1;i<=n;i++) {
            print files[i] "|" base[i] "|" tgt[i] "|" (ab[i]=="" ? "" : ab[i]) "|" psrc[i] "|" ptgt[i] "|" pidx[i]
          }
          for (p in gbset) print p > gb
        }
    ' "$TYPE_MAP" > "$TMP_BASE/magisk_types_$$.new" 2>/dev/null
    mv "$TMP_BASE/magisk_types_$$.new" "$TYPE_MAP"
    [ -s "$GROUP_BUCKETS" ] || : > "$GROUP_BUCKETS"
    # 获取唯一父目录列表
    cut -d'|' -f1 "$PARENT_DIR_MAP" | sort | uniq > "$PARENT_DIR_MAP.unique"
    # 遍历每个父目录
    counter=0
    while IFS= read -r parent_dir; do
        [ -z "$parent_dir" ] && continue
        counter=$((counter + 1))
        # 检查该父目录是否有需要处理的文件
        parent_esc=$(regex_escape "$parent_dir")
        file_count=$(grep -c "^$parent_esc|" "$PARENT_DIR_MAP" 2>/dev/null)
        if [ "$file_count" -eq 0 ]; then
            continue
        fi
        # 生成本组条目文件
        GRP_FILES="$TMP_BASE/magisk_parent_files_$$_$(echo "$parent_dir" | tr '/' '_')_${counter}.txt"
        grep "^$parent_esc|" "$PARENT_DIR_MAP" > "$GRP_FILES"
        # 桶型已在分组前全局判定(GROUP_BUCKETS): 组桶走组逻辑;
        # 非组桶条目按 TYPE_MAP 分类写入延后表, absorbed_by 非空的条目(A 型)
        # 落在 W/O 根之下, 由该根的 staged 吸收处理器统一构造, 不独立 bind
        # (-F 固定字符串匹配: 目录名含 . 或 [ 等 BRE 元字符时不能当正则用)
        if ! grep -qxF "$parent_dir" "$GROUP_BUCKETS"; then
            while IFS= read -r line; do
                [ -z "$line" ] && continue
                file=$(echo "$line" | cut -d'|' -f2)
                # TYPE_MAP 字段: file|base|target|absorbed_by|pair_src|pair_tgt|pair_index
                tm=$(awk -F'|' -v f="$file" '$1 == f { print $2 "|" $3 "|" $4; exit }' "$TYPE_MAP")
                [ -z "$tm" ] && continue
                base_t="${tm%%|*}"
                rest="${tm#*|}"
                target="${rest%%|*}"
                abs_by="${rest#*|}"
                [ -n "$abs_by" ] && continue
                [ "$base_t" = "S" ] || [ "$base_t" = "H" ] && continue
                echo "$base_t|$file|$target" >> "$FILE_BIND_MAP"
            done < "$GRP_FILES"
            rm -f "$GRP_FILES"
            continue
        fi
        # 创建临时目录并挂载tmpfs以解决权限问题
        TEMP_DIR="$TMP_BASE/magisk_bind_mount_$(echo "$parent_dir" | tr '/' '_')_${counter}_$$"
        rm -rf "$TEMP_DIR"
        mkdir -p "$TEMP_DIR"
        chmod 700 "$TEMP_DIR" 2>/dev/null
        # 规范硬性要求: 挂载 source 必须为 KSU, 由此派生的 bind 挂载继承该标识。
        # tmpfs 挂载失败必须跳过本桶: 退化为普通目录 bind 会丢失 KSU 标识(devname 变为 /data 设备)
        if ! mount -t tmpfs KSU "$TEMP_DIR" 2>/dev/null; then
            while IFS= read -r sline; do
                sfile=$(echo "$sline" | cut -d'|' -f2)
                # 与组 bind 记录一致: 被吸收条目由 DEFER 根结果统一记录
                sab=$(awk -F'|' -v f="$sfile" '$1 == f { print $4; exit }' "$TYPE_MAP")
                [ -n "$sab" ] && continue
                spair=$(find_pair_for "$sfile")
                ssrc="${spair%:*}"
                stgt="${spair#*:}"
                echo "$sfile|$ssrc|$stgt|$stgt/${sfile#"$ssrc"/}|fail|tmpfs mount failed" >> "$STATUS_RAW"
            done < "$GRP_FILES"
            rm -f "$GRP_FILES"
            rm -rf "$TEMP_DIR"
            continue
        fi
        # 目标父目录落在 opaque 目录之下时, 不复制原内容(opaque 目录只保留模块内容)
        [ -f "$OPQ_LIST" ] || : > "$OPQ_LIST"
        copy_orig=1
        while IFS= read -r opq_path; do
            [ -z "$opq_path" ] && continue
            case "$parent_dir/" in "$opq_path"/*) copy_orig=0; break ;;
            esac
        done < "$OPQ_LIST"
        # 祖先目录整树复制进 tmpfs(=RAM): 超过上限就不挂并如实记失败,
        # 避免把设备内存吃光(OOM 会让开机后的系统不稳定, 比不挂更糟)
        staging_failed=0
        if [ "$copy_orig" = "1" ] && [ -d "$parent_dir" ]; then
            size_kb=$(du -sk "$parent_dir" 2>/dev/null | awk '{print $1}')
            if [ -n "$size_kb" ] && [ "$size_kb" -gt "$MAX_GROUP_COPY_KB" ]; then
                staging_failed=2
            else
                cp -a "$parent_dir"/. "$TEMP_DIR" 2>/dev/null || staging_failed=1
            fi
        fi
        # SELinux: 暂存根(对应 bind 目标)套目标标签; 模块提供的部分逐项套同一标签;
        # 原内容副本保持各自原有类型(不整体 chcon -R)
        grp_ctx=$(target_context "$parent_dir")
        [ -n "$grp_ctx" ] && chcon "$grp_ctx" "$TEMP_DIR" 2>/dev/null
        # 处理该父目录下的所有文件(GRP_FILES 已在桶裁决前生成)
        while IFS= read -r line; do
            [ -z "$line" ] && continue
            file=$(echo "$line" | cut -d'|' -f2)
            # 获取源目录和目标目录(最长前缀匹配, 防 /a 与 /a/b 两对并存时文件被短前缀抢先错位)
            pair=$(find_pair_for "$file")
            matched_src="${pair%:*}"
            matched_tgt="${pair#*:}"
            # 如果找到了匹配的源目录
            if [ -n "$matched_src" ]; then
                rel_path="${file#"$matched_src"/}"
                mount_point="$matched_tgt/$rel_path"
                # 计算文件在父目录中的相对路径
                file_rel_path="${mount_point#"$parent_dir"/}"
                temp_mount_point="$TEMP_DIR/$file_rel_path"
                if is_whiteout "$file"; then
                    if [ -d "$temp_mount_point" ]; then
                        # 目录 whiteout: 清空重建(保留空目录, 深层条目可继续叠加,
                        # 与 W 型空 bind 语义一致; 物理删除会使子级组 bind 因 ENOENT 失败)
                        rm -rf "$temp_mount_point" 2>/dev/null || staging_failed=1
                        mkdir -p "$temp_mount_point" 2>/dev/null || staging_failed=1
                    else
                        if [ "$EMPTY_FILE_WHITEOUT" = "1" ]; then
                            # 开关开启: 文件 whiteout 显示为 0 字节空文件(与 E 型 bind 语义一致)
                            : > "$temp_mount_point" 2>/dev/null || staging_failed=1
                        else
                            # 文件 whiteout: 从副本中删除对应文件, 等效删除系统文件
                            rm -f "$temp_mount_point" 2>/dev/null || staging_failed=1
                        fi
                    fi
                elif [ -L "$file" ]; then
                    # 链接按链接本身替换; 目标副本若已存在须先移除, 防止 cp 跟随目标链接
                    mkdir -p "$TEMP_DIR/$(dirname "$file_rel_path")" 2>/dev/null || staging_failed=1
                    rm -rf "$temp_mount_point" 2>/dev/null || staging_failed=1
                    cp -a "$file" "$temp_mount_point" 2>/dev/null || staging_failed=1
                    # 模块提供的内容套目标标签(仅新增/替换的部分, 原内容副本不动)
                    [ -n "$grp_ctx" ] && chcon -R "$grp_ctx" "$temp_mount_point" 2>/dev/null
                elif [ -d "$file" ]; then
                    if is_opaque_dir "$file"; then
                        # opaque 目录: 清空副本中对应目录并重建, 目标目录只保留模块内容
                        rm -rf "$temp_mount_point" 2>/dev/null || staging_failed=1
                        mkdir -p "$temp_mount_point" 2>/dev/null || staging_failed=1
                        [ -n "$grp_ctx" ] && chcon -R "$grp_ctx" "$temp_mount_point" 2>/dev/null
                    elif [ ! -d "$temp_mount_point" ]; then
                        # 普通新目录: 在组视图内创建(含空目录); 已存在目录保持合并语义
                        rm -rf "$temp_mount_point" 2>/dev/null || staging_failed=1
                        mkdir -p "$TEMP_DIR/$(dirname "$file_rel_path")" 2>/dev/null || staging_failed=1
                        cp -a "$file" "$temp_mount_point" 2>/dev/null || staging_failed=1
                        [ -n "$grp_ctx" ] && chcon -R "$grp_ctx" "$temp_mount_point" 2>/dev/null
                    fi
                else
                    # 普通文件/非 whiteout 设备: 先移除不同类型旧目标, 防 cp 跟随链接或落入目录
                    mkdir -p "$TEMP_DIR/$(dirname "$file_rel_path")" 2>/dev/null || staging_failed=1
                    if [ -d "$temp_mount_point" ] && [ ! -L "$temp_mount_point" ]; then
                        rm -rf "$temp_mount_point" 2>/dev/null || staging_failed=1
                    else
                        rm -f "$temp_mount_point" 2>/dev/null || staging_failed=1
                    fi
                    cp -a "$file" "$temp_mount_point" 2>/dev/null || staging_failed=1
                    [ -n "$grp_ctx" ] && chcon -R "$grp_ctx" "$temp_mount_point" 2>/dev/null
                fi
            fi
        done < "$GRP_FILES"
        # 执行绑定挂载; 记录本组条目结果(WebUI 挂载状态)
        # 必须直接判断 mount 的返回值: 先赋值再读 $? 拿到的是赋值结果, 失败会被记成成功
        if [ "$staging_failed" = "2" ]; then
            # 祖先目录过大: 不复制不 bind(如实记录, 避免 tmpfs 撑爆内存)
            grp_result=fail
            grp_reason="ancestor too large (${size_kb}KB > ${MAX_GROUP_COPY_KB}KB)"
            umount "$TEMP_DIR" 2>/dev/null
            rmdir "$TEMP_DIR" 2>/dev/null
            rm -rf "$TEMP_DIR" 2>/dev/null
        elif [ "$staging_failed" = "1" ]; then
            # 构造不完整: 不 bind(半成品视图会遮住目标原有内容), 整组记失败
            grp_result=fail
            grp_reason="staging failed"
            umount "$TEMP_DIR" 2>/dev/null
            rmdir "$TEMP_DIR" 2>/dev/null
            rm -rf "$TEMP_DIR" 2>/dev/null
        elif mount -o bind "$TEMP_DIR" "$parent_dir" 2>/dev/null; then
            grp_result=ok
            grp_reason=""
        else
            grp_result=fail
            grp_reason="group bind failed"
        fi
        while IFS= read -r sline; do
            sfile=$(echo "$sline" | cut -d'|' -f2)
            # 被吸收条目(A 型)不记组结果: 其最终视图由吸收根的 staged 构造,
            # 由 DEFER 的吸收批量记录, 这里记会产生同一条目的双记录
            sab=$(awk -F'|' -v f="$sfile" '$1 == f { print $4; exit }' "$TYPE_MAP")
            [ -n "$sab" ] && continue
            spair=$(find_pair_for "$sfile")
            ssrc="${spair%:*}"
            stgt="${spair#*:}"
            echo "$sfile|$ssrc|$stgt|$stgt/${sfile#"$ssrc"/}|$grp_result|$grp_reason" >> "$STATUS_RAW"
        done < "$GRP_FILES"
        rm -f "$GRP_FILES"
        # 清理临时目录
        umount "$TEMP_DIR" 2>/dev/null
        rmdir "$TEMP_DIR" 2>/dev/null
    done < "$PARENT_DIR_MAP.unique"
    # staged 吸收处理器: 将 absorbed_by=root 的条目构造进 staged_dir。
#   F/G=cp, E=0 字节, H=rm, W/O=清空重建+递归吸收其下条目
# 用位置参数 $1/$2 表示本层根与 staged 目录: 递归调用会覆盖同名全局变量,
# 用全局变量会让外层在递归返回后继续按子根比较, 漏装外层条目。
# $3 为根所属挂载对序号: 只回放序号不早于根的条目(模块顺序, 后者胜)。
# 构造失败置 ABS_STAGE_FAILED=1(全局, 递归任一层失败都会传回调用方):
# 半成品视图 bind 上去会遮住目标原有内容, 必须整根失败而不是挂半成品。
apply_absorbed() {
    while IFS= read -r abs_line; do
        [ -z "$abs_line" ] && continue
        abs_file=$(echo "$abs_line" | cut -d'|' -f1)
        abs_base=$(echo "$abs_line" | cut -d'|' -f2)
        abs_target=$(echo "$abs_line" | cut -d'|' -f3)
        abs_ab=$(echo "$abs_line" | cut -d'|' -f4)
        abs_pidx=$(echo "$abs_line" | cut -d'|' -f7)
        [ "$abs_ab" != "$1" ] && continue
        # 早于根的模块内容不应被根的删除/遮蔽重新带回
        [ -n "$3" ] && [ -n "$abs_pidx" ] && [ "$abs_pidx" -lt "$3" ] && continue
        abs_rel="${abs_target#"$1"/}"
        abs_dst="$2/$abs_rel"
        case "$abs_base" in
            F|G)
                mkdir -p "$(dirname "$abs_dst")" 2>/dev/null || ABS_STAGE_FAILED=1
                if [ -d "$abs_file" ] && [ ! -L "$abs_file" ]; then
                    # 新目录已存在则保持合并; 不存在才复制, 避免 cp 将目录嵌进同名目录
                    if [ ! -d "$abs_dst" ]; then
                        rm -rf "$abs_dst" 2>/dev/null || ABS_STAGE_FAILED=1
                        cp -a "$abs_file" "$abs_dst" 2>/dev/null || ABS_STAGE_FAILED=1
                    fi
                else
                    # 文件与链接按后处理者胜替换, 先移除旧目标防 cp 跟随链接
                    rm -rf "$abs_dst" 2>/dev/null || ABS_STAGE_FAILED=1
                    cp -a "$abs_file" "$abs_dst" 2>/dev/null || ABS_STAGE_FAILED=1
                fi ;;
            E)
                # 父目录可能在 staged 中间层缺失(深层 E 且模块树未提供中间目录)
                mkdir -p "$(dirname "$abs_dst")" 2>/dev/null || ABS_STAGE_FAILED=1
                : > "$abs_dst" 2>/dev/null || ABS_STAGE_FAILED=1 ;;
            H)
                rm -f "$abs_dst" 2>/dev/null || ABS_STAGE_FAILED=1 ;;
            O)
                rm -rf "$abs_dst" 2>/dev/null || ABS_STAGE_FAILED=1
                mkdir -p "$abs_dst" 2>/dev/null || ABS_STAGE_FAILED=1
                cp -a "$abs_file"/. "$abs_dst"/ 2>/dev/null || ABS_STAGE_FAILED=1
                # 模块树里的 whiteout 字符设备不得进入视图(cp -a 整树会把设备原样复制, 设备≠删除)
                find "$abs_dst" -type c -exec rm -f {} \; 2>/dev/null
                apply_absorbed "$abs_target" "$abs_dst" "$abs_pidx" ;;
            W)
                rm -rf "$abs_dst" 2>/dev/null || ABS_STAGE_FAILED=1
                mkdir -p "$abs_dst" 2>/dev/null || ABS_STAGE_FAILED=1
                apply_absorbed "$abs_target" "$abs_dst" "$abs_pidx" ;;
        esac
    done < "$TYPE_MAP"
}
    # 文件级 bind(纯替换组): 经 source=KSU 的 tmpfs 中转后逐文件 bind。
    # 中转原因: 直接 bind 模块文件的 devname 是 /data 设备名, 丢失 KSU 标识;
    # 复制进 KSU tmpfs 再 bind, devname 继承为 KSU, 内存代价仅为该文件本身。
    if [ -s "$FILE_BIND_MAP" ]; then
        FB_STAGE="$TMP_BASE/magisk_fb_stage_$$"
        rm -rf "$FB_STAGE"
        mkdir -p "$FB_STAGE"
        chmod 700 "$FB_STAGE" 2>/dev/null
        mount -t tmpfs KSU "$FB_STAGE" 2>/dev/null
        if [ $? -ne 0 ]; then
            # tmpfs 挂载失败: 丢弃整个 DEFER 批次(退化为普通目录 bind 会丢失 KSU 标识)
            while IFS= read -r line; do
                [ -z "$line" ] && continue
                fb_file=$(echo "$line" | cut -d'|' -f2)
                fb_pair=$(find_pair_for "$fb_file")
                echo "$fb_file|${fb_pair%:*}|${fb_pair#*:}|$(echo "$line" | cut -d'|' -f3)|fail|stage tmpfs mount failed" >> "$STATUS_RAW"
            done < "$FILE_BIND_MAP"
            rm -rf "$FB_STAGE" 2>/dev/null
        else
        fb_n=0
        while IFS= read -r line; do
            [ -z "$line" ] && continue
            fb_type=$(echo "$line" | cut -d'|' -f1)
            file=$(echo "$line" | cut -d'|' -f2)
            target=$(echo "$line" | cut -d'|' -f3)
            fb_pair=$(find_pair_for "$file")
            fb_src="${fb_pair%:*}"
            fb_tgt="${fb_pair#*:}"
            fb_pidx=$(awk -F'|' -v s="$fb_src" '$2 == s { print $1; exit }' "$PAIR_INDEX")
            if [ "$fb_type" = "F" ]; then
                # 目录组视图先行: 目标已被 whiteout 删除或不存在时跳过, 语义=后处理者胜
                if [ ! -f "$target" ]; then
                    echo "$file|$fb_src|$fb_tgt|$target|fail|target gone before bind" >> "$STATUS_RAW"
                    continue
                fi
                fb_n=$((fb_n + 1))
                fb_staged="$FB_STAGE/f_$fb_n"
                cp -a "$file" "$fb_staged" 2>/dev/null
                # bind 前取原目标 context, 使视图上下文与原生一致
                fb_ctx=$(ls -Zd "$target" 2>/dev/null | awk '{print $1}')
                if [ -n "$fb_ctx" ] && [ "$fb_ctx" != "?" ]; then
                    chcon "$fb_ctx" "$fb_staged" 2>/dev/null
                fi
                mount -o bind "$fb_staged" "$target" 2>/dev/null
                if [ $? -eq 0 ]; then
                    echo "$file|$fb_src|$fb_tgt|$target|ok|" >> "$STATUS_RAW"
                else
                    echo "$file|$fb_src|$fb_tgt|$target|fail|file bind failed" >> "$STATUS_RAW"
                fi
            elif [ "$fb_type" = "E" ]; then
                # 空文件 whiteout(开关开启): 目标显示为 0 字节文件, 免复制父目录
                if [ ! -f "$target" ]; then
                    echo "$file|$fb_src|$fb_tgt|$target|fail|target gone before bind" >> "$STATUS_RAW"
                    continue
                fi
                fb_n=$((fb_n + 1))
                fb_staged="$FB_STAGE/f_$fb_n"
                : > "$fb_staged" 2>/dev/null
                fb_ctx=$(target_context "$target")
                if [ -n "$fb_ctx" ]; then
                    chcon "$fb_ctx" "$fb_staged" 2>/dev/null
                fi
                if mount -o bind "$fb_staged" "$target" 2>/dev/null; then
                    echo "$file|$fb_src|$fb_tgt|$target|ok|" >> "$STATUS_RAW"
                else
                    echo "$file|$fb_src|$fb_tgt|$target|fail|empty bind failed" >> "$STATUS_RAW"
                fi
            elif [ "$fb_type" = "W" ] || [ "$fb_type" = "O" ]; then
                # 目录级 bind 遮蔽: W=空目录(删除目录, 内存 O(1)),
                # O=模块内容(opaque 替换, 内存 O(模块内容)), 不复制原目录内容;
                # 其下的深层条目(异树/同树)由 staged 吸收处理器统一构造, 一个 bind 完成
                if [ ! -d "$target" ]; then
                    echo "$file|$fb_src|$fb_tgt|$target|fail|target gone before bind" >> "$STATUS_RAW"
                    continue
                fi
                fb_n=$((fb_n + 1))
                fb_staged="$FB_STAGE/d_$fb_n"
                mkdir -p "$fb_staged" || ABS_STAGE_FAILED=1
                if [ "$fb_type" = "O" ]; then
                    cp -a "$file"/. "$fb_staged" 2>/dev/null || ABS_STAGE_FAILED=1
                    # 模块树里的 whiteout 字符设备不得进入视图(cp -a 整树会把设备原样复制, 设备≠删除)
                    find "$fb_staged" -type c -exec rm -f {} \; 2>/dev/null
                fi
                ABS_STAGE_FAILED=0
                apply_absorbed "$target" "$fb_staged" "$fb_pidx"
                # 暂存内容全部来自模块, 整树套目标标签是正确的
                fb_ctx=$(target_context "$target")
                if [ -n "$fb_ctx" ]; then
                    chcon -R "$fb_ctx" "$fb_staged" 2>/dev/null
                fi
                if [ "$ABS_STAGE_FAILED" = "1" ]; then
                    # staged 构造不完整: 不 bind(半成品视图会遮住目标原有内容), 整根记失败
                    wo_res=fail
                    wo_reason="staging failed"
                elif mount -o bind "$fb_staged" "$target" 2>/dev/null; then
                    wo_res=ok
                    wo_reason=""
                else
                    wo_res=fail
                    wo_reason="dir bind failed"
                fi
                echo "$file|$fb_src|$fb_tgt|$target|$wo_res|$wo_reason" >> "$STATUS_RAW"
                # 吸收条目随根 bind 的结果计(staged 构造在根 bind 前完成)
                # 按目标前缀取全部后代(含嵌套根之下), 并使用条目自身的挂载对
                awk -F'|' -v r="$target" -v res="$wo_res" -v why="$wo_reason" '
                    index($3, r "/") == 1 && $4 != "" {
                        print $1 "|" $5 "|" $6 "|" $3 "|" res "|" why
                    }
                ' "$TYPE_MAP" >> "$STATUS_RAW"
            fi
        done < "$FILE_BIND_MAP"
        umount "$FB_STAGE" 2>/dev/null
        rmdir "$FB_STAGE" 2>/dev/null
        fi
    fi
    rm -f "$FILE_BIND_MAP"
    # 清理临时文件
    rm -f "$PARENT_DIR_MAP" "$PARENT_DIR_MAP.unique"
fi
# 生成本次开机的挂载状态文件(WebUI 按模块/挂载对分组展示, 点击组可看逐条目路径与结果)
# 放在挂载块之外: 全部条目超时(PARENT_DIR_MAP 为空)时也要写出状态
{
    echo "# meta-bindmount 挂载状态(本次开机, 每次开机覆写)"
    echo "# group_type|group_id|source|target|path|result|reason"
    echo "# group_type: m=模块(m, id 为模块目录名) / c=自定义挂载对(id 为 源:目标)"
    if [ -s "$STATUS_RAW" ]; then
        awk -F'|' -v md="$MODULES_DIR/" '
            {
                sfile=$1; ssrc=$2; stgt=$3; spath=$4; sres=$5; swhy=$6
                gtype="c"; gid=ssrc ":" stgt
                # 只有与自动模块分区对完全匹配才按模块分组;
                # 自定义对即使源位于模块目录下(如 meta-bindmount/apex)仍属自定义对
                if (index(ssrc, md) == 1) {
                    rel=substr(ssrc, length(md)+1)
                    part=rel; sub(/^[^\/]+\//, "", part)
                    if (rel ~ /^[^\/]+\/(system|vendor|product|system_ext|odm|oem)$/ && stgt == "/" part) {
                        gtype="m"
                        gid=rel; sub(/\/.*/, "", gid)
                    }
                }
                print gtype "|" gid "|" ssrc "|" stgt "|" spath "|" sres "|" swhy
            }
        ' "$STATUS_RAW"
    else
        echo "# (本次开机无挂载条目)"
    fi
} > "$MODDIR/mount_status.txt.tmp" 2>/dev/null && mv -f "$MODDIR/mount_status.txt.tmp" "$MODDIR/mount_status.txt" 2>/dev/null || {
    # 写入失败时移除旧状态, 防止 WebUI 把上一开机的结果当成本次
    rm -f "$MODDIR/mount_status.txt" "$MODDIR/mount_status.txt.tmp" 2>/dev/null
}
#挂载执行层结束
