# ICPS 服务器监控系统：模块设计规范

| 文档属性 | 内容 |
| --- | --- |
| 日期 | 2026-12-02 |
| 阶段 | V1 网络、GPU、CPU 与内存、磁盘容量和总览 |
| 用途 | 设计与验收依据 |
| 参考版本 | Picosnitch v2.2.1；nvitop、nvitop-exporter、prometheus/procfs、node_exporter、process-exporter、atop、sysstat（源码参考） |
| 范围 | 网络、GPU、CPU 与内存监控采集、聚合、上报边界、数据库及查询需求；用户家目录容量采集及数据库设计 |

> 本文记录本轮讨论已确定的方案，并明确仍待统一设计的工程事项。不要求现在编写代码。未经后续确认，不应自行改变已确定的业务字段、统计口径和架构，也不应将待定事项视作已批准的实现方案。

## 1. 项目定位与总体架构

### 1.1 项目定位

ICPS 为课题组 Linux 服务器提供资源监控、历史统计与溯源能力。系统只负责监控，不负责任务调度、资源分配、限额控制或远程控制。

整个项目包含四个资源监控模块：

1. 网络监控（第 2–10 节）。
2. GPU 与显存监控（第 11 节）。
3. CPU 与内存监控。
4. 用户家目录容量监控（磁盘 I/O 暂缓，不纳入 V1）。

各模块分别设计，通信、写入、事务、通用配置及部署细节在全部模块设计完成后统一确定。

### 1.2 集中式架构

各服务器的 Agent 采集并上报数据。中心 Panel 保存数据并提供查询，架构参考哪吒监控。

```mermaid
flowchart TB
    subgraph A[被监控服务器 A]
        A1[Agent：采集、处理、主动上报]
    end
    subgraph B[被监控服务器 B]
        B1[Agent：采集、处理、主动上报]
    end
    subgraph C[中心服务器：Docker Compose]
        P[Panel：接收、管理、查询、WebUI]
        D[(PostgreSQL：统一持久化)]
        P <--> D
    end
    A1 -->|批量上报| P
    B1 -->|批量上报| P
    U[浏览器] <--> P
```

| 组件 | 职责及部署标准 |
| --- | --- |
| Agent | 宿主机资源采集、数据补充、聚合及主动上报；单二进制 + systemd。 |
| Panel | Agent 管理、数据接收、数据库写入、查询分析及 WebUI；中心端 Docker Compose 部署。 |
| PostgreSQL | 中心端统一存储各服务器及各模块的监控数据。 |

被监控服务器不需要部署 PostgreSQL、Docker 或其他独立数据库服务。第一版不引入复杂的本地持久化队列、历史同步及断线补传机制；上报失败记录日志、不重试业务批次、不补传，继续下一批；中心端可能存在数据缺口。PostgreSQL 是正式监控持久化引擎；SQLite 仅作为可选的 Agent 本地测试存档（见 14.4 节），不承担中心查询或补传。VictoriaMetrics、Prometheus 不作为持久化引擎；暂不引入 Redis、TimescaleDB。

## 2. 网络监控需求与统计口径

### 2.1 采集范围

- 采集所有 UID 的网络活动，包括 root、系统账户及普通用户；不能在采集、上报、存储或基础汇总阶段仅保留 UID 0 或 UID ≥ 1000。
- 同时采集 IPv4、IPv6 的公网及局域网流量。Agent 支持按远端或本地地址排除连接，分别使用 `network.exclude_remote_addresses` 和 `network.exclude_local_addresses`，支持 IP 与 CIDR，任一端命中即排除。部署时在远端列表填入回环和该主机自己的接口 IPv4。其余局域网流量照常采集，不依据面板默认公网筛选丢弃。
- 保留连接属性与三级进程身份信息，用于后续溯源，不将原始数据提前压缩成仅 UID 级统计。
- 计量口径参考 Picosnitch 的 Socket 层收发字节数，不宣称等同于网卡链路字节数或运营商实际账单字节数。

### 2.2 面板查询与展示

| 项目 | 统计要求 |
| --- | --- |
| 默认用户范围 | 展示 root（UID 0）及 UID ≥ 1000 的用户；仅为展示筛选。 |
| 用户选择 | 按 UID 或用户名搜索、多选、默认、全选和清空；候选名单来自指定服务器、指定时段内有记录的全部 UID，不受公网筛选影响。 |
| 地址筛选 | 公网、局域网与保留地址、全部地址；依据远端 IP 分类，默认公网。 |
| IP 版本 | IPv4 映射 IPv6 地址按 IPv4 统计；原始 Socket 地址族仍保留。 |
| 时间筛选 | 今天、近 7 天、近 30 天、近 90 天、全部、自定义起止时间。按 Panel 时区计算自然日，包含今天并截止次日 00:00（不含）。API 的 `24h` 查询使用滚动区间。 |
| 时间边界 | 查询采用左闭右开区间 `[start, end)`，自然日结束边界为次日 00:00。默认时区为 Asia/Shanghai。 |
| 用户级统计 | IPv4 下行、IPv4 上行、IPv6 下行、IPv6 上行分别按字节整数求和。 |
| 计费重点 | 公网 IPv4 下行字节数，具体费率及账单规则不在本次设计范围。 |
| 用户名解析 | 按服务器维护 UID 与用户名映射，跨服务器默认按用户名合并（见第 15 节）。用户名缺失时显示 UID。 |
| 显示与精度 | 卡片、表格合计响应筛选及表格搜索。使用十进制整数字符串及 BigInt 保持字节数精度。 |


## 3. 开源采集实现与复用边界

### 3.1 Picosnitch v2.2.1 的原有机制

Picosnitch 通过 eBPF Socket Hook 采集网络操作，使用 IPv4、IPv6 两套内核连接聚合 Map。原有一级 Key 为 PID、netns、本地 IP、远端 IP、本地端口、远端端口及传输协议，地址族由不同 Map 区分；UID 在原实现中是值字段而非 Key。

用户态约每秒读取内核 Map，并补充可执行文件信息、父进程、祖父进程及域名等。原二级聚合依据三级程序身份（路径、名称、命令行、SHA256）、UID、地址族、协议、端口、地址、域名及 netns，丢弃 PID 后写入 SQLite。写入间隔可配置，原默认值为 10 秒。

原实现的 send_pkts、recv_pkts 实际是成功的 Socket 收发操作次数，不是网络包数。原 SQLite 连接表只保留合并后的 events。

### 3.2 新系统复用与改造标准

| 内容 | 决策 |
| --- | --- |
| 底层采集 | 参考并复用 Picosnitch 的 eBPF Socket Hook 及两级聚合范式，按本规范改造。 |
| 内核聚合 | 保留原连接 Key，并将 UID 纳入 Key。 |
| 用户态补充 | 保留选定的程序路径、名称、命令行、PID 及三级进程关系、域名。 |
| 哈希计算 | 不计算或存储可执行文件 SHA256。 |
| 文件识别辅助数据 | inode、设备编号、文件描述符不属于业务输出；底层识别需要时仍可内部使用。 |
| 用户态聚合 | 保留 PID 及三级进程身份，不按更粗粒度提前舍弃选定字段。 |
| 上报与持久化 | Agent 向中心 Panel 批量上报，不照搬 Picosnitch 本地 SQLite 写入链路。 |

复用时须审查现有 hook 的覆盖范围、Map 容量、并发读删、短生命周期进程及信息解析失败等问题。源码复用许可与内核兼容性仍待工程阶段核查。

## 4. 采集字段规范

共确认 27 项逻辑字段，其中合并操作次数为派生字段，其余 26 项为基础或补充信息。下表保留之前讨论的原始字段选择编号，便于追溯。

| 原编号 | 逻辑字段 | 含义 |
| --- | --- | --- |
| 1 | send_bytes | 发送字节数（上行） |
| 2 | recv_bytes | 接收字节数（下行） |
| 3 | send_ops | 发送 Socket 操作次数（原 send_pkts） |
| 4 | recv_ops | 接收 Socket 操作次数（原 recv_pkts） |
| 5 | family | Socket 原始地址族 |
| 6 | protocol | 传输协议编号 |
| 7 | laddr | 本地 IP 地址 |
| 8 | raddr | 远端 IP 地址 |
| 9 | lport | 本地端口 |
| 10 | rport | 远端端口 |
| 11 | netns | Socket 网络命名空间的 inode 编号 |
| 12 | domain | 关联域名，辅助信息，不能保证与实际目标网站一一对应 |
| 13 | uid | 网络操作所属 Linux 用户 UID |
| 14 | pid | 当前进程 PID（TGID） |
| 15 | name | 当前进程名称 |
| 16 | exe | 当前进程可执行文件路径 |
| 17 | cmdline | 当前进程完整启动命令行 |
| 22 | ppid | 父进程 PID |
| 23 | pname | 父进程名称 |
| 24 | pexe | 父进程可执行文件路径 |
| 25 | pcmdline | 父进程完整命令行 |
| 30 | gppid | 祖父进程 PID |
| 31 | gpname | 祖父进程名称 |
| 32 | gpexe | 祖父进程可执行文件路径 |
| 33 | gpcmdline | 祖父进程完整命令行 |
| 38 | timestamp | 记录时间戳 |
| 39 | events | 合并的 Socket 操作总次数，由 send_ops + recv_ops 派生 |

不作为业务字段：当前进程、父进程、祖父进程各自的文件 inode、设备编号、文件描述符和 SHA256（共 12 项）。这不等于禁止底层内部使用辅助字段。

说明：netns 可区分不同网络命名空间，但不是容器 ID，也不是跨服务器、跨重启的永久身份。PID 可能复用，父进程及祖父进程不是完整进程树；命令行可能包含敏感参数。这些限制须在后续实现阶段处理，当前不自行新增业务字段。

## 5. 两级聚合与上报规范

```mermaid
flowchart TD
    E[Socket 收发操作：实时] --> K[eBPF Map：一级聚合]
    K -->|默认每 1 秒读取| M[用户态补充元数据]
    M --> G[二级聚合：默认 60 秒窗口]
    G --> R[批量上报：默认 60 秒]
    R --> P[Panel 接收]
    P --> D[(PostgreSQL 明细及小时汇总)]
```

### 5.1 一级聚合

内核聚合 Key：`uid, pid, family, netns, laddr, raddr, lport, rport, protocol`。

- `family` 可以通过 IPv4、IPv6 分离 Map 隐式区分。
- 同一 Key 下分别累计发送字节数、接收字节数、发送操作次数及接收操作次数。
- Agent 默认每 1 秒读取内核聚合数据，并在用户态合并前按上述两组地址排除规则处理。

### 5.2 二级聚合

用户态默认按 60 秒周期聚合。在同一时间窗口内，只有所有已选非统计属性一致时才允许合并，即：

- UID、PID、PPID、GPPID；
- 当前程序、父程序、祖父程序各自的名称、路径、命令行；
- 地址族、协议、本地及远端 IP、本地及远端端口、netns、域名。

