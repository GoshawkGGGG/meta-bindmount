# meta-bindmount

**KernelSU / APatch 元模块** — 开机时把所有已启用模块的文件挂载进系统，不修改任何分区。

[English](#english)

替代 KernelSU / APatch 内置的模块挂载机制：以文件级覆盖方式挂载 `system` / `vendor` / `product` / `system_ext` / `odm` / `oem` 六个分区，未覆盖的文件原样保留；无需 ext4 镜像与安装期处理。

## 功能特性

- **全分区自动挂载** — 自动挂载所有启用模块的六分区内容，无需配置
- **文件级覆盖** — 只替换模块提供的文件，其余系统文件不受影响
- **删除与替换** — 删除系统文件、整体替换目录，不影响实际文件
- **自定义挂载对** — 通过 `mount_pairs.conf` 把任意源目录覆盖到任意目标路径（如 `/apex`）
- **模块独立开关** — WebUI 内逐模块开启/关闭挂载，冲突模块自动停用并可视化提示
- **WebUI 管理** — 可视化编辑挂载对、查看本次开机挂载状态与已生效挂载
- **双环境支持** — 同时支持 KernelSU 与 APatch，管理器可自动检查更新

## 安装

1. 从 [Releases](https://github.com/GoshawkGGGG/meta-bindmount/releases) 下载 `meta-bindmount-vX.Y.Z.zip`
2. 在 **KernelSU Manager / APatch Manager → 模块 → +** 中选择 zip 安装，
   或通过 ADB：`ksud module install <zip 路径>`
3. 重启设备

> 同一时间只能有一个元模块。如已安装其他元模块（如 meta-overlayfs），先卸载并重启，再安装本包。本引擎不搬移模块文件，安装与卸载不影响普通模块；但从其他元模块切换而来时，普通模块文件可能已被对方搬移，行为无法保证，异常时请重装对应普通模块。

## 自定义挂载对

六个分区目录自动挂载，无需配置。需要覆盖其他路径时，编辑元模块目录下的 `mount_pairs.conf`：

```shell
# 格式：每行一个挂载对 "源目录:目标目录"，# 开头为注释
# 示例：把本模块 apex/ 目录的内容覆盖到 /apex
/data/adb/modules/meta-bindmount/apex:/apex
```

- 路径不能含空格或冒号，同一源目录只能配置一个目标
- 装后编辑或随包打包均可，**重启生效**

## WebUI

在管理器的模块页打开 meta-bindmount → **WebUI**：

- **挂载对管理**：添加 / 编辑 / 删除，行内实时校验与存在性检查
- **挂载状态**：本次开机每个条目的挂载结果与失败原因，按模块与挂载对分组
- **模块开关**：逐模块启用/停用挂载；冲突自动停用与手动开关独立，冲突消失后自动恢复
- **当前生效的挂载**：读取 `/proc/mounts`，验证挂载是否生效
- **引擎设置**：文件删除显示方式、tmpfs 复制上限（仅不支持 overlayfs 的内核上生效）
- **使用说明与文档**：基础用法与配置示例；完整语义（删除、替换、冲突规则等）在 WebUI 内的文档页

## 项目结构

```text
meta-bindmount/
├── module.prop        # 元模块声明（metamodule=1）
├── metamount.sh       # 挂载处理程序
├── customize.sh       # 安装脚本
├── update.json        # 管理器更新检查
├── mount_pairs.conf   # 自定义挂载对配置
├── webroot/           # WebUI
└── tests/             # 开发测试套件（不进入安装 zip）
```

## 许可证

[BSD 3-Clause](LICENSE) © GoshawkGGGG

---

## English

[中文](#meta-bindmount)

**KernelSU / APatch metamodule** — mounts the files of all enabled modules into the system at boot, without modifying any partition.

A replacement for the built-in module mounting of KernelSU / APatch: it mounts the `system` / `vendor` / `product` / `system_ext` / `odm` / `oem` partitions file-by-file, leaving untouched files as they are. No ext4 image or install-time processing required.

### Features

- **All-partition auto mounting** — mounts the six partitions of every enabled module out of the box
- **File-level override** — only files provided by modules are replaced; the rest of the system stays intact
- **Removal & replacement** — delete system files and replace the directory entirely, without affecting actual files
- **Custom mount pairs** — overlay any source directory onto any target path (e.g. `/apex`) via `mount_pairs.conf`
- **Per-module switches** — toggle mounting per module in the WebUI; conflicting modules are disabled automatically with a visible warning
- **WebUI** — visually edit mount pairs, inspect mount status and effective mounts of the current boot
- **Dual environment** — works on both KernelSU and APatch, with update checks in the managers

### Installation

1. Download `meta-bindmount-vX.Y.Z.zip` from [Releases](https://github.com/GoshawkGGGG/meta-bindmount/releases)
2. Install it in **KernelSU Manager / APatch Manager → Modules → +**,
   or via ADB: `ksud module install <zip path>`
3. Reboot

> Only one metamodule can be active at a time. If another metamodule (e.g. meta-overlayfs) is installed, uninstall it and reboot before installing this one. This engine never moves module files, so installing or uninstalling it does not affect regular modules. When switching from another metamodule, regular module files may have been relocated by it and mounting cannot be guaranteed; reinstall the affected modules if anything misbehaves.

### Custom mount pairs

The six partition directories are mounted automatically and need no configuration. To overlay other paths, edit `mount_pairs.conf` in the module directory:

```shell
# Format: one pair per line "source:target", lines starting with # are comments
# Example: overlay this module's apex/ directory onto /apex
/data/adb/modules/meta-bindmount/apex:/apex
```

- Paths must not contain spaces or colons; one source directory can only map to one target
- Edit it after install or ship it inside the package; takes effect on **reboot**

### WebUI

Open meta-bindmount → **WebUI** in the manager's module page:

- **Mount pairs**: add / edit / delete with inline validation and existence checks
- **Mount status**: result and failure reason of every entry in the current boot, grouped by module and mount pair
- **Module switches**: enable/disable mounting per module; automatic conflict disabling is independent of manual switches and recovers once the conflict is gone
- **Effective mounts**: reads `/proc/mounts` to verify mounting took effect
- **Engine settings**: file-deletion display and tmpfs copy limit (the latter only takes effect on kernels without overlayfs)
- **Usage & docs**: basics and configuration examples; full semantics (deletion, replacement, conflict rules, …) in the docs page inside the WebUI

### Project structure

```text
meta-bindmount/
├── module.prop        # metamodule declaration (metamodule=1)
├── metamount.sh       # mount handler
├── customize.sh       # install script
├── update.json        # manager update check
├── mount_pairs.conf   # custom mount pairs
├── webroot/           # WebUI
└── tests/             # development test suite (not shipped in the zip)
```

### License

[BSD 3-Clause](LICENSE) © GoshawkGGGG
