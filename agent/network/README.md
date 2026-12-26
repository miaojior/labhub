# Linux 网络采集

Agent 安装前需确认宿主机支持内核 BTF、BPF tracing 和 fexit。建议在目标 Linux 5.15 或更新的 amd64、arm64 系统验证。内核配置、发行版补丁、模块化网络协议以及进程权限都会影响探针的可用性。运行时一般使用宿主机 root 权限，PID 和用户命名空间应与宿主机一致。IPv4 探针缺失时网络采集启动失败，IPv6 探针缺失时记录警告。旧内核可能需要较高的服务进程 memlock 限额。

## 统计口径

- 主路径在 IPv4 和 IPv6 Socket 族的 sendmsg、recvmsg 回调退出时读取正返回值，累计其字节数和成功操作次数。这个口径与 Picosnitch v2.2.1 一致。它包含每次返回的字节数，包括应用主动重复读取的情况，与网卡链路字节数和数据包数有区别。
- TCP、UDP 和同样调用这些回调的 IPv4、IPv6 协议由主探针覆盖。通用接收回调补充部分原始 Socket 等协议。内核提供对应符号时，探针还覆盖旧内核的 TCP sendpage 和 TCP/MPTCP splice 读取。绕开这些回调的内核路径和新式零拷贝接收路径可能产生统计缺口。
- IPv6 双栈 Socket 会保留地址族 10。IPv6 UDP 的 IPv4 映射路径调用下层 IPv4 UDP 实现，探针只挂在 Socket 族的分发回调，因此下层调用不会重复计数。未连接的 Socket 尽可能从消息地址读出对端，应用未提供接收地址缓冲时可能无法获知远端。绑定通配地址时本地地址可为 `0.0.0.0` 或 `::`。
- 在 `network.exclude_local_addresses` 和 `network.exclude_remote_addresses` 中分别配置本地与远端 IP 或 CIDR 排除列表。默认两份列表为空。Agent 在补充进程信息和用户态聚合之前丢弃任一端命中对应列表的记录。单个 IP 精确匹配，CIDR 匹配指定网段。IPv4 映射 IPv6 按 IPv4 匹配。地址未知时由另一端判定，两端均未知时保留记录。
- 按宿主机 UID 和 TGID 归属。内核记录当前进程及父、祖父进程的 PID、名称及进程启动时间。Agent 通过 `/proc` 补充路径和命令行，使用启动时间校验 PID 复用。短命进程退出后可能只剩内核快照，进程在读取前重新 exec 时元数据也可能发生变化。命令行来自 `/proc`，进程可以自行改写其内容。
- `domain` 按远端地址关联，详细规则见下文。采集不读取 DNS 数据包或应用载荷。
- 内核按单调时钟分片并保留墙上时间窗口起点。默认每秒轮询，延后一个内核分片读取已结束的计数，再按自然分钟和完整属性汇总。Agent 加载旧配置时将小于一分钟的正数窗口提升至一分钟。更长的窗口从当地午夜起算，跨午夜时截在午夜。墙上时钟跳变期间可能出现窗口偏移。固定容量 Map 写入失败会记录丢失操作数，分片等待能减少读删竞争，无法保证无损。

Linux 回调与双栈路径可参阅 [IPv4 Socket 族实现](https://github.com/torvalds/linux/blob/v6.8/net/ipv4/af_inet.c)、[IPv6 Socket 族实现](https://github.com/torvalds/linux/blob/v6.8/net/ipv6/af_inet6.c)、[IPv6 UDP 实现](https://github.com/torvalds/linux/blob/v6.8/net/ipv6/udp.c)。采集口径参考 [Picosnitch v2.2.1](https://github.com/elesiuta/picosnitch/tree/v2.2.1)，此处 eBPF 程序独立实现。

## 域名关联

Picosnitch v2.2.1 通过 libc `getaddrinfo` 的入口及返回探针关联应用查询的原始域名与 IPv4/IPv6 解析结果。入口按线程 ID 保存域名和输出指针，返回探针读取结果链表并生成域名及 IP 事件。用户态维护以 IP 为键的容量受限 LRU，在合并连接前按远端地址查找。缓存未命中时，另有带 LRU 的反向解析，失败时保留 IP。

ICPS 在 Linux amd64 和 arm64 上查找宿主机常见路径中的 glibc `libc.so.6`，为 `getaddrinfo` 挂载入口和返回探针。每次成功调用最多遍历 8 个地址节点，与原版一致。Agent 按远端 IP 保存最近观察到的查询名，IPv4 映射 IPv6 共用同一键。各进程和网络命名空间共享这份全局缓存。共享 IP 的最近一次解析可能来自另一个应用。静态链接、自带解析器或使用另一份 libc 的程序仍可通过反查获得名称。

通过地址过滤的记录优先采用上述缓存。未命中时，Agent 使用宿主机解析配置通过 Go `LookupAddr` 反查，包括按解析顺序匹配的 `/etc/hosts`。正向与反向各有一份 131,072 项 LRU。反查每次最多 2 秒、并发 8 个、最多排队 512 个地址，同时出现的同一地址只排队一次。无 PTR 的结果可留在缓存中，超时等异常缓存 1 分钟。探针未挂载时记录警告并继续反查。

正常采集结束一个聚合窗口后额外给反查 2 秒，在上报前填入已取得的名称。排队过久、无法解析或退出时也照常发送已计算的字节数和操作数，域名可留空。名称按正常顺序存入现有 `domain` 字段，IP 保留在 `raddr` 字段。该字段是地址提示，计费仍基于 IP 范围与流量计数。

参见 [Picosnitch 探针](https://github.com/elesiuta/picosnitch/blob/v2.2.1/src/picosnitch/bpf/picosnitch.bpf.c#L185)、[域名缓存](https://github.com/elesiuta/picosnitch/blob/v2.2.1/src/picosnitch/subprocesses/monitor.py#L284)和[反向解析](https://github.com/elesiuta/picosnitch/blob/v2.2.1/src/picosnitch/utils.py#L346)。

### 域名覆盖率验证

比较实现时，使用同一个采集时段和相同的地址过滤条件。按连接记录计算填有有效域名的比例，排除空值、IP 字面量和反序存储的 IP。公网可按 `icps_ip_scope` 筛选。

覆盖率衡量域名字段的填充情况。验证域名归属准确率还需要与应用实际访问的目标对照。对照采集时使用相同机器及时段。

## 构建与验证

Go 构建嵌入 `sockets_bpfel.o` 和 `domains_bpfel.o`。修改 `bpf/` 下的探针后，在具有 BPF 后端的 LLVM Clang 环境重新生成对象。

```sh
CLANG=/path/to/clang sh agent/network/build-bpf.sh
go test ./agent/network
```

在具备上述权限的 Linux 测试机上，以下命令测试实际探针和 IPv4、IPv6 双栈回环收发。域名探针用例需要 glibc 的 `getent`，通过本机 `localhost` 触发解析。

```sh
ICPS_TEST_EBPF=1 go test ./agent/network -run 'TestLinux(Socket|Domain)Probes' -count=1
```
