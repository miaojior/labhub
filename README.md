# LabHub

LabHub 是一个面向实验室和小型计算集群的服务器监控站点。可以从一页查看多台 Linux 主机，按用户和时段统计网络流量、GPU、CPU、内存及磁盘使用量，并在同一站点维护中英文知识库。

**[部署指南](docs/deployment.md)** · [AI 操作入口](AGENTS.md) · [HTTP API](panel/openapi.yaml)

## 先跑通一台机器

准备一台使用 systemd 的 Linux x86-64 主机。按部署指南构建站点、启动中心服务，再在同机安装一个 Agent。首次验证可以只启用 CPU、内存和挂载容量采集。

| 位置 | 运行内容 | 验收 |
| --- | --- | --- |
| 中心主机 | Docker Compose 运行 Nginx、Panel 和 PostgreSQL | 打开 `http://127.0.0.1:8080/overview` |
| 每台被监控主机 | systemd 运行 `icps-agent`，通过 gRPC 上报 | 在总览中看到主机在线，心跳持续更新 |
| 同站 Wiki | VitePress 生成静态页面 | 打开 `/wiki/`，切换中英文 |

监控查询免登录，能查看用户名、进程命令行等信息。部署示例默认只绑定本机回环地址。多人访问时，请在受信网络或带认证的反向代理后提供服务。

## 定制与开发

- 在 [运行时配置](web/public/labhub-config.json) 设置 `groupName`。默认名称为 `Example`。
- Wiki 首次构建生成中英文空首页。可在本地编辑 `wiki/index.md` 和 `wiki/en/index.md`，文章默认由 Git 忽略。
- 后端使用 Go，前端使用 React、TypeScript 和 Vite。运行 `make test` 测试后端。前端依赖和验证命令见[部署指南](docs/deployment.md)。
- 服务名、环境变量及协议沿用 `icps` 前缀。部署时按模板中的名称配置。

## 许可

项目使用 [MIT](LICENSE)。[eBPF 探针](agent/network/bpf/)及其编译对象使用 [GPL-2.0-only](agent/network/bpf/COPYING)。
