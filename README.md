# ICPS 信息中心 · ICPS LabHub

ICPS LabHub 是 ICPS 课题组的信息中心。当前版本包含从 ICPS 服务器监控面板独立复制的监控模块，集中展示 Linux 服务器用户的网络流量、GPU、CPU、内存和磁盘使用情况。Agent 负责数据采集，Panel 将采集结果写入 PostgreSQL 并提供查询接口。

从 v0.2.0 起，原服务器监控面板在同一仓库中以 ICPS LabHub 名称继续发布，提供服务器监控和 VitePress 知识库。项目架构见 [项目需求与架构](docs/labhub.md)，文档维护约定见 [Wiki](wiki/README.md)。

## 课题组名称

WebUI 从 [web/public/labhub-config.json](web/public/labhub-config.json) 读取可编辑的组名。默认组名为 `ICPS`，中文界面显示为“ICPS 信息中心”，英文界面显示为“ICPS LabHub”。部署后可直接编辑构建产物中的 `web/dist/labhub-config.json`，无需重新编译，页面每次加载都会读取最新设置。

## 构建与运行

| 入口 | 内容 |
| --- | --- |
| [LabHub 需求与架构](docs/labhub.md) | 信息中心定位、现有监控模块与 VitePress 知识库计划。 |
| [系统设计](docs/design.md) | 从原监控面板继承的资源采集与统计设计。 |
| [开发](docs/development.md) | 目录、配置、数据管道和测试入口。 |
| [部署](docs/deployment.md) | Panel Compose 与 Linux Agent systemd。 |
| [WebUI 设计](docs/webui.md) | 监控模块页面、统计口径和接口。 |
| [Wiki 部署](docs/wiki-deployment.md) | 同站部署与宿主机 Wiki 目录独立更新。 |
| [WebUI 开发](web/README.md) | 前端品牌配置、开发、测试和构建。 |

使用 Go 1.26 或更新版本。

```sh
make test
make release
npm --prefix web ci --ignore-scripts --no-audit --no-fund
npm --prefix wiki ci --ignore-scripts --no-audit --no-fund
node scripts/build-site.mjs
```

Go 构建产物位于自动生成的 `dist/`。Agent 为 Linux x86-64 单二进制，GPU 支持依赖宿主机 glibc 和 NVIDIA 驱动。Panel 与 PostgreSQL 通过 [Compose](panel/compose.yaml) 部署。V1 默认留存原始明细 90 天，小时汇总永久保留。
