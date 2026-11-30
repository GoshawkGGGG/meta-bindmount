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

> KernelSU 同一时间只允许一个元模块，ksud 会拒绝安装第二个元模块。如已有其他元模块，先卸载它并重启，再安装本包。普通模块无需卸载重装；本引擎不搬移模块文件。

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
- **挂载状态**：本次开机引擎处理的条目按模块与挂载对分组，标记挂载正常 / 部分正常 / 挂载失败 / 模块冲突，点击展开查看每个条目的**实际挂载点**与**实际路径**（模块内真实文件位置），失败条目附原因（数据来自引擎写入的 `mount_status.txt`；界面只呈现挂载结果，不暴露引擎内部的路径换算过程）
- **模块独立挂载开关**：通过标准 `skip_mount` 手动关闭或开启，重启生效；冲突自动关闭使用独立的 `conflict_modules.list`，不等同于手动永久关闭，冲突消失后自动恢复
- 查看本次开机已生效的 KSU 挂载（读取 `/proc/mounts`）

## 工作原理

```text
post-fs-data 阶段
└─ metamount.sh
   ├─ 预扫描普通模块的重复目标文件, 自动停用全部涉事模块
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

安装器在设备侧分区为真实目录时，会把 `system/<part>` 内容移到模块顶层 `<part>/`，并留下 `system/<part> → ../<part>` 链接；引擎按实际目录/链接形态扫描，链接目录不重复挂载。指向已存在目录的分区链接自身不会触发目录组。

### 文件级语义（对齐 Magisk/KSU 约定）

| 意图 | 模块内做法 | 原理 |
|---|---|---|
| 新增/替换文件 | 放同名文件 | 挂载时覆盖原文件 |
| 删除系统文件 | `mknod <同名路径> c 0 0`（安装器 `customize.sh` 的 `REMOVE` 列表自动生成） | 引擎在 bind 副本中剔除对应文件 |
| 删除**目录**（如预装 App） | 同上，路径为目录名 | 引擎 bind 一个空目录到目标（遮蔽整棵子树，内存 O(1)） |
| 目录整体替换为空/只留模块内容 | `setfattr -n trusted.overlay.opaque -v y <目录>`（`REPLACE` 列表自动处理） | 引擎 bind 只含模块内容的目录（内存 O(模块内容)） |

删除/替换只作用于内存中的挂载视图，重启后系统分区原样。目录删除/替换为 **bind 遮蔽**：视图是空目录/模块内容目录（目录仍存在但为空或仅模块内容，等效卸载 App），而非条目完全消失；其下深层条目默认由 staged 吸收进同一构造目录，只有根所在父目录必须走组时才取消吸收并回退组语义。opaque 检测依赖 `getfattr`（Android toybox 自带）；命令不可用时 opaque 目录自动降级为普通目录，其余挂载不受影响。

**普通模块文件冲突**：多个普通模块提供同一目标文件/链接/whiteout 路径时，全部涉事模块本次开机均不挂载（包括各自不冲突的其他文件），并写入 `conflict_modules.list` 作为自动关闭标记。每次开机重新检测：冲突消失后自动恢复；在 WebUI 手动重新打开只清除自动标记，下次开机若冲突仍在会再次自动关闭。手动 `skip_mount` 独立保留，不会被自动打开。共同经过同一目录不算冲突；自定义挂载对不参与该模块级冲突判定。

**引擎设置（WebUI「引擎设置」，写入 `engine.conf`，重启生效）**：

- **文件删除显示为空文件**（默认关）：文件 whiteout 的目标显示为 0 字节空文件而非消失，可让"替换 + 删除文件"混合的父目录整桶免复制（内存 O(1)）。
- **大目录组 overlayfs 回退**（默认关）：需要目录视图的组在祖先目录超过复制上限时不再整组失败，改用 overlayfs 增量挂载——原目录为 lower、仅新增内容进 upper（内存只耗模块内容，source 仍为 KSU）。
- **tmpfs 组复制上限（MB）**（默认 64MB，支持小数）：新增路径需要目录视图时，最近已存在祖先目录整树复制进 tmpfs 的上限；留空恢复默认。WebUI 按 MB 输入并换算，底层 `max_group_copy_kb` 与环境变量 `MAX_GROUP_COPY_KB` 仍以 KB 表示。

## 注意事项

- 挂载发生在开机时，**所有配置改动需重启生效**
- 内存模型（按操作类型分流）：替换文件→逐文件 bind（O(文件)）；删除/替换目录→staged bind 遮蔽（O(1)~O(模块内容)，**删除预装 App 不复制整个 app 目录**，其下深层条目由 staged 吸收）；同一父目录内混合修改（替换+新增/删除文件并存）→整组 tmpfs 复制（O(父目录)，bind 无法创造新路径，需目录视图的操作走此路）
- **新增路径需要目录视图**：目标目录不存在时（只读分区无法 mkdir），引擎会把最近的已存在祖先目录整树复制进 tmpfs(=内存)。祖先超过复制上限（WebUI 引擎设置可调，默认 64MB）时：默认该组不挂载并在挂载状态中记为失败（宁可不挂也不吃光内存）；开启「大目录组 overlayfs 回退」后改用 overlayfs 增量挂载，内存只耗模块内容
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
├── webroot/
│   ├── index.html     # WebUI 入口
│   ├── app.js
│   └── style.css
└── tests/             # 脱敏开发测试套件（不进入安装 zip，见 tests/README.md）
```

## 许可证

[MIT](LICENSE) © GoshawkGGGG
