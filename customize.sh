#!/system/bin/sh
# 元模块安装脚本(被 ksud 内置安装器 source 执行, 仅安装元模块自身时运行)

# 仅允许在 KernelSU 环境安装
if [ "$KSU" != "true" ]; then
    abort "! 此包是 KernelSU 元模块(metamodule), 请通过 KernelSU Manager 或 ksud 安装"
fi

ui_print "- 元模块: meta-bindmount (文件级 tmpfs+bind 挂载引擎)"
ui_print "- 安装后本设备的模块挂载将由它执行, 重启后生效"
ui_print "- KernelSU 同时只允许一个元模块: 直接安装本包即可, ksud 会拒绝安装第二个元模块"
ui_print "- 若已装其它元模块(如 meta-overlayfs), 请先在管理器中卸载它并重启, 再安装本包"
ui_print "- 普通模块无需卸载重装: 本引擎不搬移模块文件, 卸载元模块不会影响它们"
ui_print "- 含 WebUI: 安装后在管理器模块页点开本模块, 可视化管理自定义挂载对"

set_perm "$MODPATH/metamount.sh" 0 0 0755
set_perm "$MODPATH/customize.sh" 0 0 0755
