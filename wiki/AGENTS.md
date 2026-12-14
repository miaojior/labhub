# VitePress 知识库协作约定

本目录只维护 ICPS LabHub 的 Wiki Markdown、导航和 VitePress 配置。Wiki 由父目录 LabHub WebUI 统一提供顶层模块导航，因此不要在 VitePress 主题中另加一套 Server Status 与 Wiki 导航。

## 开发与验证

- 更新文档后检查 Markdown 链接与侧栏路径。
- 运行 `npm run build` 验证 VitePress 静态构建。
- VitePress 使用 `/wiki/docs/` 基路径。LabHub 的 `/wiki/` 留给外层应用路由以保持统一导航。
- 主项目统一构建入口为 `node scripts/build-site.mjs`，集成后的 WebUI 输出在 `web/dist/`。
- 服务器主机名、地址、凭据和部署实测记录不放入 Wiki。

文档项目索引见 [README](README.md)。整体模块设计见 [LabHub 需求与架构](../docs/labhub.md)。