分别累加四个计数值；events 由操作次数相加获得。不得跨时间窗口将相同属性的记录去重或丢弃，因为不同窗口的计数是不同的流量增量。

这里的“保留字段”指不在用户态聚合时主动丢弃选定的属性，并非保证内核采集绝无损失或能够还原每次 Socket 操作的时间。窗口及时间戳按第 15 节自然时间对齐规范；PID 复用等边界留待实现。

### 5.3 默认运行周期

| 操作 | 默认值 |
| --- | --- |
| 内核采集 | 实时 |
| 内核 Map 读取 | 1 秒 |
| 用户态二级聚合 | 60 秒 |
| Agent 批量上报 | 60 秒 |
| Panel 写入 | 收到批次后写入 |

采集、聚合、上报周期相互独立，默认值均须通过配置文件修改，不得硬编码。正常情况下每个上报周期可携带多个聚合窗口，不将其再合并成一个 60 秒记录。通信协议、批次标识、异常处理及传输可靠性暂不定案。

## 6. PostgreSQL 数据库设计

### 6.1 设计原则

- 原始明细、程序元数据、小时统计分为三张核心网络业务表。
- 本地 IP、远端 IP 直接使用 INET 存储，域名直接使用 TEXT 存储，不建立独立 IP 或域名字典表。
- 三级程序名称、路径、命令行去重后存入同一张程序信息表，明细通过 ID 引用。
- 明细保留原始远端 IP，不增加 address_scope 字段；地址类别仅在汇总表中保存。
- 所有流量及操作次数采用整数类型。server_id 为中心多服务器架构引入的业务字段，不属于 Picosnitch 的原始采集字段。

```mermaid
erDiagram
    EXECUTABLES ||--o{ NETWORK_CONNECTIONS : "exe_id / pexe_id / gpexe_id（可空）"
    NETWORK_CONNECTIONS }o..o{ NETWORK_HOURLY : "按小时、UID、版本、地址类别汇总"
    EXECUTABLES {
        bigint id PK
        text name
        text exe
        text cmdline
    }
    NETWORK_CONNECTIONS {
        bigint server_id
        timestamptz timestamp
        bigint uid
        integer pid
        integer ppid
        integer gppid
        bigint exe_id FK
        bigint pexe_id FK
        bigint gpexe_id FK
        inet laddr
        inet raddr
        bigint send_bytes
        bigint recv_bytes
    }
    NETWORK_HOURLY {
        bigint server_id PK
        timestamptz hour PK
        bigint uid PK
        smallint family PK
        smallint address_scope PK
        bigint send_bytes
        bigint recv_bytes
    }
```

图中明细表仅展示主要字段；汇总关联为逻辑关系，不建立明细到汇总的外键。准确字段以各表定义为准。

### 6.2 网络明细表 `network_connections`

| 字段 | PostgreSQL 类型 | 逻辑大小 | 含义及约束 |
| --- | --- | ---: | --- |
| server_id | BIGINT | 8 B | 服务器 ID，一级分区 Key |
| timestamp | TIMESTAMPTZ | 8 B | 记录时间戳，二级分区 Key |
| send_bytes | BIGINT | 8 B | 非负发送字节数 |
| recv_bytes | BIGINT | 8 B | 非负接收字节数 |
| send_ops | BIGINT | 8 B | 非负发送操作次数 |
| recv_ops | BIGINT | 8 B | 非负接收操作次数 |
| uid | BIGINT | 8 B | UID，0～4294967295 |
| pid | INTEGER | 4 B | 正整数，未知时 NULL |
| ppid | INTEGER | 4 B | 正整数，未知时 NULL |
| gppid | INTEGER | 4 B | 正整数，未知时 NULL |
| exe_id | BIGINT | 8 B | 当前程序信息 ID，未知时可空 |
| pexe_id | BIGINT | 8 B | 父程序信息 ID，未知时可空 |
| gpexe_id | BIGINT | 8 B | 祖父程序信息 ID，未知时可空 |
| family | SMALLINT | 2 B | Socket 原始地址族：0 未知，2 IPv4，10 IPv6 |
| protocol | SMALLINT | 2 B | 协议编号：0 未知，6 TCP，17 UDP 等 |
| laddr | INET | 7/19 B | 本地 IPv4/IPv6 地址 |
| raddr | INET | 7/19 B | 远端 IPv4/IPv6 地址 |
| lport | INTEGER | 4 B | 本地端口，0～65535 |
| rport | INTEGER | 4 B | 远端端口，0～65535 |
| netns | BIGINT | 8 B | 网络命名空间 inode 编号 |
| domain | TEXT | 可变 | 域名，未知时可空 |

共 21 个存储字段。events 不重复存储，通过 send_ops + recv_ops 计算；三级程序的 9 个字符串通过 3 个 ID 引用。上述固定长度字段合计 112 B（不含两个 IP、域名、行头、对齐、索引及其他数据库开销）。实际磁盘占用以测试为准。

BIGINT 为有符号 64 位整数，后续写入及汇总实现须处理超出范围的计数及累加，不允许静默截断或溢出。原始时间戳精度、缺失 IP 处理、最终明细主键及约束 DDL 待通信和写入阶段明确。

### 6.3 程序信息表 `executables`

| 字段 | 类型 | 约束或含义 |
| --- | --- | --- |
| id | BIGINT | 自动生成的主键 |
| name | TEXT | 进程名称 |
| exe | TEXT | 可执行文件路径 |
| cmdline | TEXT | 完整命令行 |

`name + exe + cmdline` 组成逻辑去重键；三类进程共享此表。相同三元组应复用相同 ID，不计算可执行文件 SHA256。PID 仍存于明细，不将程序信息 ID 当作进程实例 ID。

实际唯一约束或去重实现需考虑超长命令行导致 PostgreSQL B-tree 索引项长度限制，以及缺失信息的 NULL 语义、并发创建与清理冲突。此前讨论已确定逻辑唯一性，但未最终确定实现方法；不得简单截断命令行来满足索引长度限制。

### 6.4 明细表分区

采用 PostgreSQL 原生两级分区，不手工维护每台服务器不同结构的独立逻辑表。

```mermaid
flowchart TD
    T[network_connections：统一逻辑表] -->|LIST server_id| A[服务器 A]
    T -->|LIST server_id| B[服务器 B]
    A -->|RANGE timestamp| A1[2026-12-01]
    A --> A2[2026-12-02]
    B -->|RANGE timestamp| B1[2026-12-01]
    B --> B2[2026-12-02]
```

| 层级 | 类型 | 分区依据 |
| --- | --- | --- |
| 一级 | LIST | server_id，每台服务器一个分区 |
| 二级 | RANGE | timestamp，每个自然日一个分区 |

Panel 自动管理分区的创建及过期清理；各叶子分区使用相同表结构及索引规范。自然日边界默认采用 Asia/Shanghai（UTC+8），见第 15 节。预创建范围、DDL 锁及缺失分区处理待工程阶段确定。

### 6.5 明细表索引（已确定）

每个日分区建立以下三个业务查询索引：

| 编号 | 索引 Key（有序） | 类型 | INCLUDE 字段 | 主要用途 |
| --- | --- | --- | --- | --- |
| 1 | timestamp | BRIN | 无 | 日内时间范围查询 |
| 2 | uid, timestamp | B-tree | 无 | 指定 UID 及时间范围查询 |
| 3 | raddr, uid, timestamp | B-tree 覆盖索引 | family, send_bytes, recv_bytes | 远端 IP、UID 及时间筛选，提供流量统计所需列 |

不额外建立 server_id 索引（已由分区处理）；不建立程序、父程序、祖父程序、本地 IP、PID、端口、域名、netns 或流量数值的独立业务查询索引。程序表的主键和必要去重机制不在此限制内。

以上为第一版确认方案，不宣称任何公网查询必然命中第三个索引。B-tree 对 IP 等值和适当范围条件较合适；公网排除多个保留网段、跨地址范围或不指定前导列时，扫描成本可能较高。覆盖索引也不保证总能执行 index-only scan。BRIN 效率依赖数据的时间与物理位置相关性。应以实际查询执行计划和性能测试验证；若需调整索引，须依据测试结果另行确认。

## 7. 小时级增量汇总

### 7.1 汇总表 `network_hourly`

已确定同时采用明细索引和增量汇总方案。暂只建立小时级汇总表，不增加日级、月级汇总表。

| 字段 | PostgreSQL 类型 | 大小 | 含义 |
| --- | --- | ---: | --- |
| server_id | BIGINT | 8 B | 服务器 ID |
| hour | TIMESTAMPTZ | 8 B | 所属小时开始时间 |
| uid | BIGINT | 8 B | 用户 UID |
| family | SMALLINT | 2 B | 统计 IP 版本 |
| address_scope | SMALLINT | 2 B | 远端地址类别 |
| send_bytes | BIGINT | 8 B | 累计上行字节数 |
| recv_bytes | BIGINT | 8 B | 累计下行字节数 |

固定字段大小合计 44 B，不含行头、对齐及索引开销。

联合主键：`server_id, hour, uid, family, address_scope`。按服务器 LIST 分区，暂不做二级时间分区，暂不新增额外查询索引；这些是本轮提出的汇总表基础设计。

汇总地址类别：0 未知、1 公网、2 局域网及保留地址。全部地址为查询时合计，不单独存储一份重复汇总。仅汇总表使用 address_scope，网络明细表不新增该列。

明细 family 保存原始 Socket 地址族；汇总 family 应与面板的 IP 版本统计口径一致，将 IPv4 映射 IPv6 地址归为 IPv4。原始地址族与统计版本不得混用。具体未知地址分类与历史规则版本处理留待查询实现统一确定。

### 7.2 更新原则

设计目标为随 Agent 上报批次增量更新（默认每 60 秒），而非逐条明细更新或每次重新扫描全表。

1. 接收批次中的网络明细。
2. 按服务器、小时、UID、IP 版本和远端地址类别批内分组求和。
3. 将该批次的增量累加至对应小时记录。

明细写入与汇总更新使用同一上报批次事务（见第 15 节）。V1 不重试业务批次、不补传，不引入复杂幂等或补偿机制；不保证重复提交的业务批次自动去重。

### 7.3 查询原则

小时汇总服务于用户流量、长期历史统计及公网计费展示；明细服务于精确时间边界、详细 IP 查询及进程溯源。

例如查询 08:35 至 13:20：

| 时间区间 | 查询来源 |
| --- | --- |
| [08:35, 09:00) | 网络明细表 |
| [09:00, 13:00) | 小时汇总表 |
| [13:00, 13:20) | 网络明细表 |

完整小时使用汇总，未对齐部分使用明细，结果相加且区间不重叠。网络明细按自然分钟起点归属，无法恢复窗口内部每次收发的时间。

