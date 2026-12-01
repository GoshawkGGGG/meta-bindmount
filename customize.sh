#!/system/bin/sh
# 元模块安装脚本(被 ksud 内置安装器 source 执行, 仅安装元模块自身时运行)

# 仅允许在 KernelSU / APatch 环境安装(两者的元模块契约一致)
if [ "$KSU" != "true" ] && [ "$APATCH" != "true" ]; then
    abort "! 此包是 KernelSU/APatch 元模块(metamodule), 请通过对应管理器安装"
fi

ui_print "- 元模块: meta-bindmount (KernelSU/APatch 文件级 tmpfs+bind 挂载引擎)"
ui_print "- 安装后本设备的模块挂载将由它执行, 重启后生效"
ui_print "- KernelSU/APatch 同时只允许一个元模块: 直接安装本包即可, 管理器会拒绝第二个"
ui_print "- 若已装其它元模块(如 meta-overlayfs), 请先在管理器中卸载它并重启, 再安装本包"
ui_print "- 本引擎不搬移模块文件: 安装/卸载本包不影响普通模块"
ui_print "- 从其它元模块切换而来时, 普通模块可能已被对方搬移, 异常时请重装对应模块"
ui_print "- 含 WebUI: 安装后在管理器模块页点开本模块, 可视化管理自定义挂载对"

set_perm "$MODPATH/metamount.sh" 0 0 0755
set_perm "$MODPATH/customize.sh" 0 0 0755
