# ICPS LabHub Wiki

独立构建的 VitePress 知识库，由 LabHub 主 WebUI 挂载在 `/wiki/docs/`。文章以 Markdown 保存于本目录，导航见 `.vitepress/config.mts`。

## 开发

```sh
npm ci --ignore-scripts --no-audit --no-fund
npm run dev
```

单独访问 `http://127.0.0.1:5174/wiki/docs/`，或与 LabHub WebUI 同时启动后从顶部知识库入口进入。

线上挂载及单独更新见 [Wiki 部署](../docs/wiki-deployment.md)。

## 构建

```sh
npm run build
```

构建输出在 `.vitepress/dist/`。LabHub 整站构建先把这份产物暂存于 `web/public/wiki/docs/`，然后由 WebUI 构建复制到 `web/dist/wiki/docs/`。
