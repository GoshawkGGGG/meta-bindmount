# meta-bindmount

**KernelSU 元模块** — 文件级 tmpfs + bind 挂载引擎，挂载所有已启用模块，支持自定义挂载对，内置 WebUI。

> 这是一个 KernelSU [元模块](https://kernelsu.org/zh_CN/guide/metamodule.html)，替代内置挂载机制：开机时扫描全部已启用模块，把模块文件以文件级覆盖方式挂载进系统，不修改任何分区。

## 功能特性

| 特性 | 说明 |
|---|---|
| **全分区自动挂载** | 自动扫描并挂载所有启用模块的 `system` / `vendor` / `product` / `system_ext` / `odm` / `oem` |
| **文件级覆盖** | 按目标父目录整体复制到 tmpfs 后 bind，未覆盖的文件原样保留 |
| **混合内存模型** | 按操作类型分流：替换文件→逐文件 bind（O(文件)）；删除/替换**目录**→staged bind 遮蔽（O(1)~O(模块内容)，其下深层条目被 staged 吸收，不复制父目录）；混合修改的父目录→tmpfs 组（O(目录)） |
| **删除/替换语义** | 模块内 `mknod c 0 0` 白标记删除文件/目录、opaque 目录整体替换（对齐 Magisk/KSU 的 `REMOVE`/`REPLACE` 约定） |
| **引擎开关（WebUI）** | "文件删除显示为空文件"（默认关）：开启后文件 whiteout 显示为 0 字节空文件并免复制父目录（内存 O(1)） |
| **无镜像** | 直接读取各模块目录，无需 ext4 镜像与安装期处理 |
| **自定义挂载对** | `mount_pairs.conf` 把任意源目录覆盖到任意目标路径（如 `/apex`） |
| **WebUI 管理** | KernelSU Manager 内可视化编辑挂载对：实时校验、存在性检查、保存预览 |
| **挂载源标记** | 所有挂载 source 为 `KSU`，与原生 KernelSU 挂载一致 |

## 安装方法

### 通过 KernelSU Manager 安装

1. 从 Release 下载 `meta-bindmount-vX.Y.Z.zip`。
2. 打开 **KernelSU Manager → 模块 → +**。
3. 选择 ZIP 文件。
4. 重启设备。

### 通过 ADB 安装

```shell
adb push meta-bindmount-v1.0.0.zip /sdcard/
adb shell su -c 'ksud module install /sdcard/meta-bindmount-v1.0.0.zip'
adb reboot
```

> KernelSU 同一时间只允许一个元模块。更换元模块：先卸载所有普通模块 → 卸载旧元模块 → 重启 → 安装本模块 → 重装模块 → 再次重启。

## 自定义挂载对

六个分区目录由引擎自动挂载，无需配置。需要把其他路径的文件覆盖进系统时，编辑元模块目录下的 `mount_pairs.conf`：

```shell
# 格式：每行一个挂载对 "源目录:目标目录"，# 开头为注释
# 示例：把本模块 apex/ 目录的内容覆盖到 /apex
/data/adb/modules/meta-bindmount/apex:/apex
```

- 保留源目录结构，支持新增目录树与符号链接；路径不能含空格或冒号，同一源目录只能配置一个目标
- 模块自带的新目录由最近已存在目标祖先的组视图创建；目标根目录未出现时每级等待最多 10 秒，超时条目跳过
- 文件位于 `/data/adb/modules/meta-bindmount/mount_pairs.conf`，装后编辑或随包打包均可，**重启生效**

## WebUI

**KernelSU Manager → 模块页 → meta-bindmount → WebUI** 打开。

- 挂载对的添加 / 编辑 / 删除，行内实时校验（路径格式、嵌套、重复等）
- 源目录与目标父目录存在性检查
- 保存前显示将写入的完整文件内容
- **挂载状态**：本次开机引擎处理的条目按模块与挂载对分组，标记挂载正常 / 部分正常 / 挂载失败，点击展开查看每个文件的路径与失败原因（数据来自引擎写入的 `mount_status.txt`）
- 查看本次开机已生效的 KSU 挂载（读取 `/proc/mounts`）

## 工作原理

```text
post-fs-data 阶段
└─ metamount.sh
   ├─ 收集启用模块的分区目录与自定义挂载对, 逐条目分类
   │    (文件替换 / 目录删除 / 目录替换 / 文件删除 / 新增)
   ├─ 按目标父目录分桶(新增目录树取最近已存在祖先), 三路执行:
   │    ├─ 纯替换桶 → 逐文件: 复制进 KSU tmpfs → bind 到目标 (内存 O(文件))
   │    ├─ 目录删除/替换桶 → staged 构造(空目录/模块内容, 吸收其下深层条目)
   │    │    → bind 到目标 (内存 O(1)~O(模块内容))
   │    └─ 混合桶(含新增/文件删除) → tmpfs 组: 复制原目录 → 应用增删改
   │         → bind 回父目录 (内存 O(父目录), 需要目录视图的操作才走此路)
   └─ 同步 SELinux 上下文
post-mount 阶段
└─ 模块的 post-mount.sh 正常执行
```

模块顶层的 `vendor` / `product` 等目录若是指向 `system/` 的符号链接（安装器生成），扫描时跳过，其内容已随 `system` 挂载生效。

### 文件级语义（对齐 Magisk/KSU 约定）

| 意图 | 模块内做法 | 原理 |
|---|---|---|
| 新增/替换文件 | 放同名文件 | 挂载时覆盖原文件 |
| 删除系统文件 | `mknod <同名路径> c 0 0`（安装器 `customize.sh` 的 `REMOVE` 列表自动生成） | 引擎在 bind 副本中剔除对应文件 |
| 删除**目录**（如预装 App） | 同上，路径为目录名 | 引擎 bind 一个空目录到目标（遮蔽整棵子树，内存 O(1)） |
| 目录整体替换为空/只留模块内容 | `setfattr -n trusted.overlay.opaque -v y <目录>`（`REPLACE` 列表自动处理） | 引擎 bind 只含模块内容的目录（内存 O(模块内容)） |

删除/替换只作用于内存中的挂载视图，重启后系统分区原样。目录删除/替换为 **bind 遮蔽**：视图是空目录/模块内容目录（目录仍存在但为空或仅模块内容，等效卸载 App），而非条目完全消失；其下深层条目默认由 staged 吸收进同一构造目录，只有根所在父目录必须走组时才取消吸收并回退组语义。opaque 检测依赖 `getfattr`（Android toybox 自带）；命令不可用时 opaque 目录自动降级为普通目录，其余挂载不受影响。多个模块同时修改同一路径时，按模块 id 字典序处理、后者覆盖前者（含删除标记）。

**可选：文件删除显示为空文件**（WebUI「引擎设置」，写入 `engine.conf`，默认**关闭**）。开启后文件 whiteout 的目标显示为 0 字节空文件而非从视图中消失——语义与 Magisk/KSU 的"消失"不同（`[ -f ]` 检测仍为真），但可让"替换 + 删除文件"混合的父目录整桶免复制（内存 O(1)，如删 `/system/bin` 下文件不再复制整个 bin 目录）；该目录含新增等需要组视图的条目时仍走组，组内同样应用空文件语义保持一致。

## 注意事项

- 挂载发生在开机时，**所有配置改动需重启生效**
- 内存模型（按操作类型分流）：替换文件→逐文件 bind（O(文件)）；删除/替换目录→staged bind 遮蔽（O(1)~O(模块内容)，**删除预装 App 不复制整个 app 目录**，其下深层条目由 staged 吸收）；同一父目录内混合修改（替换+新增/删除文件并存）→整组 tmpfs 复制（O(父目录)，bind 无法创造新路径，需目录视图的操作走此路）
- **新增路径需要目录视图**：目标目录不存在时（只读分区无法 mkdir），引擎会把最近的已存在祖先目录整树复制进 tmpfs(=内存)。祖先超过 64MB（`MAX_GROUP_COPY_KB` 可调）时该组不挂载并在挂载状态中记为失败——宁可不挂，也不吃光内存
- **构造失败不挂半成品**：暂存视图构造不完整时不执行 bind（否则会遮住目标原有内容），整组记为失败
- SELinux 上下文：暂存内容按目标路径的类型标注；原目录副本保留各自原有类型，不整体改写
- 验证挂载是否生效：`grep ' KSU ' /proc/mounts`；排障可在 `metamount.sh` 顶部取消日志注释，输出写入 `/data/local/tmp/metamount.log`
- 模块级标记 `disable` / `remove` / `skip_mount` 行为与 KernelSU 内置逻辑一致

## 项目结构

```text
meta-bindmount/
├── module.prop        # 元模块声明（metamodule=1）
├── metamount.sh       # 挂载处理程序（KernelSU 调用）
├── customize.sh       # 安装脚本
├── mount_pairs.conf   # 自定义挂载对配置
├── LICENSE            # MIT 许可证
└── webroot/
    ├── index.html     # WebUI 入口
    ├── app.js
    └── style.css
```

## 许可证

[MIT](LICENSE) © GoshawkGGGG
