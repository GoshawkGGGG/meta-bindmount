#!/system/bin/sh
# 元模块安装脚本(被 ksud 内置安装器 source 执行, 仅安装元模块自身时运行)

# 仅允许在 KernelSU 环境安装
if [ "$KSU" != "true" ]; then
    abort "! 此包是 KernelSU 元模块(metamodule), 请通过 KernelSU Manager 或 ksud 安装"
fi

ui_print "- 元模块: meta-bindmount (文件级 tmpfs+bind 挂载引擎)"
ui_print "- 安装后本设备的全部模块挂载将由它执行, 重启后生效"
ui_print "- KernelSU 同一时间只允许一个元模块:"
ui_print "    若已安装 meta-overlayfs 等, 请先卸载旧元模块并重启, 再安装本模块"
ui_print "    切换前还需卸载普通模块, 安装本模块后重装, 避免重复挂载"
ui_print "- 引擎按操作类型分流: 替换/目录删除走逐条目 bind, 仅含新增/删除文件的混合目录整体复制到 tmpfs"
ui_print "- 含 WebUI: 安装后在管理器模块页点开本模块, 可视化管理自定义挂载对"

set_perm "$MODPATH/metamount.sh" 0 0 0755
set_perm "$MODPATH/customize.sh" 0 0 0755
