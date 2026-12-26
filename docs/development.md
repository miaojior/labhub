# ICPS V1 后端开发

## 目录

| 位置 | 职责 |
| --- | --- |
| [agent/](../agent/) | Linux 采集、进程元数据、配置、上报和 SQLite 测试存档。入口为 `agent/cmd/agent`。 |
| [agent/network/](../agent/network/) | IPv4/IPv6 Socket 探针、两级聚合与地址排除。包含 BPF 源码、嵌入对象与再生成说明。 |
| [agent/hardware/](../agent/hardware/) | NVML 物理卡与进程采集，/proc CPU 计数和 PSS。 |
| [agent/filesystem/](../agent/filesystem/) | 总览挂载过滤、文件系统容量采样和超时隔离。 |
| [agent/disk/](../agent/disk/) | NSS 家目录、实际分配大小、inotify 增量索引及校准。 |
| [panel/](../panel/) | gRPC、只读 HTTP API、SQL 迁移、原始数据与增量汇总。入口为 `panel/cmd/panel`。 |
| [protocol/](../protocol/) | Protobuf 契约及生成代码。用 `make proto` 重新生成。 |
| [internal/config/](../internal/config/) | 两个程序共用的严格 YAML 读取与时长解析。 |
| [web/](../web/README.md) | V1 WebUI，生产构建输出到 `web/dist/`。 |
| [protocol/protogen/](../protocol/protogen/) | 调用固定版本的 Protobuf 生成插件，由 `make proto` 执行。 |
| [release.sh](../release.sh) | 打包 Agent 和 Panel，由 `make release` 执行。 |

[需求](requirements.md) 记录业务规则，[部署](deployment.md) 记录运行和升级步骤。

## 实施状态

| 模块 | 已实现 | 待验证 |
| --- | --- | --- |
| 协议和 Agent 上报 | Protobuf 采样消息、持久 UUID、共享密钥、gRPC 上报与独立 SQLite 存档。 | Linux Agent 到中心 Panel 的端到端上报。 |
| Agent 采集 | 流量与域名、GPU、CPU 与 PSS、家目录占用、文件系统容量快照。 | Linux 实机的 Socket 和域名探针、NVML、inotify 及慢挂载采样。 |
| Panel 存储 | SQL 迁移和分区、批次事务、小时汇总与明细清理。 | PostgreSQL 实库的迁移、整批回滚、清理和保留期边界。 |
| Panel HTTP | 时间与用户筛选、按用户名归并、明细与汇总拼接、精确字节数、总览快照及 OpenAPI。 | 总览 PostgreSQL 集成测试及 WebUI 联调。 |
| 部署 | 配置示例、Agent systemd、Panel Compose、Linux x86-64 构建与打包。 | Compose 启动及目标服务器部署验收。 |
| WebUI | 总览分钟快照、磁盘挂载明细、通知中心和中英文界面。 | 跨浏览器和宽窄屏验收。 [前端开发](../web/README.md) |

## 采集和上报

