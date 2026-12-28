# LabHub 部署指南

目标是在一台 Linux x86-64 主机上先跑通一个监控站点和一个 Agent。已有中心服务时，直接看「接入其他主机」或「升级与备份」。示例在仓库根目录用 Bash 执行，每个步骤成功后再继续。

## 1. 准备主机与源码

| 位置 | 需要 | 用途 |
| --- | --- | --- |
| 中心主机 | Docker Engine、Docker Compose 插件 2.24.4 或更新版本 | 运行 PostgreSQL 17、Panel、Nginx。站点配置使用 [Compose 的 !override](https://docs.docker.com/reference/compose-file/merge/#replace-value) |
| 构建机，可与中心同机 | Git、Go 1.26 或更新版本、Make、Node.js 22、npm | 构建 Linux Agent 和双语站点 |
| 被监控主机 | Linux x86-64、systemd、sudo、可读取宿主机的 `/proc` | 运行 Agent。GPU 和网络探针的额外要求见第 5 节 |

以下示例在中心主机完成构建，另需 OpenSSL、curl、rsync 和 GNU coreutils。使用有 Docker 操作权限的普通账户。先确认 8080、8443 空闲。

```bash
git clone https://github.com/miaojior/labhub.git
cd labhub
docker compose version
go version
node --version
ss -ltn 'sport = :8080 or sport = :8443'
```

| 流向 | 默认地址 | 用途 |
| --- | --- | --- |
| 浏览器 → Nginx | `127.0.0.1:8080` | 监控、Wiki、只读 API 共用一个入口 |
| Agent → Panel | `127.0.0.1:8443` | gRPC 批次上报，默认明文 |
| Nginx → Panel | `panel:8080` | Compose 内部 HTTP |
| Panel → PostgreSQL | `postgres:5432` | Compose 内部数据库 |

## 2. 构建并启动中心站点

### 构建

```bash
make build
npm --prefix web ci --ignore-scripts --no-audit --no-fund
npm --prefix wiki ci --ignore-scripts --no-audit --no-fund
node scripts/build-site.mjs
```

`dist/icps-agent` 用于第 3 节。Panel 由 Compose 从源码构建。将生成的静态文件放到两个独立的宿主机目录。

[整站构建脚本](../scripts/build-site.mjs) 在首页缺失时创建空白的中英文 Wiki 入口，保留已有首页。脚本将本地 Wiki 构建结果复制到 `web/public/wiki/docs/`，再生成 `web/dist/`。发布公开附件时从干净的 Git 标签构建，避免把本地文章和搜索索引打包。

需要分发 Linux 安装包时，使用 `make release` 调用 [打包脚本](../release.sh)。它从仓库根目录读取构建产物、示例配置、许可文件和部署指南，在 `dist/` 中输出 Agent 和 Panel 的两个压缩包。

```bash
(
  set -eu
  test -s web/dist/index.html
  test -s web/dist/wiki/docs/index.html
  test -s web/dist/wiki/docs/en/index.html
  install -d -m 0755 dist/site dist/wiki dist/wiki/docs
  rsync -rt --exclude=/wiki/ web/dist/ dist/site/
  rsync -rt web/dist/wiki/docs/ dist/wiki/docs/
  chmod -R a+rX dist/site dist/wiki/docs
)
```

站点品牌可在 `dist/site/labhub-config.json` 中修改，例如 `{"groupName":"Example"}`。下次发布会从 [web/public/labhub-config.json](../web/public/labhub-config.json) 重新复制。私有名称在部署后写入。

### 首次生成配置

以下命令专用于新安装。若检测到已有配置，先核对原项目名、卷和密钥，再按升级流程处理。`panel/panel.yaml` 只含非敏感配置，容器内 UID 65532 需要能读取它。两个随机密钥写在权限为 0600 的 `panel/.env` 中。

```bash
(
  set -eu
  test ! -e panel/.env
  test ! -e panel/panel.yaml
  umask 077
  db_password=$(openssl rand -hex 32)
  agent_secret=$(openssl rand -hex 32)
  printf 'POSTGRES_PASSWORD=%s\nICPS_CLIENT_SECRET=%s\n' "$db_password" "$agent_secret" > panel/.env
  install -m 0644 panel/panel.example.yaml panel/panel.yaml
)
```

### 启动

在当前终端定义 `hub`，重新登录后先在仓库根目录重新定义它。保持文件顺序和项目名一致。第二份配置把宿主机 HTTP 端口交给 Nginx。

```bash
hub() {
  docker compose -p labhub --env-file panel/.env \
    -f panel/compose.yaml -f panel/compose.web.yaml "$@"
}
hub config --quiet
hub up -d --build
hub ps
hub logs --tail=50 panel
```

预期 `postgres` 为 healthy，`panel` 和 `web` 为运行状态。首次启动 Panel 自动迁移数据库，日志应出现 `PostgreSQL migrations verified` 和 `Panel listening`。数据库使用 Compose 命名卷 `postgres_data`，默认完整卷名为 `labhub_postgres_data`。

```bash
curl -fsS http://127.0.0.1:8080/healthz
curl -fsS http://127.0.0.1:8080/api/v1/servers
```

健康检查应返回 `{"status":"ok"}`。新库的 `rows` 为空数组，接入 Agent 后再看主机数据。

## 3. 在同机安装第一个 Agent

本节以新主机为例。先采集 CPU、内存和挂载容量，便于在没有 NVIDIA 驱动或 eBPF 支持的主机上验证上报。安装前核对主机上已有的同名服务。

```bash
(
  set -eu
  sudo test ! -e /etc/icps/agent.yaml
  sudo test ! -e /etc/icps/agent.env
  sudo test ! -e /usr/local/bin/icps-agent
  sudo test ! -e /etc/systemd/system/icps-agent.service
  sudo install -d -m 0700 /etc/icps
  sudo install -m 0755 dist/icps-agent /usr/local/bin/icps-agent
  sudo install -m 0644 agent/deploy/icps-agent.service /etc/systemd/system/icps-agent.service
  sudo sh -eu -c 'umask 077
    grep "^ICPS_CLIENT_SECRET=" panel/.env > /etc/icps/agent.env'
  sudo sh -eu -c 'umask 077
    cat > /etc/icps/agent.yaml' <<'YAML'
uuid: ""
display_name: compute-a
panel_address: "127.0.0.1:8443"
timezone: Asia/Shanghai
cpu: {enabled: true}
filesystems: {enabled: true}
gpu: {enabled: false}
network: {enabled: false}
disk: {enabled: false}
local_storage: {enabled: false}
YAML
)
```

```bash
sudo systemctl daemon-reload
sudo systemctl enable --now icps-agent.service
sudo systemctl is-active icps-agent.service
sudo journalctl -u icps-agent.service -n 50 --no-pager
```

首次启动会把 UUID 写回 `/etc/icps/agent.yaml`。升级保留这个文件，每台新主机使用独立的空 UUID 初始化。

## 4. 验收

默认上报周期 60 秒，在线超时 150 秒。等一至两个周期，在中心主机执行以下命令。

```bash
base=http://127.0.0.1:8080
curl -fsS "$base/api/v1/servers"
curl -fsS "$base/api/v1/overview"
curl -fsS "$base/api/v1/notifications"
for path in /overview /wiki/ /wiki/docs/ /wiki/docs/en/; do
  curl -fsS -o /dev/null -w "%{http_code} $path\n" "$base$path"
done
```

- `servers.rows` 中有 `compute-a`，`online` 为 `true`。约 65 秒后再次查询，确认 `last_seen` 增长。
- `overview.rows` 中出现对应主机的 CPU、内存和挂载容量，浏览器打开 `/overview` 能看到相同主机。
- 四个页面路径均返回 200。打开 `/wiki/`，切换语言后内嵌页面跟随切换。检查通知中心和 Agent 日志有无采集异常。

从个人电脑访问只监听回环的站点，可在电脑端执行 `ssh -N -L 18080:127.0.0.1:8080 user@center.example.org`，将目标换成实际 SSH 主机，再打开 `http://127.0.0.1:18080/overview`。

## 5. 接入其他主机与按需采集

1. 在中心的 `panel/.env` 增加 `ICPS_GRPC_BIND=192.0.2.10`，将示例地址替换成中心实际内网接口地址。仅允许授权主机接入 8443。执行 `hub up -d`，再执行 `hub restart web` 让 Nginx 重新解析 Panel 地址。修改绑定后，同机 Agent 也要将 `panel_address` 改为该内网地址加 `:8443` 并重启。
2. 将 `dist/icps-agent` 和 [systemd 单元](../agent/deploy/icps-agent.service) 通过可信通道传到目标主机，按第 3 节的目标路径、权限安装。在该机创建权限为 0600 的 `/etc/icps/agent.env`，只写入与中心相同的 `ICPS_CLIENT_SECRET=…` 一行。数据库密码仅用于中心主机。
3. 以第 3 节的 YAML 或 [Agent 完整模板](../agent/agent.example.yaml) 为基础，设置独立的 `display_name`、空 `uuid` 和 `panel_address: "192.0.2.10:8443"`。按需修改下表开关，启动服务并逐台完成第 4 节验收。

HTTP 查询免登录，包含用户名和进程命令行等数据。仅在可信网络中配置 `ICPS_HTTP_BIND` 供多人访问，或将站点置于带认证的 HTTPS 反向代理之后。跨不可信网络上报时，在 [Panel 配置](../panel/panel.example.yaml) 填写 `tls_cert` 和 `tls_key` 的容器内路径，按只读方式挂载证书及私钥并允许 UID 65532 读取。Agent 设置 `tls: true`，按需配置 `tls_ca` 和匹配证书的 `tls_server_name`。该 TLS 设置只作用于 gRPC。

| Agent 配置 | 启用条件及影响 |
| --- | --- |
| `gpu.enabled` | 需要 glibc、NVIDIA 驱动和 NVML，先用 `nvidia-smi` 验证 |
| `network.enabled` | 需要支持 BTF 和 fexit 的 Linux 内核。流量采集以 Linux 5.15 及以上为部署基线 |
| `network.exclude_remote_addresses` | 例如 `["127.0.0.0/8", "::1", "192.0.2.20"]`。最后一项换成该节点自身地址，可排除本机自访并保留其他内网流量 |
| `disk.enabled` | 按用户统计家目录。默认每小时增量处理，每七天全量校准。索引保存在 `/var/lib/icps-agent/data/disk-index.sqlite` |
| `filesystems.enabled` | 单独控制挂载点容量统计，可在关闭家目录扫描时使用 |
| `local_storage.enabled` | 完整模板默认开启本地采集归档，路径为 `/var/lib/icps-agent/data/agent.db`。第 3 节关闭归档以节约空间。归档与家目录索引独立，失败的上报批次不会自动补传 |

在现有 YAML 键下修改配置，保存后执行 `sudo systemctl restart icps-agent.service`。中心和各 Agent 使用相同的统计时区。模板默认为 `Asia/Shanghai`。

## 6. 单独更新 Wiki

编辑 `wiki/index.md` 和 `wiki/en/index.md` 或新增本地文章，按需更新 [VitePress 导航](../wiki/.vitepress/config.mts)。每次构建先检查待发布内容。以下命令将公开整个构建目录给站点访问者。

```bash
(
  set -eu
  npm --prefix wiki run build
  test -s wiki/.vitepress/dist/index.html
  test -s wiki/.vitepress/dist/en/index.html
  rsync -rt --delay-updates wiki/.vitepress/dist/ dist/wiki/docs/
  chmod -R a+rX dist/wiki/docs
)
```

Nginx 只读挂载 `dist/wiki`，更新后直接检查中英文页面。此命令保留旧文件。撤下文章时，同步移除对应的旧 HTML、搜索索引和静态资源，或发布到新的空目录后切换挂载。

## 7. 升级与备份

先记录当前提交和实际运行的 Compose 项目名，保留 `panel/.env`、`panel/panel.yaml`、Agent 配置及本地 Wiki 源文件。备份目录放在仓库外。

```bash
(
  set -eu
  umask 077
  backup_dir=$(mktemp -d "$HOME/labhub-backup.XXXXXXXX")
  hub exec -T postgres pg_dump -U icps -d icps -Fc > "$backup_dir/database.dump"
  hub exec -T postgres pg_restore --exit-on-error --file=/dev/null < "$backup_dir/database.dump"
  sha256sum "$backup_dir/database.dump" > "$backup_dir/SHA256SUMS"
  printf 'Backup verified: %s\n' "$backup_dir"
)
```

归档读取检查通过后，在隔离库试恢复并核对关键数据。更换代码版本，重复第 2 节构建和静态文件复制，复用原配置执行 `hub up -d --build` 和 `hub restart web`。Panel 会自动执行待应用的 SQL 迁移。检查日志、健康接口和数据库后再逐台更新 Agent。

从 v0.3.2 或更早版本升级到 v0.3.3 时，先升级 Panel 和 WebUI。旧 Panel 会拒收新版 Agent 携带告警的批次。确认迁移 006 和 007 已完成，检查 `GET /api/v1/notifications` 返回的通知使用 `occurred_at`。历史记录取原 `last_at` 回填，过去已合并的多次告警只能保留最后一次的时间。再逐台升级 Agent，保留原 UUID、配置和磁盘索引。

```bash
sudo install -m 0755 dist/icps-agent /usr/local/bin/icps-agent.new
sudo mv -f /usr/local/bin/icps-agent.new /usr/local/bin/icps-agent
sudo systemctl restart icps-agent.service
```

如 systemd 单元有变更，同步更新单元并执行 `sudo systemctl daemon-reload` 后再重启。重复第 4 节验收。故障时暂停后续节点升级，保留现有卷和备份。涉及数据库结构变化的回退，先在隔离环境验证旧版服务与恢复后的数据。

## 8. 排障与源码校验

| 现象 | 先检查 |
| --- | --- |
| 8080 只能访问 API，或提示端口冲突 | `hub ps` 中只有 web 应发布 8080。检查是否同时加载两份 Compose 配置及 `!override` 支持 |
| 站点 502 | `hub logs --tail=100 postgres panel web`。确认数据库健康、配置文件权限、迁移结果和 Panel 监听状态 |
| Agent 运行但面板离线 | `sudo journalctl -u icps-agent.service -n 100 --no-pager`，核对 8443 可达性、两端密钥、TLS 和 `last_seen` |
| Wiki 404 | 检查 `dist/wiki/docs/index.html` 和 `dist/wiki/docs/en/index.html` 及目录读取权限 |
| 家目录长时间未更新 | 查看 Agent 扫描日志和通知时间，核对 `sysctl fs.inotify.max_user_watches fs.inotify.max_queued_events`，检查索引盘空间 |

需要跟踪批次时，两端均支持 `-log-level DEBUG`。用 `sent_at_ns` 对照上报和接收日志。源码校验在安装前端依赖后执行。

```bash
make test
npm --prefix web run typecheck
npm --prefix web run lint
npm --prefix web test -- --no-file-parallelism --testTimeout 20000
node scripts/build-site.mjs
```

### 家目录监听日志

使用默认 INFO 级别可在 systemd 日志中追踪每轮扫描。保留时间取决于主机的 journald 配置。按进程及 `round` 对照，Agent 重启后轮次从 1 开始。

```sh
journalctl -u icps-agent.service --since '24 hours ago' -o short-iso-precise --no-pager | grep -E 'disk: (round |file events lost|incomplete inotify|scan home .*failed|inotify )'
```

| 日志 | 如何判断 |
| --- | --- |
| `file events lost reason=` | 一个窗口首次丢失立即记录 WARN。按此行统计出现丢失的窗口数。后续 `running full calibration` 表示开始处理该告警。 |
| `round started` | `trigger` 说明本轮调度原因。上一窗口的 `events`、`ignored` 为收到的事件数和其中的监听移除通知数。`pending_peak` 是待处理路径数峰值。 |
| `scanning home` 和 `scanned home` | 用 `full`、`needs_full`、`watch_deficit` 判断各家目录是否全扫及上轮监听缺口。核对耗时、容量和 `partial_watch`。失败时查 `scan home ... failed`。 |
| `round finished` | 核对耗时、当前监听数 `watches`、新增 `added`、复用 `reused`、主动移除 `removed`、添加失败 `add_errors`。静止目录再次校准时应以复用为主。`next_loss` 非空表示扫描期间已收到新的丢失告警。 |

| 首次原因 | 窗口计数 | 排查方向 |
| --- | --- | --- |
| `kernel_queue_overflow` | `kernel_overflows` | 内核发出的队列溢出标志次数。对照 `ignored`、主动移除数和 `fs.inotify.max_queued_events`。 |
| `malformed_event` | `malformed` | 读取的事件头或事件体不完整。检查同一进程的读取异常。 |

`coalesced_homes` 统计待处理路径达到预算后合并为整户校准的次数。只有受影响的家目录需要重新扫描。内核队列溢出或事件格式异常仍会触发全量校准。目录监听添加失败请单独查 `incomplete inotify coverage`。

通知中心逐条显示每次上报的 `file_events_lost`，同一事件的重试按事件 ID 去重。一个窗口内的具体溢出次数请查看 Agent 日志中的 `kernel_overflows`。

#### 临时开启磁盘 INFO 诊断

适用于带有 `agent/disk/diagnostics_linux.go` 的 Linux Agent。USR1 在线开启 24 小时，每次再次发送会延长时限；USR2 提前关闭。进程重启也会关闭。诊断只写 Agent 本机 journald，不改变采集、上报或扫描周期。

```sh
systemctl kill --kill-who=main --signal=USR1 icps-agent.service
journalctl -u icps-agent.service --since '10 minutes ago' -o cat -f | grep --line-buffered -E 'disk: (info |round |file events lost|scan home .*failed)'
```

看到 `disk: info enabled` 后开始计数。按 Ctrl+C 结束查看。提前关闭时发送 USR2，并确认 `disk: info disabled`。分享日志前清理实际用户及目录名。

| 诊断行 | 读数 |
| --- | --- |
| `info window` | 每分钟输出事件数、去重后新路径数、待处理路径、监听数和丢失原因。丢失后至队列被取走期间仍统计事件，但不再接收路径。 |
| `info activity` | 按家目录及目录前缀列事件、创建、删除、移动、修改、关闭写入和属性变化计数。家目录汇总与子目录不可直接相加。 |
| `info scan` | 显示正在扫描的家目录、阶段、耗时、已访问条目数和目录前缀。每 256 项更新一次。 |
| `info failure` | 打开增量扫描父目录失败时记录变更序号、父路径、失败组件和错误。 |
| `info reconciled` | 已清理消失目录的索引和监听并提交该家目录。按轮次核对 `scanned home` 与 Panel 容量时间。 |

增量扫描遇到已删除或移走的祖先目录时，从仍可访问的上一级检查首个缺失组件，清理该子树后继续处理其他变化。符号链接替换、权限及 I/O 异常仍会保留失败通知。
