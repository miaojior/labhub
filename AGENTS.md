# ICPS LabHub 协作约定

## 文档索引

| 文档 | 内容 |
| --- | --- |
| [README](README.md) | 信息中心定位、课题组名称编辑方法与开发入口。 |
| [LabHub 需求与架构](docs/labhub.md) | 产品边界、监控模块、知识库计划与验收范围。 |
| [监控需求和系统设计](docs/requirements.md) | 监控模块统计口径和设计约定。 |
| [后端开发](docs/development.md) | 数据管道、代码入口与验证命令。 |
| [部署](docs/deployment.md) | 通用 Agent、Panel 和 WebUI 部署方式。 |
| [WebUI 设计](docs/webui.md) | 监控模块页面、交互、口径和验证。 |
| [OpenAPI](panel/openapi.yaml) | Panel HTTP API 契约。 |

## 开发与验证

- Agent 和 Panel 分别维护采集、上报和查询。WebUI 通过 HTTP 契约访问 Panel。接口变更同步更新 OpenAPI 和相关文档。
- 修改 Go 代码后运行 `make test`。修改 WebUI 后按 [前端开发文档](web/README.md) 运行类型检查、Lint、测试和构建。
- 发布前按 [开发文档](docs/development.md) 核对测试、构建和发布附件，检查文档链接及配置示例。
- 公开仓库中的文档、演示和测试数据使用虚构服务器、地址和账户。生产配置、真实监控样本、密钥和部署验收记录保存在仓库外的运维目录。
- 全站显示名称使用运行时配置 `web/public/labhub-config.json` 的 `groupName`。修改后同步检查中文名称、英文名称和浏览器标题。
- 编辑 VitePress 知识库时检查 `wiki/AGENTS.md`。保留监控页 URL 和查询接口，整站 WebUI 使用 `node scripts/build-site.mjs` 构建。