- Agent 分模块采集，使用 gRPC gzip 发送 Protobuf 批次。共享密钥认证，首次生成的 UUID 原子保存到 Agent 配置，后续用同一 UUID 找回服务器 ID。
- 网络实时累计 Socket 字节。默认每秒读 Map，每个自然分钟按连接属性合并。旧 YAML 的正数窗口小于 60 秒时自动按 60 秒运行。本地和远端 IP/CIDR 任一命中就在补充进程元数据和用户态聚合前丢弃。缺失的端点无法命中相应列表。IPv4 映射 IPv6 按 IPv4 匹配。详见 [网络采集说明](../agent/network/README.md)。
- 网络域名优先关联宿主机 glibc `getaddrinfo` 的最近结果，其余远端 IP 通过受限队列异步反查。域名仍通过已有 `domain` 字段上报。缓存、降级和验证见 [域名关联](../agent/network/README.md#域名关联)。
- GPU 默认每秒采样，NVIDIA NVML 不提供的值用缺失表示。无法确认整张卡上所有进程显存时，该轮不产生用户当量。用户当量先按采样轮次分配，整小时只累加结果。综合值默认用 5:3:2，查询时计算。PSS 和 GPU 样本记录其有效时长，查询任意边缘区间时保持相同计量口径。
- CPU 每秒读取计数器，PSS 每分钟读取。Agent 每分钟发送整机与 UID 统计，按同一采样时刻的进程 PSS 求和后计算用户峰值和积分。进程明细按 UID、PID、启动时间和程序身份分组，每 5 分钟发送一次。CPU 时间累加，线程数取最大值，PSS 和 SwapPSS 分别取有效样本的时间加权均值。提前退出的进程只累计实际观测时长。
- GPU 每帧分配用户当量，再按卡、进程和 UID 汇总到自然分钟。利用率与显存均值只使用有效观测，按指标分别累计积分和时长。总览读取末帧占用者及其当时的显存，整卡显存使用该分钟最后一次有效读数。分钟内已退出的进程仍有历史用量。
- 采用 Agent 内存聚合可以减少传输、程序解析和数据库写入。采集频率与上报周期独立，封闭后的窗口随下一批发出。进程明细最多要等一个五分钟窗口加一次上报。重启会丢失尚未发送的窗口，已提交的用户分钟统计可独立查询。明细无法重建窗口内的逐秒顺序。
- 总览的挂载容量每分钟独立采集，读取 `/proc/self/mountinfo` 后用 `statfs` 取各挂载点容量。成功枚举才发送完整快照，慢挂载超过五秒返回缺失容量。
- 家目录统计已分配容量，硬链接按 inode 去重，排除子挂载和根目录。SQLite 持久索引记录文件元数据，inotify 默认每小时合并处理，七天全量校准。成功扫描后按 UID 输出样本及完成时间。小时历史使用最小、最大和按样本数加权的平均值。无变化或失败时不伪造新快照，历史时间范围可能没有样本。详细机制和测试见 [磁盘设计](design.md#13-磁盘容量监控用户家目录)。
- 默认按自然分钟发批。远程失败记录日志，后续批次继续。SQLite 独立保存同一份采集批次，表 `telemetry_archive` 的 `batch` BLOB 可按 [Protobuf 契约](../protocol/icps.proto) 解码。默认 90 天清理，无业务索引和汇总。SQLite 重用清理后的页，文件大小可能保持在历史峰值。

## 数据和查询

- 一个上报批次在同一 PostgreSQL 事务内解析元数据、COPY 明细与累加小时汇总。V1 串行执行上报写事务、注册与分区维护，以避免外键和分区 DDL 争用导致死锁。只读查询无需取得该锁。明细按模块既定粒度分区。小时数据单独保存，清理明细不会删除小时数据。程序元数据仍保留，自动回收孤立程序记录暂缓。
- 程序三元组用固定长度的内容键索引并校验实际内容，命令行整体存储。NSS 用户名的生效点对齐自然小时。GPU 用户统计及家目录容量按服务器和 UID 分开，其他支持跨服务器用户名统计的模块按名合并，未知 UID 按服务器分别列出。GPU 用户汇总可通过 `gpu_id` 筛选设备，未指定时汇总所选服务器内该用户的各卡。
- GPU 用户核心与带宽分别累计可归因的采样。多人共享一张卡时，任一占用进程缺读数的那一帧不增加该维度的当量。其余样本继续累计，只有整个所选范围都没有可归因样本时才返回 `null`。实测为零的样本仍正常计入。排查覆盖缺口时，按服务器、GPU、UID 和小时比较 `gpu_user_hourly` 的 `occupied_seconds` 与 `core_observed_seconds`、`bandwidth_observed_seconds`。
- `GET /api/v1/gpu/users` 的 `gpu_model` 参数精确匹配设备型号，空值筛选未知型号。型号条件与服务器、单卡及用户条件同时生效。按型号查时段合计时，分页前按综合当量排序，综合当量缺失的记录排在末尾，再按显存当量排序。
- 顶部显存卡片合计 `/api/v1/gpu/devices` 所有匹配设备的 `average_memory_used_bytes`。前端按 `next_offset` 载入所有设备，设备表在本地分页。每张卡的平均已用显存仍按自身有效采样时长计算。趋势使用 `/api/v1/gpu/hosts?group_by=trend` 的 `memory_used_percent`。每个时段将显存用量的时间积分之和除以相同观测的总容量时间积分之和。总容量取设备元数据中的最近已知值。容量未知或显存用量缺失的样本不参加百分比计算。
- 默认时区 Asia/Shanghai，所有范围为左闭右开。完整小时走汇总，非整小时读取仍保留的明细，部分小时输出受原始采样和聚合粒度限制。响应的 `coverage` 显示读源和已过保留期的区间，空结果表示没有返回观测，采集或上报失败可能导致缺口。
- 历史趋势使用 `group_by=trend`，每个有观测的时段输出一行，附带 `bucket_start`、`bucket_end` 和 `granularity`。起止是配置时区的自然边界，只统计与查询范围相交的观测。时段上限依次为 2 天（小时）、10 天（6 小时）、120 天（日）、730 天（周一开始）、3650 天（月），再长按年。「全部」按各指标首尾观测小时的跨度选粒度。
- 网络趋势按所选服务器及时段内的网络记录生成桶，用户和地址范围只影响桶内字节总和。「全部」按这些网络记录的时间跨度选择粒度。有网络记录且筛选后没有匹配流量的桶返回 `0`，无网络记录的桶省略。这里的观测依据是已有流量记录，无法判断完全无流量的时段内采集器是否在线。清空用户选择时结果为空。
- 流量和资源时按桶求和。整机 CPU 利用率按各类 CPU 计数重新计算。GPU 利用率按有效观测时长加权。整机内存先计算各主机的时段平均再求和，家目录先按样本数计算各目录平均再求和。家目录趋势的最大和最小分别是各目录极值之和，采样时刻可不同。连接和进程明细接口仍由 Panel 提供。
- 字节计数及数据库 ID 在 JSON 中以十进制字符串表示。大整数在前端用 BigInt 处理。利用率、时间积分转换或平均值允许小数。
- `GET /api/v1/overview` 用一次查询返回全部服务器与各自资源。Panel 在该查询的只读事务内执行 `SET LOCAL jit = off`，跳过 PostgreSQL 对总览查询的即时编译。事务结束时恢复连接原有设置。迁移 `003_overview.sql` 增加最新挂载快照表和 CPU、内存最新读取索引。点采样、分钟窗口及缺失值见 [总览设计](design.md#17-总览实时资源快照)。
- 迁移 `005_detail_windows.sql` 增加 `bucketed` 标记和三张分钟表。GPU 设备、GPU 用户和 CPU/内存用户的非整小时查询合并分钟表与尚未转换的旧样本。整小时只读小时表。分钟表按对应明细的保留天数清理。历史合并按原样本补齐分钟表，保留已计算的小时结果，操作见[部署说明](deployment.md#历史明细合并)。
- 面板按 `/openapi.yaml` 提供与 [仓库 OpenAPI](../panel/openapi.yaml) 同一份契约。详细筛选与默认行为见 [WebUI 设计](webui.md)。

## 面板通知中心

Panel 在 PostgreSQL 的 `notifications` 表保存通知，允许任意通知来源及可空的服务器关联。`GET /api/v1/notifications` 按最近发生时间倒序分页，可用 `server_id` 只查指定服务器。按服务器筛选时只返回关联这些服务器的通知。相同来源、服务器、模块及类型的通知合并首次和最近发生时间，按最近发生时间保留 30 天。 [查询契约](../panel/openapi.yaml)

## Agent 异常上报

Agent 用 `Batch.alerts` 上报结构化异常。首版覆盖目录监听初始化失败、监听配额耗尽、事件丢失、扫描失败、采集模块退出及上报和归档异常。原始错误、目录路径和排查细节留在 Agent 日志。 [异常类型](../internal/alert/alert.go) · [上报协议](../protocol/icps.proto)

Agent 在内存中合并待确认的同类异常，随正常批次发送。Panel 根据认证后的服务器身份写入 `agent` 来源的通知，事务提交后用 `Receipt.alerts_accepted` 确认。失败的异常上报会随之后的批次补送。Agent 退出会丢失内存中尚未确认的异常，SQLite 归档仅用于排查。Panel 维护通知的查询与保留策略，异常上报模块负责上报范围、校验和重试。

## 验证入口

```sh
make test
go vet ./...
make release
```

PostgreSQL 联调用 `ICPS_TEST_DATABASE_URL` 指定有建 schema 权限的测试数据库，再运行 `make test-integration`。测试使用临时 schema，覆盖新库迁移、旧库升级、重复执行、汇总表字段验证、批次事务、双服务器总览、分钟边界及挂载快照替换。发布前需要在真实 PostgreSQL 上运行，`make test` 在未提供数据库时会跳过这些用例。Linux 实机验证见 [网络探针测试](../agent/network/README.md#构建与验证)。测试结果与部署状态在发布前记录。

GPU 部分观测回归覆盖小时汇总和原始样本两条查询路径。

## Agent 与 Panel 数据缺失联调

排查缺失值时必须同时检查 Agent 和 Panel。先将界面问题缩小到明确的服务器、时间窗口、指标及资源标识，记录时区。再按以下顺序核对。

1. 查询 Panel API 并查看对应小时汇总和 PostgreSQL 原始记录，区分字段为空、真实零值、整条样本缺失及汇总口径导致的空值。
2. 只读打开对应 Agent 的 SQLite 归档。按 `telemetry_archive.recorded_at_ns` 定位附近的批次，用 [Protobuf 契约](../protocol/icps.proto) 解码 `batch`，在批次内使用样本自身的 `time_ns` 和资源标识与 Panel 原始记录逐条比对。GPU 用设备 UUID、UID、PID 和时间匹配，纳秒时间按 Panel 的微秒精度对齐。
3. 记录缺口最早出现在哪一层。Agent 和 Panel 同时存在样本而对应字段均为空，可定位到 Agent 生成批次之前或其中。Agent 有值而 Panel 原始记录为空，要检查上报、接收校验和入库。原始值一致而接口返回空时，继续检查汇总和查询。归档关闭或样本已清理时，记录无法完成的比对和缺少的证据。

Agent SQLite 保存的是校验后的上报批次。若归档字段本身为空，原始采集接口的具体返回值需要原始日志或现场观测才能确认。

### 下行流量突增排查

先按用户名和地址范围查询 `/api/v1/network`，用 `group_by=hour` 找到峰值小时，再按服务器定位对应 UID。只读查询 `network_connections`，按服务器、UID、时间及 `icps_ip_scope(raddr)` 筛出明细，按 PID、域名汇总 `recv_bytes`，通过 `exe_id`、`pexe_id` 和 `gpexe_id` 关联 `executables` 核对进程来源。对大流量进程，在 Agent SQLite 的对应批次中也按 UID、PID 和样本时间比较记录数和下行字节。连接记录中的域名和字节数能确认传输来源及规模，确认文件名、重试或落盘结果需要下载任务自身的记录。

排查镜像下载链路时，结合启动参数与各远端 IP 的下行字节，分别确认请求入口、实际传输文件的端点和客户端代理设置。`ip route get` 可查当前宿主机到目标地址的下一跳。历史 HTTP 跳转和上游出口策略需通过对应日志核实。

## 本地数据与发版产物

- 性能验证使用脱敏或合成样本。实际服务器的数据库和回放结果保存在仓库外。
- `dist/` 由构建命令生成，存放二进制及安装包，受 Git 忽略。推送版本标签时，Gitea Actions 将安装包和校验文件作为 Release 附件发布。 [发版工作流](../.gitea/workflows/release.yml)