面板用户候选名单必须独立于地址筛选；不能因只查询公网汇总而漏掉仅有非公网记录的用户。具体查询 SQL、数据新鲜度、一致性快照、长查询失败与覆盖范围处理留待统一设计。

## 8. 数据保留、自动清理与配置规范

### 8.1 保留策略

| 数据 | 默认保留时间 | 清理方式 |
| --- | --- | --- |
| 网络明细 | 90 天 | 删除过期日分区 |
| 小时汇总 | 永久（0） | 默认不清理 |
| 程序信息 | 随明细引用保留 | 清理已无引用的元数据 |

保留时间可配置。最新确认的全局默认值为四个模块原始明细 90 天、小时汇总永久保留。Panel 默认每天执行清理，周期亦可配置。暂按自然日滚动管理；精确截止规则以及修改保留周期时的行为待统一清理规范确定。

若明细和汇总被配置为不同的保留时间，必须正确表达历史覆盖范围：明细被清理后，汇总仍可支持已保留小时的统计，但无法恢复具体 IP、程序或任意不足一小时的明细。不应将缺失历史数据当作零流量。程序元数据清理需避免删除仍被其他服务器或分区引用的信息。

### 8.2 全项目配置原则

禁止将可调整的运行参数写死在程序逻辑中。Agent 与 Panel 分别提供独立外部配置文件（分别使用 agent.yaml 和 panel.yaml，具体键名在实现阶段整理）。

| 配置归属 | 参数 | 默认或状态 |
| --- | --- | --- |
| Agent | Panel 连接地址 | 部署时指定 |
| Agent | 内核 Map 读取周期 | 1 秒 |
| Agent | 二级聚合周期 | 60 秒 |
| Agent | 数据上报周期 | 60 秒 |
| Panel | 网络明细保留时间 | 90 天 |
| Panel | 网络汇总保留时间 | 0（永久） |
| Panel | 清理任务周期 | 24 小时 |
| Panel | 数据库连接参数 | 部署时指定 |
| Panel | 监听地址及端口 | 待定 |
| Panel | 连接池大小、查询超时 | 待定 |

采集周期、上报周期、容量限制、超时、保留周期等运行参数默认纳入配置管理；提供默认配置与字段说明，启动时校验，修改配置无需重新编译，升级不得覆盖用户配置。敏感信息支持环境变量注入。是否支持热加载、具体配置字段名及合法取值范围待统一设计。

## 9. 网络模块遗留实现事项

以下为网络阶段遗留事项；已确认的公共规则以第 15 节为准，未确认的细节在实现和测试阶段验证，不擅自新增业务功能。

| 类别 | 待确定事项 |
| --- | --- |
| 通信 | 总体规则见第 15 节；具体 Protobuf 字段、压缩配置及接口实现在实现阶段细化。 |
| 时间 | 自然时间对齐规则见第 15 节；精度、非默认周期及异常由实现细化。 |
| 采集可靠性 | Map 容量、并发读删及丢失检测、短进程和 PID 复用、缺失元数据、域名解析边界。 |
| 写入 | pgx/pgxpool/COPY、单批次事务见第 15 节；并发、元数据去重等实现细节在实现阶段处理。 |
| 约束 | 网络明细主键、完整外键与 CHECK DDL、NULL 表达、数值溢出；不引入未经批准的进程身份字段。 |
| 汇总与查询 | 地址分类规则细节、汇总一致性、回填重建、查询路由、是否需要普通视图或物化视图、覆盖范围。 |
| 运维 | 分区预创建、清理任务、备份恢复、数据库版本迁移、配置兼容性与升级策略。 |
| 安全 | 完整命令行可能含密码或 Token；Panel 无访问认证，仅可信局域网部署，Agent 认证及 TLS 见第 15 节。 |
| 验收 | 大规模写入、近 7/30 天及全年查询、并发量、延迟目标、磁盘占用、故障行为等测试标准。 |

本轮并未实际运行新 PostgreSQL 方案的性能测试，也未提交代码、数据库迁移或部署变更。第一版索引、分区粒度、小时汇总结构均为已讨论的设计基线，后续以测试检验，不以推测代替实测。

## 10. 参考资料

