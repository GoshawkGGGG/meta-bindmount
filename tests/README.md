# 测试套件

本目录是项目的开发测试源码，**不进入模块安装 zip**。fixture 使用 `modA` / `modB`、`ExampleApp`、`test.apk` 等脱敏名称，不包含真实用户模块或设备私有路径。

测试通过 mock 记录 `mount` 参数并检查 staged 内容，不需要 root，不会挂载或改写真实系统分区。

## 运行

依赖：`sh`、`python3`、`node`。

```sh
sh tests/run-all.sh
```

默认使用系统 `sh`。需要额外验证 BusyBox 时，传入其可执行文件路径：

```sh
BUSYBOX=/path/to/busybox sh tests/run-all.sh
```

未设置 `BUSYBOX` 时明确跳过 BusyBox 轮次，不视为失败。

## 覆盖

- `engine-suite.sh`：W/O、吸收、F/E/G、链接、新增目录树等核心行为。
- `engine-regress.sh`：staging 失败、剪枝、链接逃逸、分区链接、混合组与模块顺序等回归。
- `engine-matrix.sh`：普通模块端到端矩阵，检查收集/分类、合并、实际 mount 参数、staged 内容和状态。
- `webui-suite.js`：配置解析、Base64、校验、状态分组与大配置分块写入。
- `webui-state-suite.js`：保存版本、写中编辑、模态框与异步状态。
- `engine-conf-crosscheck.js`：引擎与 WebUI 的 `engine.conf` 两键（`empty_file_whiteout` / `max_group_copy_kb`）解析一致性。
- `webui-atomic-integration.js`：真实 shell 分块原子写与 UTF-8 内容一致性。
- `webui-module-switch-integration.js`：真实 shell 模块开关读写、冲突自动关闭/恢复、手动关闭差异及开关不锁定；并发开关写串行化（30 轮真实 shell 不丢更新）；禁用/已卸载模块在状态页整组不显示。
- `webui-state-suite.js`：保存快照与逆序防护、状态文件读取错误区分；引擎设置写入串行队列（后入队携带最新 UI 状态、失败在队列内回滚且不阻塞后续）；路径检查对象为目标路径本身。

### 普通模块矩阵

| 场景 | 验收重点 |
|---|---|
| 单模块单文件 | 只执行文件 bind，不产生祖先目录挂载；覆盖 `/system/product` 分区链接 |
| 单模块同目录多文件 | 每个文件独立 bind，不合并成目录挂载 |
| 单模块不同目录单文件/多文件 | 跨 `system`、`vendor` 的目标换算与内容正确 |
| 同父目录不同子目录多文件 | 不把兄弟子目录错误上提并整组复制 |
| 文件移除 | 最近父目录组中删除 whiteout，保留 sibling |
| 目录移除 | 仅对删除目标 bind 空目录，不复制父目录 |
| 两模块同目录不同单文件/多文件 | 正常合并，不误报冲突 |
| 两模块同目录同单文件/多文件 | 全部涉事模块整体自动停用，包括其它非冲突文件 |
| 两模块不同目录不同多文件 | 分区与模块两个维度均正确 |
| 两模块删除同目录不同文件 | 合并删除且保留原目录其它内容 |
| 两模块删除同一文件/同一目录 | 删除动作合并为一次挂载，不判冲突，双方共享成功状态 |
| `.remove` 目录删除 | 普通文件标记生效，后代不收集；分区根无效；目标不存在时无动作 |
| whiteout 与 `.remove` 同路径 | 两种删除表达合并为一次 bind，不判冲突 |
| 目录删除与后代内容 | 跨模块删除/内容冲突，涉事双方停用，第三方不受影响 |
| `.remove` 与 `.replace` | `.remove` 优先，最终为空目录；嵌套 `.remove` 在 opaque 整树复制中被裁剪 |
| APatch 环境 | 文件 bind 的 tmpfs source 与 overlay 回退 source 均为 `APatch` |
| 安装器分区链接 | `system/<part> -> ../<part>` 不产生目录状态、不触发 `/system` 组 |
| 双模块安装器链接 | 预扫描与收集阶段同一过滤，两个正常模块不因链接误判冲突、各自文件正常挂载 |
| 组桶默认 overlay 视图 | 探测通过→overlay 挂载（source 随环境为 KSU / APatch、lower 为原目录、upper 只落模块内容、原目录条目不复制进 upper）；探测失败→回退 tmpfs 整树复制，超限整组 `ancestor too large` 且不再尝试 overlay |

另覆盖：冲突消失后自动恢复、手动 `skip_mount` 不被自动打开、第三方模块不受冲突影响、默认 overlay 路径挂载失败/构造失败时整组记失败且原目录不动。

### 冲突与开关约定

- 多模块提供同一目标内容、或删除与内容相遇时冲突；目录删除与后代内容也冲突。
- 多模块删除同一路径合并为一次删除，不判冲突；共同经过目录不算。
- 自动关闭名单每次开机重算，与手动 `skip_mount` 独立。
- 冲突自动关闭可手动重开；下次开机若冲突仍在会再次自动关闭。
- 冲突消失后自动恢复；手动永久关闭不会被自动打开。
- 自定义挂载对不参与普通模块之间的冲突判定。
