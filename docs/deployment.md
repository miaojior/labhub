# ICPS V1 部署

中心主机运行 Panel 与 PostgreSQL。每台受监控主机运行 Agent。以下命令是仓库的部署入口。实际服务器的地址和维护记录由运维目录维护。

WebUI 与 Wiki 共用 Nginx，配置及文章更新见 [同站部署](wiki-deployment.md)。

## 中心 Panel

在仓库根目录操作。将模板复制一次，升级沿用原配置。

```sh
cp panel/panel.example.yaml panel/panel.yaml
docker compose -f panel/compose.yaml --env-file panel/.env up -d --build
curl --fail http://127.0.0.1:8080/healthz
```

`panel/.env` 保存 `POSTGRES_PASSWORD` 和 `ICPS_CLIENT_SECRET`，权限设为 0600。Compose 默认只在宿主机环回暴露 HTTP 8080 与 gRPC 8443。其他服务器需要连 gRPC 时，用 `ICPS_GRPC_BIND` 指定中心主机的可信内网地址。组内访问查询接口时配置 `ICPS_HTTP_BIND` 或同源反向代理。PostgreSQL 通过 Compose 内部网络访问。HTTP 查询可返回进程完整命令行，访问范围应是组内可信网络。

配置模板列明监听、TLS、连接池、超时、默认时区、GPU 权重和保留周期。若启用 gRPC TLS，给容器挂载证书及私钥，并在 Panel YAML 填入容器内绝对路径。首次启动自动执行 SQL 迁移，备份和升级应保护 Compose 数据卷。

### 数据库迁移与日志

Panel 启动时在事务中按文件名顺序执行尚未记录的迁移，`schema_migrations` 保存已执行版本。迁移由数据库事务锁串行化，失败时回滚并终止启动。启动还检查小时汇总表的目标字段，迁移成功且检查通过后记录已执行版本和最新版本。新迁移使用新文件，已经发布的迁移文件保持不变。升级前备份 PostgreSQL 数据，先在测试数据库运行集成测试。

Agent 和 Panel 默认以 INFO 级别向标准错误输出结构化文本日志，支持启动参数 `-log-level DEBUG`、`INFO`、`WARN` 或 `ERROR`。DEBUG 包含成功上报的批次时间与各类记录数量，以及 Panel 的批次接收和查询耗时。查询超时、上报失败和迁移失败也会记录。密钥和完整查询参数不写入这些日志。

Agent 的日志查看方式为 `journalctl -u icps-agent.service -n 100 --no-pager`。容器 Panel 使用 `docker compose -f panel/compose.yaml --env-file panel/.env logs --tail=100 panel`。排查单个失败批次时，可根据两端的 `sent_at_ns` 和 Panel 日志中的 Agent UUID 对照。远程上报失败的批次不会自动重发，SQLite 本地归档也没有自动补传机制。

## 历史明细合并

1. 先用 `pg_dump -Fc` 备份全库，保存校验和，使用 `pg_restore --exit-on-error --file=/dev/null` 验证归档可完整读取。预留新分区、排序临时文件和 WAL 空间。
2. 先升级 Panel，检查启动日志中的 `005_detail_windows.sql` 和健康接口。迁移增加明细标记及分钟统计表。新 Agent 注册时要求 Panel 支持 `accepts_process_windows`。旧 Agent 可以在滚动更新期间继续上报。
3. 将 Agent 的 `network.window` 设为 `60s`，保留原采样、上报周期及各采集开关。逐台升级并检查心跳、分钟统计及下一个五分钟边界后的进程明细。
4. 从 `/api/v1/servers` 取得服务器数字 ID，逐台运行以下命令。默认一次处理一天。数据库负载允许时可通过 `-compact-workers` 指定并行天数。每个工作连接的排序操作可使用 256 MiB，多个排序会叠加。切换分区期间可能短暂阻塞同表读写。

```sh
docker compose exec -T panel /icps-panel -config /etc/icps/panel.yaml -compact-details "$SERVER_ID"
```

合并按服务器、日期和模块分事务。每个事务从旧样本重建相关分钟统计并校验新分区，使用写入锁复制并发到达的新格式记录，随后原子替换旧分区。已提交分区可跳过，失败后检查错误再重跑同一命令。原小时汇总继续使用。逐秒帧和窗口内单次读数只能从转换前备份恢复。需要回退时先停新 Agent 上报，在独立数据库验证备份恢复，核对备份之后新增的批次后再安排切换。

验收时核对 `cpu_memory_process_samples` 的时间戳能被 300 秒整除，`gpu_device_samples`、`gpu_process_samples` 和默认配置下的 `network_connections` 能被 60 秒整除。四表的 `NOT bucketed` 行数应为零。按完整历史小时对比明细及分钟统计与原小时汇总，再检查 `pg_database_size`、总览、用户趋势与新心跳。

## 总览升级