1. [Picosnitch v2.2.1：eBPF 源码](https://github.com/elesiuta/picosnitch/blob/v2.2.1/src/picosnitch/bpf/picosnitch.bpf.c)；[用户态采集](https://github.com/elesiuta/picosnitch/blob/v2.2.1/src/picosnitch/subprocesses/monitor.py)；[二级聚合](https://github.com/elesiuta/picosnitch/blob/v2.2.1/src/picosnitch/subprocesses/secondary.py)；[数据库结构与索引](https://github.com/elesiuta/picosnitch/blob/v2.2.1/docs/schema.md)。
2. [哪吒监控](https://github.com/nezhahq/nezha)：集中式 Agent + Panel 架构参考。
3. [Sub2API](https://github.com/Wei-Shaw/sub2api)：PostgreSQL 部署及历史用量聚合参考，不直接照搬其业务结构。
4. PostgreSQL 官方文档：[数据类型](https://www.postgresql.org/docs/current/datatype.html)、[网络地址类型](https://www.postgresql.org/docs/current/datatype-net-types.html)、[表分区](https://www.postgresql.org/docs/current/ddl-partitioning.html)、[多列索引](https://www.postgresql.org/docs/current/indexes-multicolumn.html)、[BRIN](https://www.postgresql.org/docs/current/brin.html)、[仅索引扫描与覆盖索引](https://www.postgresql.org/docs/current/indexes-index-only-scans.html)。

---

## 11. GPU 与显存监控模块（V1 已完成设计）

本节以已经审核的采集、存储和计量方案为准；优先完成可运行版本，暂不展开低概率异常处理。沿用第 1 节的中心化架构：Agent 直接采集并批量上报，Panel 持久化及汇总，统一 PostgreSQL。仅监控，不调度、不限额、不改变用户运行任务的方式。

### 11.1 开源实现参考与复用边界

| 项目 | 参考内容 | 本项目采用方式 |
| --- | --- | --- |
| [nvitop](https://github.com/XuehaiPan/nvitop) | NVIDIA GPU 和进程信息采集、NVML 接口封装、利用率与进程身份关联 | 主要采集参考，Agent 直接调用 NVML，不解析 nvidia-smi 文本，不要求部署 nvitop 服务。 |
| [nvitop-exporter](https://github.com/XuehaiPan/nvitop/tree/main/nvitop-exporter) | 周期采集、设备与进程指标导出 | 参考定时采样与指标组织；不采用 Prometheus 作为存储引擎，不要求额外安装 exporter。 |
| [Cluster GPU Monitor](https://github.com/MrZoyo/cluster-gpu-monitor) | 无统一调度器的 GPU 集群监控、用户 GPU 时间统计 | 参考用户资源统计及历史采样组织；不直接采用其共享卡时计量。 |
| [GPU Observatory](https://github.com/MicDZ/gpu-observatory) | Agent 主动上报、历史统计、用户 GPU 使用视图 | 参考部署与历史统计，Slurm 不是 ICPS 的必要依赖。 |
| [NVIDIA DCGM](https://github.com/NVIDIA/DCGM) / [dcgm-exporter](https://github.com/NVIDIA/dcgm-exporter) | 更深入的设备性能指标 | 仅作为后续扩展对照，V1 不依赖 DCGM。 |

源码入口（使用时核对目标版本）：

- nvitop：[设备接口与 GPU 进程查询](https://github.com/XuehaiPan/nvitop/blob/main/nvitop/api/device.py)、[进程信息](https://github.com/XuehaiPan/nvitop/blob/main/nvitop/api/process.py)、[CLI 采样参数](https://github.com/XuehaiPan/nvitop/blob/main/nvitop/cli.py)。
- nvitop-exporter：[采集器](https://github.com/XuehaiPan/nvitop/blob/main/nvitop-exporter/nvitop_exporter/exporter.py)、[CLI 参数](https://github.com/XuehaiPan/nvitop/blob/main/nvitop-exporter/nvitop_exporter/cli.py)、[README](https://github.com/XuehaiPan/nvitop/blob/main/nvitop-exporter/README.md)。
- [NVIDIA NVML 官方 API](https://docs.nvidia.com/deploy/nvml-api/)；[Linux 进程 stat](https://man7.org/linux/man-pages/man5/proc_pid_stat.5.html)。
- [Cluster GPU Monitor 架构](https://github.com/MrZoyo/cluster-gpu-monitor/blob/main/docs/ARCHITECTURE.en.md)、[GPU Observatory 历史统计](https://github.com/MicDZ/gpu-observatory/blob/main/docs/HISTORY.md)。

nvitop 直接查询 NVML，使用 psutil 获取宿主机进程信息。其终端默认刷新周期约 2 秒，exporter 默认约 1 秒，CLI 支持最短 0.25 秒的配置；实际驱动指标更新周期不等同于轮询周期。ICPS 的三维相对当量、零利用率按进程数分配及综合权重均为本项目独立规定，不宣称是上述开源项目的算法。

### 11.2 采集范围与指标

V1 支持 NVIDIA GPU。以物理 GPU UUID 作为稳定设备识别依据；GPU index 为本次设备枚举编号。采集全部 UID，UID 筛选只影响 UI 与查询，不参与基础统计或当量分配。

| 采集层次 | 数据 | 接口或来源 |
| --- | --- | --- |
| 设备信息 | GPU UUID、index、型号、总显存容量 | NVML 设备接口 |
| 整卡 | 已用显存字节数 | `nvmlDeviceGetMemoryInfo` |
| 整卡 | GPU 核心利用率、显存访问利用率 | `nvmlDeviceGetUtilizationRates` |
| 整卡 | 编码器、解码器利用率 | NVML Encoder/Decoder Utilization 接口 |
| 进程 | PID、显存占用字节数 | NVML Compute/Graphics Running Processes 接口 |
| 进程 | SM 利用率、显存访问利用率、编码器及解码器利用率 | `nvmlDeviceGetProcessUtilization` 或对应驱动支持的新版接口 |
| 进程 | UID、PID、启动时间、名称、可执行路径、完整命令行 | Linux `/proc` 等宿主机接口 |
| 整卡 | GPU 进程数量 | 对本轮枚举的进程去重后统计 |

同一 PID 在同一 GPU 上只计一次；同一 PID 使用多张 GPU 时，各卡分别记录。使用 `(PID, process_start_time)` 区分进程实例。程序信息复用名称、路径、命令行三元组，不额外要求 GPU 父进程或祖父进程字段。

显存容量占用是字节数；显存访问利用率是 NVML 提供的百分比，不是实际带宽 GB/s。“带宽当量”是以显存访问利用率为依据的统计分摊值，不代表实际传输字节数。进程级 SM 活动率也不是 SM occupancy 或实际 FLOPS。V1 不要求进程功耗、Tensor/FP 单元利用率及独立的进程显存容量占比字段。硬件/驱动不支持的指标应区别于真实零值；复杂异常计量策略暂缓。

### 11.3 采集、上报及保留周期

| 参数 | 默认方案 |
| --- | --- |
| 采样周期 | 1 秒，可配置；此前讨论的最短轮询周期为 250 ms |
| Agent 时间聚合 | 每帧分配当量，按自然分钟合并 |
| Agent 上报周期 | 60 秒，批量主动上报 |
| Panel 汇总粒度 | 1 分钟和 1 小时，随上报批次增量更新 |
| 整卡、进程分钟明细和用户分钟统计 | 90 天 |
| 整卡与用户小时汇总 | 永久 |
| GPU 设备元数据 | 永久 |

保留周期可配置，0 表示永久保留。明细按日分区清理，分钟统计按相同期限清理，小时汇总独立保留。程序元数据清理必须考虑网络、CPU 和 GPU 明细引用。

### 11.4 GPU 占用、空闲与当量卡时

**占用判据：至少一个用户进程实际占用显存（大于 0）。** 无用户占用显存即空闲，不给任何用户分配卡时；不能用整卡驱动保留显存或 GPU 核心是否忙碌替代此判据。单用户占用时，即使核心和显存访问利用率较低或为 0，三个当量均计为完整占用时间。

对每张物理 GPU、每轮有效采样，先按 UID 汇总实际占用显存的进程，再计算相对份额。记用户 u 的显存字节总数为 M_u，SM 利用率之和为 C_u，显存访问利用率之和为 B_u，进程数为 N_u；统计区间长度为 dt 秒（正常默认 1 秒）。所有分母均基于该卡所有占用用户，不受 UI 筛选影响。

| 指标 | 当量卡秒增量 |
| --- | --- |
| 显存当量 | dt × M_u / sum(M) |
| 核心当量 | 若 sum(C) > 0：dt × C_u / sum(C)；若全部为 0：dt × N_u / sum(N) |
| 带宽当量 | 若 sum(B) > 0：dt × B_u / sum(B)；若全部为 0：dt × N_u / sum(N) |

核心与带宽各自独立判断零值回退；不得在真实为零时改用显存占比。显存当量只对显存已被用户占用的时间计算，不需要零显存均分规则。一个占用卡小时在每个维度产生且只产生 1 当量卡时；空闲不产生任何用户当量。三维当量必须先逐轮计算再累加，不能先对一小时的利用率取平均后分摊。

多人共享时，任一占用进程缺失核心或显存访问读数，该帧跳过对应维度的分摊。查询继续累加该维度可归因的帧，整个时段完全缺少可归因帧时该维度为空。历史小时汇总保留各维度的有效观测秒数，既有汇总可直接按这一口径查询。

综合当量按三个独立当量的加权平均计算，默认显存:核心:带宽 = 5:3:2。

`综合当量 = (w_memory × 显存当量 + w_core × 核心当量 + w_bandwidth × 带宽当量) / (w_memory + w_core + w_bandwidth)`

权重允许非负数且不能全部为零。综合当量查询时计算，不单独存储；调整权重后历史综合当量按新权重展示，独立当量无需重算。编码器/解码器仍采集，但不纳入综合当量。不同型号物理 GPU 按卡计量，不按算力或显存容量折算为统一型号。

例：一张 GPU 被 A、B 共享 1 小时，显存分别为 30 GiB、10 GiB，进程数分别为 2、3，两项利用率均为 0。

| 指标 | A | B |
| --- | ---: | ---: |
| 显存当量卡时 | 0.75 | 0.25 |
| 核心当量卡时 | 0.40 | 0.60 |
| 带宽当量卡时 | 0.40 | 0.60 |
| 综合当量卡时（5:3:2） | 0.575 | 0.425 |

整体统计需提供：总观测卡时、已占用卡时、空闲卡时、占用率、空闲率、真实平均 GPU 核心利用率，以及已采集的显存访问和容量指标。占用率与真实核心利用率不是同一个指标：占用率 = 已占用卡时 / 有效观测卡时；空闲率 = 空闲卡时 / 有效观测卡时。用户占用时长可因共享而重复，不能直接相加作为整卡占用时长；当量卡时在正常完整数据下满足守恒。

### 11.5 PostgreSQL 表结构

设备元数据和程序元数据独立，整卡及进程分钟明细分别存储。设备与用户各有分钟和小时汇总。字段以 [005 迁移](../panel/store/migrations/005_detail_windows.sql) 为准。

#### 11.5.1 `gpu_devices` 设备信息表

| 字段 | 类型 | 含义 |
| --- | --- | --- |
| id | BIGINT | 设备主键 |
| server_id | BIGINT | 服务器 ID |
| uuid | TEXT | GPU UUID |
| name | TEXT | GPU 型号 |
| memory_total | BIGINT | 总显存字节数 |

设备以 `(server_id, uuid)` 逻辑唯一；不按时间分区。具体元数据约束随公共设计确定。

#### 11.5.2 `gpu_device_samples` 整卡分钟明细

| 字段 | 类型 | 含义 |
| --- | --- | --- |
| server_id | BIGINT | 服务器 ID |
| gpu_id | BIGINT | 设备 ID |
| timestamp | TIMESTAMPTZ | 采样时间 |
| gpu_index | INTEGER | GPU 枚举编号 |
| memory_used | BIGINT | 已用显存字节数 |
| gpu_utilization | SMALLINT | GPU 核心利用率（0–100） |
| memory_utilization | SMALLINT | 显存访问利用率（0–100） |
| encoder_utilization | SMALLINT | 编码器利用率（0–100） |
| decoder_utilization | SMALLINT | 解码器利用率（0–100） |
| process_count | INTEGER | 末帧 GPU 进程数量 |
| sampled_at | TIMESTAMPTZ | 末帧采样时间 |
| memory_sampled_at, last_memory_used | TIMESTAMPTZ, BIGINT | 本分钟最后一次有效显存读数的时间和字节数 |

#### 11.5.3 `gpu_process_samples` 进程分钟明细

显存和活动率列按有效时长加权，`present_at_end` 和 `last_memory_used` 保存末帧进程状态。用户当量来自每一帧的分配结果，独立于这些均值。

| 字段 | 类型 | 含义 |
| --- | --- | --- |
| server_id | BIGINT | 服务器 ID |
| gpu_id | BIGINT | 设备 ID |
| timestamp | TIMESTAMPTZ | 采样时间 |
| uid | BIGINT | Linux UID |
| pid | INTEGER | 进程 PID |
| process_start_time | TIMESTAMPTZ | 进程启动时间 |
| exe_id | BIGINT | 程序信息 ID |
| memory_used | BIGINT | 进程占用显存字节数 |
| sm_utilization | SMALLINT | 进程 SM 利用率（0–100） |
| memory_utilization | SMALLINT | 进程显存访问利用率（0–100） |
| encoder_utilization | SMALLINT | 进程编码器利用率（0–100） |
| decoder_utilization | SMALLINT | 进程解码器利用率（0–100） |

`exe_id` 复用全局程序信息表 `executables`（第 6.3、15 节）；最终外键和去重实现在实现阶段细化。不可用的利用率可空，不额外规定复杂补偿机制。

#### 11.5.4 `gpu_device_hourly` 整卡小时汇总表

每服务器、每物理 GPU、每小时一条。

| 字段 | 类型 | 含义 |
| --- | --- | --- |
| server_id | BIGINT | 服务器 ID |
| gpu_id | BIGINT | GPU ID |
| hour | TIMESTAMPTZ | 小时起始时间 |
| observed_seconds | DOUBLE PRECISION | 有效观测时长 |
| occupied_seconds | DOUBLE PRECISION | 用户占用时长 |
| idle_seconds | DOUBLE PRECISION | 空闲时长 |
| gpu_utilization_integral | DOUBLE PRECISION | 核心利用率时间积分 |
| memory_utilization_integral | DOUBLE PRECISION | 显存访问利用率时间积分 |
| memory_used_integral | DOUBLE PRECISION | 已用显存时间积分 |
| encoder_utilization_integral | DOUBLE PRECISION | 编码器利用率时间积分 |
| decoder_utilization_integral | DOUBLE PRECISION | 解码器利用率时间积分 |
| memory_used_max | BIGINT | 峰值已用显存字节数 |

联合主键：`server_id, hour, gpu_id`。

#### 11.5.5 `gpu_user_hourly` 用户小时汇总表

每服务器、每物理 GPU、每 UID、每小时一条有占用记录的汇总。

| 字段 | 类型 | 含义 |
| --- | --- | --- |
| server_id | BIGINT | 服务器 ID |
| gpu_id | BIGINT | GPU ID |
| hour | TIMESTAMPTZ | 小时起始时间 |
| uid | BIGINT | 用户 UID |
| occupied_seconds | DOUBLE PRECISION | 用户在该卡上的占用时长 |
| memory_equivalent_seconds | DOUBLE PRECISION | 显存当量卡秒 |
| core_equivalent_seconds | DOUBLE PRECISION | 核心当量卡秒 |
| bandwidth_equivalent_seconds | DOUBLE PRECISION | 带宽当量卡秒 |
| memory_used_integral | DOUBLE PRECISION | 用户显存占用时间积分 |
| memory_used_max | BIGINT | 用户同时占用显存的峰值字节数 |
| encoder_utilization_integral | DOUBLE PRECISION | 用户编码器利用率时间积分 |
| decoder_utilization_integral | DOUBLE PRECISION | 用户解码器利用率时间积分 |

联合主键：`server_id, hour, uid, gpu_id`。时间积分以百分比×秒或字节×秒存储，跨小时平均值通过累计积分除以累计观测秒数计算，而非对小时平均值再做简单平均。峰值按先汇总用户同卡同时刻进程显存、再取窗口最大值计算；跨卡峰值不得直接将不同时间的峰值相加。此前提出分别记录每项指标的有效时长；其具体字段名及缺失值分摊机制不作为当前 V1 阻塞要求，留待实际运行后完善。

### 11.6 分区与索引（已审核）

原始两张采样表与网络明细相同，一级按 `server_id` LIST 分区，二级按 `timestamp` 的自然日 RANGE 分区。Panel 自动维护。小时汇总表只按服务器 LIST 分区，不做二级时间分区；设备元数据不分区。时间边界沿用公共时间约定（默认时区为 Asia/Shanghai）。

| 原始数据表 | 索引字段顺序 | 类型 |
| --- | --- | --- |
| gpu_device_samples | timestamp | BRIN |
| gpu_device_samples | gpu_id, timestamp | B-tree |
| gpu_process_samples | timestamp | BRIN |
| gpu_process_samples | uid, timestamp, gpu_id | B-tree |

共四个明细查询索引。进程表不再建立 `uid, timestamp`、`gpu_id, timestamp` 或原先的 `uid, gpu_id, timestamp` 索引；不为 PID、程序信息及利用率单独建立索引。以用户及时间查询为主，长时段使用小时汇总。整卡表保留单卡历史查询索引。小时表仅采用上节联合主键自带的索引，不增加额外查询索引。明细主键及约束在实现阶段细化，V1 不另行实现业务批次去重，不能自行增加未经审核的查询索引。

### 11.7 增量汇总与查询

Agent 每轮按第 11.4 节计算份额，累加各当量卡秒、占用秒数和积分，记录峰值。Panel 按上报批次写入分钟明细，同一事务内将本批增量分别合入分钟表和小时表。峰值更新取最大值。

用户可按服务器、时间、UID、GPU 查询。长期统计展示四类用户当量卡时，以及整体利用率、占用率和空闲率。用户筛选保留已计算的相对份额，卡秒转换为卡时除以 3600。完整小时读取小时汇总，未对齐小时的边缘区间读取分钟统计和仍待转换的历史样本。超过 90 天的历史默认只能按整小时统计。

### 11.8 配置与 V1 边界

| 配置归属 | 配置项 | 默认值 |
| --- | --- | --- |
| Agent | GPU 采样周期 | 1 秒 |
| Agent | 数据上报周期 | 60 秒 |
| Panel | GPU 原始数据保留天数 | 90 |
| Panel | GPU 小时数据保留天数 | 0（永久） |
| Panel | 显存、核心、带宽当量权重 | 5、3、2 |
| Panel | 清理任务周期 | 沿用公共默认 24 小时 |

示意配置（具体公共键名后续统一）：

```yaml
gpu:
  equivalent_weights:
    memory: 5
    core: 3
    bandwidth: 2
```

采样中断处理、部分用户利用率缺失时的当量分配、综合当量缺失维度的处理，已明确暂缓，不在 V1 增加复杂防御机制。不要将这些未定策略写成当前交付的硬性要求。通信、写入、批次幂等、事务、账号解析、公共元数据、配置命名、备份恢复与性能验收仍与其他模块统一设计。

本节为设计规范，无代码实现或实测结论。最小验收应覆盖单用户独占、多用户相对分配、零利用率按进程数分配、空闲无用户当量、5:3:2 权重变更、小时汇总与原始数据正常查询。

## 12. CPU 与内存监控模块（V1 设计完成）

本节以已讨论的四表方案为基线，并按用户最终确认修订：CPU 1 秒采样、60 秒聚合；内存采用 PSS，每 60 秒采样一次。保留时间、分区与索引沿用上一轮 CPU 方案。下文细化字段及分钟窗口实现口径是用于开发的设计基线，不代表用户逐字段单独审核。

### 12.1 开源参考与采集实现

| 参考项目 | 参考内容及源码入口 |
| --- | --- |
| [prometheus/procfs](https://github.com/prometheus/procfs) | Go 语言读取 /proc；参考 [proc_stat.go](https://github.com/prometheus/procfs/blob/master/proc_stat.go)、[proc_smaps.go](https://github.com/prometheus/procfs/blob/master/proc_smaps.go)。 |
| [node_exporter](https://github.com/prometheus/node_exporter) | 整机 CPU、内存指标组织；参考 [collector](https://github.com/prometheus/node_exporter/tree/master/collector)。 |
| [process-exporter](https://github.com/ncabatoff/process-exporter) | 进程采集、身份识别与分组；参考仓库实现，不照搬其进程分组口径。 |
| [atop](https://github.com/Atoptool/atop) | 整机与进程历史采集；参考其 Linux 进程统计实现。 |
| [sysstat](https://github.com/sysstat/sysstat) | pidstat 与 sar 的 CPU 时间增量及整机统计；参考 [pidstat.c](https://github.com/sysstat/sysstat/blob/master/pidstat.c)。 |
| [Linux 内核 /proc 文档](https://docs.kernel.org/filesystems/proc.html) | CPU 计数器、RSS、PSS、smaps_rollup 语义。 |

Agent 直接读取 Linux /proc，不额外部署上述服务，不使用 eBPF 采集本模块。整机 CPU 读取 `/proc/stat`，进程 CPU 时间和启动时间读取 `/proc/[pid]/stat`；UID 从 `/proc/[pid]/status` 获取，程序身份从 procfs 获取。整机内存读取 `/proc/meminfo`，进程内存从 `/proc/[pid]/smaps_rollup` 读取 PSS。RSS、VSS 不作为用户内存计量依据，不增加高频 RSS 采集。PSS 采集开销尚未在实验室服务器实测。

### 12.2 计量与时间窗口

- 采集全部 UID，不因 UI 默认用户筛选而丢弃数据。CPU 计量是逻辑核心实际消耗时间，不像 GPU 分摊占用时间。CPU 核心时 = (用户态 CPU 时间 + 内核态 CPU 时间) / 3600（时间单位为秒）；1 核 50% 利用率持续 1 小时 = 0.5 Core·h，8 核各 50% = 4 Core·h。原始累计 tick 按系统 CLK_TCK 换算，不硬编码频率。
- CPU 每 1 秒读取一次，Agent 按 60 秒窗口累加计数差值，不保留秒级历史明细。进程以 UID、PID、启动时间和程序身份聚合，不跨进程合并。首轮累计计数不能直接当作本窗口的增量。
- PSS 将共享常驻物理内存按共享映射份额分摊；每 60 秒采集一次，按 UID 求和。PSS 是采样瞬时值，并非过去 60 秒的平均值。按 PSS × 代表的采样时长估算 GiB·h（字节秒除以 2^30 × 3600）。峰值是采样峰值，不保证捕获短时峰值。接受低频 PSS 的误差，不增加 RSS 高频采样或校正模型。整机内存独立按 total - available 计算，不以进程 PSS 之和代替整机已用内存。
- 默认整机内存与进程 PSS 同为 60 秒采样；此为实现基线。分钟批次分别承载 CPU 增量及内存瞬时采样，不把 PSS 标成 CPU 的分钟平均值。整机 CPU 利用率、idle、iowait 分别基于 /proc/stat 时间增量计算；guest/guest_nice 已包含在 user/nice 中，不重复计入总 CPU 时间。

### 12.3 PostgreSQL 数据表

以下四张业务表；进程程序信息通过 `exe_id` 复用公共程序信息结构，统一使用 `executables`（见第 15 节），具体去重实现在实现阶段细化。CPU 时间增量/累计值以纳秒 BIGINT 存储，容量以字节 BIGINT 存储，积分以字节秒 DOUBLE PRECISION 存储，时间戳使用 TIMESTAMPTZ。

#### 12.3.1 `cpu_memory_host_samples`（整机分钟明细）

| 字段 | 类型 | 含义 |
| --- | --- | --- |
| server_id | BIGINT | 服务器 ID |
| timestamp | TIMESTAMPTZ | CPU 聚合窗口起点 |
| observed_seconds | DOUBLE PRECISION | CPU 窗口观测时长 |
| cpu_count | INTEGER | 逻辑核心数 |
| cpu_user, cpu_system, cpu_nice, cpu_idle, cpu_iowait, cpu_irq, cpu_softirq, cpu_steal | BIGINT（各字段） | 窗口内各类 CPU 时间增量（ns） |
| memory_sample_time | TIMESTAMPTZ | 内存瞬时采样时间 |
| memory_total, memory_available, memory_free, memory_cached, memory_buffers | BIGINT（各字段） | 整机瞬时内存容量 |
| swap_total, swap_free | BIGINT（各字段） | 整机瞬时 Swap 容量 |

#### 12.3.2 `cpu_memory_process_samples`（进程五分钟明细）

每分钟提前发送 UID 的 CPU 增量和同一轮 PSS 合计。Panel 以 `cpu_memory_user_minutes` 保留分钟统计，并增量更新用户小时汇总。进程明细按自然五分钟窗口起点归属。

| 字段 | 类型 | 含义 |
| --- | --- | --- |
| server_id | BIGINT | 服务器 ID |
| timestamp | TIMESTAMPTZ | CPU 聚合窗口起点 |
| uid | BIGINT | 用户 UID |
| pid | INTEGER | 进程 ID |
| process_start_time | TIMESTAMPTZ | 进程启动时间 |
| exe_id | BIGINT | 程序信息引用 |
| observed_seconds | DOUBLE PRECISION | 进程 CPU 观测时长 |
| cpu_user, cpu_system | BIGINT（各字段） | 窗口 CPU 时间增量（ns） |
| thread_count_max | INTEGER | 窗口观测到的最大线程数 |
| memory_sample_time | TIMESTAMPTZ | 窗口内最后一次 PSS 采样时间 |
| memory_pss | BIGINT | 按有效时长加权的 PSS（字节） |
| swap_pss | BIGINT | 按有效时长加权的 SwapPss（字节） |

保留 CPU 窗口内出现但在内存采样时已经退出的进程 CPU 记录；没有对应 PSS 样本则不伪造为 0。RSS/VSS、RssAnon/RssFile/RssShmem 等原拟字段不再作为本模块默认进程内存采集字段；SwapPss 作为原 Swap 字段的对应参考口径，单独统计，不与物理内存 PSS 相加。其采集、整机内存周期及额外窗口字段是方案细化而非用户逐项确认。

#### 12.3.3 `cpu_memory_host_hourly`（整机小时汇总）

| 字段 | 类型 | 含义 |
| --- | --- | --- |
| server_id | BIGINT | 服务器 ID |
| hour | TIMESTAMPTZ | 小时起点 |
| observed_seconds | DOUBLE PRECISION | CPU 观测时长 |
| cpu_user, cpu_system, cpu_nice, cpu_idle, cpu_iowait, cpu_irq, cpu_softirq, cpu_steal | BIGINT（各字段） | 各类 CPU 时间累计值（ns） |
| memory_observed_seconds | DOUBLE PRECISION | 内存样本所代表的时长 |
| memory_total_integral, memory_used_integral | DOUBLE PRECISION（各字段） | 总量和已用内存字节秒 |
| memory_used_max | BIGINT | 已用内存采样峰值 |
| swap_total_integral, swap_used_integral | DOUBLE PRECISION（各字段） | Swap 总量和已用字节秒 |
| swap_used_max | BIGINT | Swap 采样峰值 |

联合主键 `server_id, hour`。

#### 12.3.4 `cpu_memory_user_hourly`（用户小时汇总）

| 字段 | 类型 | 含义 |
| --- | --- | --- |
| server_id | BIGINT | 服务器 ID |
| hour | TIMESTAMPTZ | 小时起点 |
| uid | BIGINT | 用户 UID |
| cpu_user, cpu_system | BIGINT（各字段） | 用户 CPU 时间累计值（ns） |
| memory_pss_integral | DOUBLE PRECISION | 用户 PSS 字节秒估算值 |
| memory_pss_max | BIGINT | 用户 PSS 采样峰值 |
| swap_pss_integral | DOUBLE PRECISION | 用户 SwapPss 字节秒估算值 |
| swap_pss_max | BIGINT | 用户 SwapPss 采样峰值 |

联合主键 `server_id, hour, uid`。每轮先汇总同 UID 的进程内存，再取小时峰值；不能将每个进程的独立峰值相加作为用户峰值。Panel 随上报增量更新汇总，CPU 时间及积分累加，峰值取 max；不将各小时平均值简单平均。正常业务先运行，不引入复杂异常补偿和短生命周期进程额外记账。

### 12.4 分区、索引、配置及保留

分钟明细按服务器 LIST、按自然日 RANGE 两级分区；小时汇总只按服务器分区。Panel 自动维护。索引沿用本模块既有待审核方案作为基线：

| 表 | 索引 |
| --- | --- |
| cpu_memory_host_samples | timestamp BRIN |
| cpu_memory_process_samples | timestamp BRIN；uid, timestamp B-tree |
| cpu_memory_host_hourly | 联合主键自带索引 |
| cpu_memory_user_hourly | 联合主键自带索引 |

不增加其他业务查询索引。

| 配置项 | 默认值 |
| --- | --- |
| Agent CPU 采样 | 1 秒 |
| Agent 主机和用户 CPU 聚合 | 60 秒 |
| Agent 进程 CPU 与内存明细 | 5 分钟 |
| Agent PSS 采样（独立参数） | 60 秒 |
| Agent 批量上报 | 60 秒 |
| Panel 明细保留 | 90 天 |
| Panel 汇总粒度 | 1 小时 |
| Panel 小时汇总保留 | 0（永久） |

所有周期可配置。分钟明细用于近 90 天进程溯源，完整小时优先使用汇总；非完整小时在明细保留范围内使用分钟数据。超过 90 天只保留小时统计；分钟聚合本身也不能恢复秒级变化。内存 GiB·h 始终是离散 PSS 样本估算。时间窗口与事务见第 15 节；非默认周期组合、批次关联及异常处理在实现阶段细化，不阻塞本模块完成。

最小验收：CPU 50% × 1h = 0.5 核时；同 UID 多进程 CPU 时间相加；每分钟 PSS 正确按 UID 加和并累计容量时；进程 CPU 每分钟聚合、PSS 每分钟采样；历史分区与保留策略正常运行。尚无新版性能实测结论。

## 13. 磁盘容量监控：用户家目录

### 13.0 已确认的改造方向

家目录扫描参考 Syncthing 的文件变更监听和 gdu 的容量计算。部署验收还需观察首次完整扫描的存储 I/O。

- 初次扫描按用户家目录顺序进行，读取元数据，按实际分配空间计算并处理硬链接。每个家目录完成后独立上报，记录扫描开始、完成、失败和耗时。
- Agent 用本地持久化索引保存增量计算所需的路径、文件标识和占用；控制扫描批量及数据库缓存，不在 Go 堆中保留完整文件树。只上报家目录汇总，不上报文件索引。
- 通过 inotify 收集变化，默认每小时合并并处理一次，每七天全量校准一次。首次扫描期间和增量处理期间产生的事件需要继续接收，避免处理窗口内遗漏。全量与增量任务不得重叠。
- 监听失败、队列溢出、索引不一致或 Agent 离线期间的变化需要通过全量校准恢复。校准失败保留上次成功结果及其真实统计时间，并记录失败原因。不可把旧值赋予新的扫描时间。
- 目录递归监听会占用内核内存，监听数量受系统限制；索引还会占用本地磁盘。上线前实测首次和后续扫描的进程常驻内存、服务总内存、监听数、索引体积、耗时与 I/O。覆盖不足时记录状态并进入校准流程，不擅自修改系统限制。
- 验证文件增长、增删、重命名、目录移动、硬链接、符号链接、跨挂载、事件丢失、扫描中断和重启。与相同口径的全量统计对照，确认每个用户独立出结果。

本节 13.2 至 13.4 记录当前实现。现有数据库和 API 的时间字段记录成功扫描完成时间。

### 13.1 需求与统计口径

本子模块只统计各用户实际家目录的磁盘占用及历史变化，不统计用户在家目录之外的文件，不提供文件级查询，不进行磁盘配额管理。通过 NSS（如 getent passwd）获取 UID 与实际家目录，不写死 /home；采集不使用面板默认 UID 筛选。

容量按文件实际分配空间（Linux `st_blocks × 512` 字节）统计，而非文件逻辑长度。参考 gdu 的硬链接去重和目录遍历处理；不读取文件内容，不计算文件哈希。统计为目录树占用而非按文件所有者记账，也不保证等于文件系统独占物理空间（如共享数据块）。符号链接本身计入分配空间，不跟随链接扫描目标。子挂载点不纳入家目录扫描。多个 UID 共用同一实际家目录时各自上报同一容量。

### 13.2 开源参考与复用边界

| 项目及入口 | 参考内容 | 不采用的部分 |
| --- | --- | --- |
| [Syncthing](https://github.com/syncthing/syncthing)；[文件系统层](https://github.com/syncthing/syncthing/tree/main/lib/fs)、[事件聚合](https://github.com/syncthing/syncthing/tree/main/lib/watchaggregator)、[扫描调度](https://github.com/syncthing/syncthing/blob/main/lib/model/folder.go) | 文件变更监听、事件合并、局部扫描、周期性全量校准 | 同步协议、文件版本控制、内容哈希、设备通信 |
| [gdu](https://github.com/dundee/gdu) | 文件遍历、实际磁盘占用计算、硬链接处理、机械盘顺序扫描及低内存统计思路 | 交互界面、可视化 |
| [duc](https://github.com/zevv/duc) | 持久化目录容量索引的参考 | 不部署独立服务 |
| [Robinhood](https://github.com/cea-hpc/robinhood) | HPC 文件系统索引、基于变更日志的增量维护 | 不要求 Lustre 或专用文件系统日志 |

主要采用 Syncthing 的扫描机制与 gdu 的容量计算思路，优先复用成熟实现，避免从零开发通用扫描器。两者均为 Go 项目；具体可复用 API、源码版本、许可兼容性及集成方式须在开发时核对。本方案不承诺可直接导入全部内部模块，也不要求独立部署这些软件。本次文档更新未重新联网核验源码入口。

### 13.3 采集流程

```mermaid
flowchart TD
    A[筛选 UID 并获取家目录] --> B[逐个低优先级全量扫描]
    B --> C[本地 SQLite 容量索引]
    W[持续监听文件变化] --> D[合并待扫描路径]
    D --> E[每小时更新受影响路径]
    E --> C
    F[每七天全量校准] --> C
    C --> G[每个家目录扫描成功后上报]
```

- 家目录容量仅采集 root（UID 0）和 UID ≥ 1000 的账户。Agent 在解析家目录路径前应用此规则。
- 首次启动或重启时逐个遍历家目录的文件元数据并建立监听。磁盘已有索引时，按路径比较设备、inode 和分配字节数，复用未变化的记录。启动和定期校准时，SQLite 用临时表记录本轮观察到的路径，遍历成功后删除索引中已消失的路径。每个家目录使用独立事务，成功后立即输出结果，失败时回滚，保留之前成功结果及时间。符合条件的多个用户共用实际家目录时，各 UID 共用一次扫描结果。
- 监听期间合并变化路径，默认每小时处理一次。更改期间继续收集事件。监听不可用、队列溢出或监听不足时进行全量校准，失败的家目录在下一轮重试。每周进行全量校准，修正无法收到通知的变化，例如通过家目录外的硬链接写入。
- SQLite 索引保存路径、设备、inode 和已分配字节数，逐批读取目录，SQLite 页缓存上限约 16 MiB。监听器按目录保存状态，内核 inotify 资源随目录数量增加。单家目录更新通过事务原子提交，索引数据库与单独的上报归档数据库用途不同。
- 如果索引自身位于受扫描家目录内，排除索引数据库及其 `-wal`、`-shm`、`-journal` 文件以避免索引写入触发自身扫描。该目录下其他文件继续统计。
- 低优先级扫描采用单线程、nice 19 和 I/O idle。I/O 调度效果依赖内核及设备。扫描无法跟随符号链接或跨越子挂载点。

### 13.4 周期及上报

| 配置项 | 默认值 | 行为 |
| --- | --- | --- |
| `disk.index_path` | `./data/disk-index.sqlite` | 持久化索引路径，按服务工作目录解析 |
| `disk.incremental_interval` | 1 小时 | 处理合并的文件变更 |
| `disk.full_interval` | 7 天 | 全量校准 |
| `disk.nice` | 19 | 扫描线程 CPU nice |
| `disk.io_idle` | true | 尝试使用 idle I/O 调度类 |
| Agent 上报周期 | 60 秒 | 批量发送已完成的采集结果 |

旧配置中的 `snapshot_interval` 和 `debounce_interval` 仍可读取，但新版扫描器不使用这两项。每次成功的全量或增量扫描产生一个样本，时间表示该次扫描完成时间。无变化时不生成重复样本，历史图表可能存在空小时，当前容量接口返回明细保留期内最近一次成功结果。扫描失败不会赋予旧值新时间。仅上报家目录汇总，不上传文件级索引。

在测试目录创建普通文件和子目录，分别核对初次扫描及增量结果与 `du -s -B1 --one-file-system`。部署前另外测量真实家目录的耗时、服务总内存及存储 I/O。

### 13.5 PostgreSQL 数据表、分区与保留

`disk_home_samples`：成功扫描的容量明细。

| 字段 | 类型 | 含义 |
| --- | --- | --- |
| server_id | BIGINT | 服务器 ID |
| timestamp | TIMESTAMPTZ | 快照时间 |
| uid | BIGINT | 用户 UID |
| home_path | TEXT | 家目录路径 |
| used_bytes | BIGINT | 实际占用字节数 |

`disk_home_hourly`：小时增量汇总。

| 字段 | 类型 | 含义 |
| --- | --- | --- |
| server_id | BIGINT | 服务器 ID |
| hour | TIMESTAMPTZ | 小时开始时间 |
| uid | BIGINT | 用户 UID |
| home_path | TEXT | 家目录路径 |
| min_bytes | BIGINT | 采样最小值 |
| max_bytes | BIGINT | 采样最大值 |
| sum_bytes | BIGINT | 有效采样容量之和 |
| sample_count | INTEGER | 有效采样次数 |

| 项目 | 分钟明细 | 小时汇总 |
| --- | --- | --- |
| 分区 | LIST server_id | LIST server_id |
| 联合主键 | server_id, timestamp, uid | server_id, hour, uid |
| 额外索引 | 无 | 无 |
| 默认保留 | 90 天 | 永久 |

两表均不设日分区，仅使用主键 B-tree；Panel 自动管理。随批次更新小时 min、max、sum、count，平均容量查询时由 sum/count 计算，跨小时以采样次数加权；不保存小时最后一次采样值。保留周期可配置；明细按时间删除过期记录，具体清理机制随公共设计确定。当前容量读取最新分钟快照；历史查询完整小时走汇总，非完整小时在明细覆盖期内走明细。容量之和只用于计算平均值，不代表累计磁盘消耗。家目录变更时小时路径归属、累计值溢出与缺失样本处理待公共或实现阶段明确。

## 14. Agent 基础工程架构

### 14.1 已确认的选型

- 开发语言：Go；仓库根目录下的 `./agent` 为 Agent 开发目录。
- 工程架构以 [nezhahq/agent](https://github.com/nezhahq/agent) 为主要参考，沿用成熟工程组织与生命周期管理思路，而非从零设计。
- 保持单二进制、systemd 部署；仅采集、统计及主动上报，不提供远程控制。

### 14.2 开源依据与适配边界

依据 [哪吒 V2 Agent 官方开发文档](https://nezha.wiki/developer/agent-development.html) 和公开仓库目录（2026-12-01 核对），开发时参考以下源码入口：

| 入口 | 参考内容 | ICPS 适配要求 |
|---|---|---|
| [cmd/agent](https://github.com/nezhahq/agent/tree/main/cmd/agent) | 程序入口、会话、生命周期、上报调度 | 独立采集任务、统一退出与资源回收；不改变已确认的模块周期 |
| [pkg/monitor](https://github.com/nezhahq/agent/tree/main/pkg/monitor) | 采集模块组织、整机及设备信息 | 各业务采集算法继续按本规范及各自开源参考实现 |
| [model/config.go](https://github.com/nezhahq/agent/blob/main/model/config.go) | 配置加载、校验及运行时配置管理 | 各模块周期独立配置，不引入未经批准的远程配置功能 |
| [model](https://github.com/nezhahq/agent/tree/main/model) | 数据模型组织 | 适配 ICPS 明细、统计及元数据字段 |
| [proto](https://github.com/nezhahq/agent/tree/main/proto) | 通信契约参考 | 后续已确认 gRPC + Protobuf，见第 15 节 |

工程组织、并发与生命周期、配置管理及上报调度参考哪吒；ICPS 特有的多周期采集、历史明细内存缓冲需要扩展，不宣称哪吒原有机制可直接满足。建议保留 `cmd/agent`、`model`、`pkg/monitor` 等组织方式，内部子目录按实现需要调整，不作为固定验收约束。

不引入远程终端、文件管理、远程命令执行、NAT 穿透等非监控功能。不要求直接 fork 哪吒；源码复用范围、依赖版本及许可在实现时核查。本次已核对官方开发文档及仓库结构，未进行代码集成或运行测试。

### 14.3 公共工程边界

不增加独立服务器硬件信息采集或公共进程采集模块；各模块自行采集所需指标，公共进程元数据缓存仅为可选代码优化。身份映射、时间规范及通信设计见第 15 节。

### 14.4 Agent 可选本地存储及配置文件

用户要求为测试阶段增加本地 SQLite 存档，防止因中心端未就绪或上报失败而丢失采集结果。该功能与正式上报独立，不改变中心 PostgreSQL 架构，不作为持久化发送队列。

| 项目 | 设计 |
|---|---|
| 配置文件 | `agent.yaml`，配置管理参考哪吒 Agent 的 [model/config.go](https://github.com/nezhahq/agent/blob/main/model/config.go) |
| 本地数据库 | SQLite，嵌入 Agent，无独立数据库服务 |
| 开关 | `local_storage.enabled`，测试阶段默认 true，可关闭 |
| 路径 | `local_storage.path`，默认 `./data/agent.db` |
| 数据范围 | 所有模块待上报明细及其必要元数据，字段与上报数据一致，不改变原采集和聚合口径 |
| 写入 | 默认随 60 秒批次追加，以批量事务写入，与远程上报独立 |
| 索引 | 不建立显式索引或额外索引约束；SQLite 内部 rowid 结构不属于业务索引 |
| 汇总 | 不建立汇总表，不进行本地汇总计算 |
| 查询 | 不提供本地查询服务 |
| 补传 | 不实现历史补传、重放队列或同步机制 |
| 清理 | 本地原始批次默认保留 90 天，每 24 小时清理；可配置 |
| 驱动 | 建议纯 Go `modernc.org/sqlite`，兼顾单二进制交付；实际集成待验证 |

```yaml
local_storage:
  enabled: true
  path: "./data/agent.db"
```

配置关闭后不初始化、不写入 SQLite，不删除已有数据库文件，不影响采集与远程上报。配置加载、校验及环境变量覆盖参考哪吒；其余配置字段后续统一设计。配置文件及数据库文件限制为 Agent 运行账户访问。

```mermaid
flowchart TD
    A[各采集模块] --> B[聚合与内存缓冲]
    B --> C[60 秒批次]
    C --> D[独立远程上报]
    C --> E{本地存储开启?}
    E -->|是| F[(SQLite 追加存档)]
    E -->|否| G[跳过]
    D --> H[(中心 PostgreSQL)]
```

本地存档不得依赖 Panel 在线或上报成功。仅保证已成功提交事务的数据得到留存，不承诺进程异常退出前尚在内存中的数据零丢失。SQLite 写入故障在实现阶段按简单日志处理；远程业务批次不重试（见第 15 节），不增加复杂防御机制。默认开启、路径、事务周期、默认保留期与驱动选型为设计基线；未经实际集成或性能测试。

最小验收：开启时能够在 Panel 不可用的情况下写入各模块明细；关闭后不初始化或写入数据库，远程采集上报不受影响；无显式业务索引及汇总表，采集字段与上报数据一致。

## 15. 公共工程设计（V1）

本章记录用户于 2026-12-02 对八项公共设计的整体确认，并汇总此前通信、Panel 技术选型及功能删减决定。开源项目作为实现参考，不要求直接 fork，不增加其非监控功能。未逐项审核的库选型和具体实现参数作为工程基线，在实现阶段核对源码、许可及实际测试后落实。

### 15.1 通信与功能边界

| 项目 | 方案 |
|---|---|
| 协议与序列化 | gRPC + Protobuf，参考 Nezha Agent/Panel |
| 压缩 | 建议 gRPC gzip，可配置 |
| Agent 身份与认证 | 持久 UUID + 全局共享 Client Secret；UUID 不是密钥 |
| 注册及在线状态 | Agent 主动连接，Panel 自动注册并根据通信状态判断在线 |
| TLS | 默认关闭，可配置开启 |
| 上报 | 默认每 60 秒批量发送待上报明细；数据契约在实现阶段按各业务模块字段定义 |
| 重连 | 参考哪吒自动重连；只恢复后续上报，不重放失败业务批次 |
| Panel WebUI / HTTP 查询 API | 直接访问，无访问密码、登录、账户管理及 RBAC |
| 部署边界 | 可信局域网，不直接暴露公网；不引入 WAF、OAuth 或双向 TLS |

不做 Agent 任务下发、自动更新、远程终端、命令执行、文件管理、DDNS、NAT 穿透、服务探测等功能。不额外采集服务器操作系统版本、主板型号、系统启动时间等通用主机信息。业务模块原本需要的 GPU、CPU、内存等信息保持不变。

### 15.2 Panel 后端技术栈及参考实现

| 内容 | 工程基线与开源参考 |
|---|---|
| 开发语言、目录 | Go，仓库根目录 `./panel` |
| HTTP 服务、Agent 管理、生命周期 | Gin；参考 [Nezha](https://github.com/nezhahq/nezha) |
| Agent 通信与配置 | [Nezha Agent](https://github.com/nezhahq/agent)，参考 model/config.go、cmd/agent、proto 及服务端 RPC 实现 |
| PostgreSQL 访问 | [pgx v5](https://github.com/jackc/pgx)，原生 SQL、pgxpool、CopyFrom、事务，不采用 ORM |
| 小时增量统计、SQL 迁移、Compose | [Sub2API](https://github.com/Wei-Shaw/sub2api)，参考用量统计、迁移执行器及部署，不照搬业务模型 |
| 自动分区及保留 | [pg_partman](https://github.com/pgpartman/pg_partman)，参考预创建和清理思路，不要求安装扩展 |
| 配置及日志 | 参考 Nezha，`agent.yaml` / `panel.yaml` |
| 进程元数据读取 | 各业务模块按原方案采集；Go 实现可参考 [prometheus/procfs](https://github.com/prometheus/procfs) |

中心 PostgreSQL 仍为唯一正式持久化引擎，不引入 Redis、Kafka 等中间件。已有业务分区、索引及保留策略不改变。源码入口、版本、许可、实际集成和性能在实现阶段核对；本次记录未重新联网验证或运行测试。

### 15.3 公共数据模型（整体确认项 1–3）

1. 服务器身份：Agent 首次启动生成 UUID 并持久化于配置，Panel 首次注册分配 BIGINT `server_id`，UUID 唯一映射到该 ID。重启后复用原 ID 和历史数据。显示名称在 `agent.yaml` 指定。仅维护 UUID、数字 ID、显示名称及在线状态所需信息，不增加独立服务器信息采集功能。
2. 用户身份：Agent 通过 NSS/getent 等获取服务器内 UID 与用户名映射，并定期随上报提供；家目录按磁盘模块需要获取。各模块明细及汇总按服务器和 UID 存储。GPU 用户查询始终按服务器和 UID 分开，其余支持跨服务器用户名统计的模块按相同用户名合并，不直接跨服务器合并 UID。保留历史用户名映射，解析失败显示 UID；未解析身份不跨服务器盲目合并。具体用户映射表字段、刷新周期及 UID 重用等边界在实现阶段细化，不建立 Panel 用户账户体系。
3. 公共程序表：原 `network_executables` 统一更名 `executables`，字段仍为 `id, name, exe, cmdline`；网络三级进程、GPU、CPU/内存共用程序 ID；逻辑去重键仍为名称、路径、完整命令行，不截断、不引入文件 SHA256。各模块独立采集自身进程信息；是否复用 `/proc` 读取工具或静态元数据缓存是代码级优化，不另立公共采集模块或强制规定缓存算法。

### 15.4 统一时间规范（整体确认项 4）

数据库使用 TIMESTAMPTZ，默认按 Asia/Shanghai 解释自然日及展示时间，查询采用左闭右开区间。网络、GPU、主机和用户统计按自然分钟聚合，进程 CPU 与内存明细按自然五分钟聚合，默认每 60 秒上报。窗口以起点归属，缺测时只使用实际观测时长。秒级原始 GPU 帧与进程单次 PSS 值只参与 Agent 计算。

### 15.5 批量写入及事务（整体确认项 5–6）

```mermaid
flowchart TD
    A[接收并认证 Agent 批次] --> B[开启 PostgreSQL 事务]
    B --> C[解析服务器与程序等元数据]
    C --> D[COPY 批量插入明细]
    D --> E[批内分组并 UPSERT 小时汇总]
    E --> F{全部成功?}
    F -->|是| G[提交并确认成功]
    F -->|否| H[回滚并返回失败]
```

- 一个 Agent 上报批次使用一个 PostgreSQL 事务，相关明细与小时汇总同步成功或失败；用 pgxpool 管理连接，COPY 批量插入明细，按各模块已定规则增量更新小时汇总。
- V1 业务批次失败记录日志并继续采集、发送下一批；不重试、不补传、不增加批次去重表、持久化消息队列或复杂幂等机制。通信重连不等于重试数据批次。若事务已提交但响应丢失，不重新发送该批次；允许中心端缺失数据，不承诺零丢失或 exactly-once。
- 本地 SQLite 测试存档仍独立运行，不作为补传源。实际连接池参数、并发与批次大小限制在实现阶段根据测试确定。
- 分区由 Panel 自动维护，参考 pg_partman 的创建及清理机制；高频明细仍按服务器/自然日分区，容量两表及小时汇总仅按服务器分区。日分区过期删除；无日分区的明细或有限保留汇总按时间清理。清理不删除仍被任何模块引用的程序信息。SQL 迁移参考 Sub2API；预创建范围、清理批量大小等属于实现细节，不新增业务索引。

### 15.6 查询 API 及开发分工（整体确认项 7）

| API | 业务范围 |
|---|---|
| 服务器 | 列表、显示名称、在线状态 |
| 用户 | 指定服务器用户列表、跨服务器用户名统计映射 |
| 网络 | 用户流量、IP 查询、进程溯源 |
| GPU | 用户各项当量卡时、整卡利用率、占用率、空闲率、进程明细 |
| CPU | 用户核时、整机利用率、进程明细 |
| 内存 | 用户 PSS、GiB·h、历史占用 |
| 家目录容量 | 当前容量及历史容量 |

完整小时使用相应小时汇总，非整小时边界在明细覆盖范围内读取明细；具体 IP 和进程溯源等不具备对应汇总维度的查询必须使用明细。不得将已清理或未采集数据当作零；各模块既定统计口径及用户展示筛选规则不变。URL、JSON 字段命名、分页和 OpenAPI 契约在实现阶段设计并文档化。

Agent 和 Panel 提供采集、数据库与查询。WebUI 基于公开的 OpenAPI 契约显示资源信息。

### 15.7 配置、部署和验收（整体确认项 8）

Agent 配置 `agent.yaml` 至少覆盖 Panel 地址、UUID、显示名称、共享密钥、TLS、采样/聚合/上报周期、家目录扫描参数及本地 SQLite 开关和路径。Panel 配置 `panel.yaml` 至少覆盖监听地址及端口、Agent 共享密钥、TLS、PostgreSQL 连接及连接池、各模块保留周期、清理周期、默认 GPU 权重及时间规范。没有 Panel 登录密码配置。完整配置键、默认配置文件、字段说明和校验在实现阶段整理，不改变此前确认的业务默认值。

Agent 单二进制 + systemd；Panel 与 PostgreSQL Docker Compose。日志、版本管理、构建、SQL 迁移和运维参考前述开源项目。验收至少包含 UUID 重启稳定、错误密钥拒绝、无密码查询、各模块按原口径采集、批次事务回滚一致性、失败后继续后续上报、SQLite 开关、自动分区及清理、OpenAPI 与真实 API 一致。性能目标及实际测试结果待开发验证。

## 16. 开发准备状态

V1 的工程交付包括 Agent、Panel、WebUI、Protobuf、OpenAPI、SQL 迁移与配置示例。验证入口见 [后端开发](development.md)。

## 17. 总览实时资源快照

总览使用 Agent 采样、PostgreSQL 最新快照和 Panel API 展示整机资源。现有时段统计和历史查询使用各自的接口。

### 17.1 页面展示

- 保留总览页顶部现有服务器及 GPU 汇总卡片。
- 下方按服务器分别展示 CPU 利用率、内存使用量及百分比、整机综合磁盘占用率。「磁盘」页展示按服务器分组的逐挂载点明细，保留当前家目录容量及历史查询。
- 每张 GPU 独立显示显存已用与总量、核心利用率和带宽利用率。卡片按可用页面宽度每行展示一张或两张。
- 每张 GPU 显示占用用户名及该用户在卡上的显存用量，用户名缺失时显示 UID。离线、占用数据未采集和采样确认无占用进程各有对应提示。
- 页面每 60 秒刷新一次总览资源快照。顶部的今天、近 7 天、近 30 天、近 90 天、全部只控制 GPU 时段汇总。资源快照固定展示最近完成的一分钟及最新点采样。
- 离线服务器和缺少采样的指标显示状态与采样时间。缺失数据不得当作零值。离线时可以保留最后一份采样并标明时间。

### 17.2 数据采集与统计

- CPU 使用 Agent 既有的 CPU 计数器采样，按最新完成的一分钟窗口计算整机利用率。公式沿用 CPU 主机汇总口径，即总计数扣除 idle 与 iowait 后除以总计数。默认一分钟聚合可直接使用。完全落在同一分钟内的较短窗口可以合计。更长或跨分钟的自定义窗口无法精确拆分，跳过这些样本并保留实际可用窗口。兼容旧 Agent 在整分钟开始的默认窗口，允许末次读取至多一秒的调度误差。
- 内存沿用 Agent 的 `/proc/meminfo` 采样。已用量为 `MemTotal - MemAvailable`，使用率为已用量除以总量。总览显示最近一次成功采样值。
- GPU 卡片的显存已用量显示最近完成的一分钟内最新有效采样，显存总量使用 Panel 已保存的设备元数据。核心利用率与带宽利用率按该分钟内的有效采样时长加权平均。
- GPU 占用用户使用上一个完整分钟内每张卡的最后一帧进程，按该服务器的 UID 汇总。同一用户的任一进程缺显存读数时，该用户的显存总量显示为未知。离线或上一个完整分钟没有有效进程采样时，占用状态为未知。
- 带宽利用率沿用 NVML `memory_utilization`，表示显存访问活动百分比。它是带宽活动的代理读数。核心利用率沿用 NVML `gpu_utilization`。
- Agent 每 60 秒读取 Linux 挂载信息，并对纳入范围的挂载点调用文件系统容量接口，记录设备来源、挂载点、文件系统类型、总量、已用量、可用量和采样时间。该采集不遍历文件树，也不统计磁盘读写吞吐量。
- Agent 排除 `proc`、`sysfs`、`cgroup`、`devtmpfs`、`tmpfs` 和容器 `overlay` 等系统、临时挂载，也按路径排除 `/run`、`/snap` 及其子目录中的挂载点。其余持久本地或网络文件系统按挂载点记录。单次容量采集最多等待五秒。容量读取失败或超时的挂载仍随快照上报，容量为缺失值。尚未返回的系统调用在该挂载点只保留一份。挂载点卸载后从下一份完整快照中移除。
- 磁盘已用量按文件系统总块数减空闲块数计算，占用率为已用量除以总容量。该展示口径参考哪吒提供的磁盘使用率及已用/总量指标。[哪吒通知变量文档](https://nezha.wiki/en_US/guide/notifications)
- 总览对每台服务器的有效文件系统容量求和，按 `Σ 已用字节 ÷ Σ 总字节` 计算综合占用率。来源明确且文件系统类型、来源、总字节和已用字节一致的挂载在综合值中计一次。「磁盘」页逐挂载点显示快照，包括容量缺失的挂载。总览和磁盘页使用同一份接口数据。
- Panel 的文件系统容量表只存储当前快照。Agent 已开启的本地原始批次归档也包含这项采样。家目录容量和按用户容量历史在「磁盘」页提供独立标签。

### 17.3 Panel API 契约

新增只读 `GET /api/v1/overview`，一次返回所有已注册服务器的在线状态和资源快照。接口无筛选参数，不要求前端逐服务器发起请求。响应使用 `rows` 数组，每项包括服务器身份、在线状态、最近心跳、CPU、内存、`filesystems` 和 `gpus`。CPU 与 GPU 字段包括统计窗口起止时间，内存与文件系统包括点采样时间。

HTTP 路由和响应类型以仓库的 [OpenAPI](../panel/openapi.yaml) 为准。

| 对象 | 字段 | 含义 |
|---|---|---|
| 服务器 | `server_id`, `display_name`, `online`, `last_seen`, `filesystems_sampled_at` | 服务器身份、显示名、在线状态、最近心跳及最近一份完整挂载快照时间 |
| CPU | `window_start`, `window_end`, `observed_seconds`, `utilization_percent` | 最近完成的一分钟 CPU 利用率及有效观测时长 |
| 内存 | `sampled_at`, `used_bytes`, `total_bytes`, `used_percent` | 最近一次主机内存样本 |
| 文件系统 | `mountpoint`, `source`, `filesystem_type`, `sampled_at`, `used_bytes`, `total_bytes`, `available_bytes`, `used_percent` | 单个挂载点的容量快照 |
| GPU | `gpu_id`, `uuid`, `index`, `name`, `window_start`, `window_end`, `sampled_at`, `memory_sampled_at`, `observed_seconds`, `memory_used_bytes`, `memory_total_bytes`, `memory_used_percent`, `gpu_core_utilization_percent`, `gpu_bandwidth_utilization_percent` | 单卡最近一分钟资源状态 |
| GPU 占用 | `occupants` | 占用未知时为 `null`，其余情况返回完整性标记 `complete` 和 `users` 列表。确认无占用进程时列表为空 |

服务器 ID、GPU ID 和字节计数在 JSON 中使用十进制字符串。百分比使用数字，未观测值为 `null`。接口必须保留每项数据的实际采样时间，不用服务器心跳时间代替资源采样时间。GPU 设备总显存已经存储在 `gpu_devices.memory_total`，实现时复用该值。

### 17.4 存储与刷新

Agent 通过现有 Protobuf 批次上报完整的文件系统容量快照。Panel 在同一批次事务内更新每台服务器的当前挂载快照，并移除本次快照中已不存在的挂载点。PostgreSQL 以服务器为单位保留最新一份完整快照。快照缺席时沿用现有容量，带时间的空快照清除所有挂载。同一时间或更早的快照不会覆盖较新记录。

Panel 用一次 SQL 查询组合主机、设备、样本和当前挂载。CPU 与每张 GPU 分别选择有数据的最近完成分钟，使用各自的真实窗口时间。内存和文件系统各自返回最近点采样时间。前端每 60 秒调用一次。服务器离线时显示离线状态，仍在保留期内的采样继续显示原值和时间。模块级数据缺失时仅对应资源字段为空，不影响同一服务器的其他资源。

### 17.5 验收基线

- 至少两台服务器的状态和资源数据按服务器分别显示。
- 同一服务器的每张 GPU 单独显示，显存容量、核心和带宽活动读数可区分，窄屏下卡片按宽度换行。
- 总览每台服务器显示一个容量加权占用率，可进入「磁盘」页分别查看根文件系统与各数据挂载点的容量和占用率。
- 采样时间和一分钟统计窗口可见，缺失、离线或读取失败的值不会显示成零。
- 页面刷新使用一次总览请求，不产生按服务器数量扩展的并发请求。
- 文件系统容量采集不运行目录递归扫描，不改变家目录扫描周期和结果。
