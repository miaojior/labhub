# LabHub 操作入口

部署前先读[部署指南](docs/deployment.md)，确认目标是首次安装、接入新主机、更新 Wiki 还是升级现有服务。命令从仓库根目录执行。

- 中心站点按顺序加载 [基础配置](panel/compose.yaml) 和 [站点配置](panel/compose.web.yaml)。沿用现有 Compose 项目名、数据卷、密钥及每台 Agent 的 UUID。
- 配置字段见 [Panel 模板](panel/panel.example.yaml) 和 [Agent 模板](agent/agent.example.yaml)。真实配置、凭据、Wiki 正文和运维记录保存在公开仓库之外。检查 Compose 时用 `config --quiet` 避免输出密钥。
- 部署验收分别检查页面、API 和连续两次心跳。记录所用版本、成功项、失败项和未验证项。仅修改文档时在本地核对链接、命令与模板。
- 修改端口、卷、服务名、配置默认值或构建入口时同步更新部署指南。HTTP 接口变化同步更新 [OpenAPI](panel/openapi.yaml)。