先升级 Panel，启动会应用 `003_overview.sql`。确认 `GET /api/v1/overview` 返回服务器列表，再升级各台 Linux Agent。旧 Agent 可继续上报。升级后等待新的完整批次到达，用 `filesystems_sampled_at` 和 `filesystems` 核对挂载快照。

Agent 默认启用每分钟挂载容量采集，已有 YAML 可直接使用。可通过 `filesystems.enabled: false` 关闭该主机的容量采集。挂载容量与 `disk.enabled` 控制的家目录统计分别配置。

挂载容量采集默认排除 `/run`、`/snap` 及其子目录中的挂载点。更新 Agent 后，Panel 在收到下一份完整挂载快照时更新总览和磁盘页。

## 通知中心升级

先升级 Panel，启动时会执行 `004_notifications.sql`。确认 `GET /api/v1/notifications` 返回通知列表，再升级需要异常上报的 Agent。旧 Agent 可继续上报现有指标。新版 Agent 仍可向旧 Panel 发送监控指标，异常要等新版 Panel 确认。排查通知时，把通知中的服务器、模块和发生时间与该 Agent 的日志对应起来。

## Linux Agent

平台为 Linux x86-64。网络探针需要支持 BTF/fexit 的内核，部署基线为 Linux 5.15 及以上。Agent 通过现有系统用户数据库和宿主机 /proc 读取数据，GPU 采集使用 glibc 动态加载器和已安装的 NVIDIA NVML。

从 `icps-agent-linux-amd64.tar.gz` 安装。首次启动将 UUID 写回配置，原配置和 UUID 随升级保留。建议使用环境文件注入密钥。

```sh
sudo install -d -m 0700 /etc/icps
sudo install -m 0755 icps-agent /usr/local/bin/icps-agent
sudo install -m 0644 icps-agent.service /etc/systemd/system/icps-agent.service
sudo install -m 0600 agent.example.yaml /etc/icps/agent.yaml
```

在 `/etc/icps/agent.yaml` 填写本机显示名称和 Panel gRPC 地址。将同一 `ICPS_CLIENT_SECRET` 填入权限为 0600 的 `/etc/icps/agent.env`。

只需采集 GPU、CPU、内存和磁盘的服务器，可以在现有 `network` 配置段中设置 `enabled: false`。Agent 会跳过网络采集，仍通过 gRPC 上报心跳和其他已启用的指标。Panel 的用户筛选候选目前来自流量记录，仅选择这类服务器时，资源页面可手动输入 UID 或完整用户名。新服务器接入前需确认它能访问 Panel 的 gRPC 端口。

启用网络采集时，可按以下示例排除地址，地址应替换为当前服务器自己的确切地址。

```yaml
network:
  exclude_remote_addresses:
    - "127.0.0.0/8"
    - "::1"
    - "192.0.2.20"
  exclude_local_addresses: []
```

两组规则支持单个 IPv4、IPv6 与 CIDR。任一端匹配就会在 Agent 丢弃明细。单个接口 IP 只排除这一个地址。把业务网卡地址配置为本地排除会同时排除使用该网卡 IP 的正常收发，部署默认把本机地址放入远端列表。两表留空时采集所有地址。模板默认归档到 `/var/lib/icps-agent/data/agent.db`，留存 90 天。可按服务器用途关闭本地归档。

家目录容量仅采集 root（UID 0）和 UID ≥ 1000 的账户。索引默认写入 `/var/lib/icps-agent/data/disk-index.sqlite`，与可选的采集归档 `agent.db` 分开。`disk.index_path` 可设置其他路径，Agent 运行账户需要有写入权限和足够磁盘空间。索引含家目录路径和文件元数据，应限制访问。重启时重新遍历家目录以核对停机期间的变化并恢复监听，沿用现有索引，只增删改有变化的记录。完整校准期间 SQLite 临时存储会记录观察到的路径。默认每小时处理文件变化，每七天全量校准。扫描按用户逐个完成并记录日志，失败保留之前的成功结果，下轮重试。增量周期未发现变化时跳过相应目录。`snapshot_interval` 与 `debounce_interval` 为兼容旧配置保留，当前不影响扫描。

索引目录及其文件位于家目录中时，索引数据库及 SQLite 附属文件不参与容量统计，避免循环触发扫描。inotify 监听受内核限制，日志出现 `incomplete inotify coverage` 或 `file events lost` 时会进入全量校准。请查看内核监听限制和日志，按实际情况评估配置。上线前应对目标机器的真实目录实测扫描耗时、进程和服务内存、监听数量、索引体积及 I/O。

```sh
sudo systemctl daemon-reload
sudo systemctl enable --now icps-agent.service
sudo journalctl -u icps-agent.service -n 50 --no-pager
```

从中心验证 `GET /api/v1/servers` 能看到服务器和在线状态。等首批数据写入后验证网络、GPU、CPU、内存和家目录查询。生产部署以实机数据核对为准。
