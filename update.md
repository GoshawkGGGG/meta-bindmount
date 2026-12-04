# v1.2.0 更新说明

- 新增路径组桶默认在最近已存在祖先上挂 overlayfs 视图：原目录内容只读透传（零复制），仅模块新增内容占内存，消除祖先整树复制进 tmpfs 的开销
- 开挂前探测内核 overlayfs 支持性（GKI 各版本均内建 CONFIG_OVERLAY_FS=y），探测失败时回退整树复制；超限直接跳过该组
- 移除 overlayfs 回退开关及其解析逻辑，探测失败后不再尝试 overlay；tmpfs 复制上限仅在不支持 overlayfs 时生效
- 引擎设置与文档同步新语义（中英双语）
