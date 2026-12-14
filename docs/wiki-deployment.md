# LabHub 同站部署与 Wiki 更新

WebUI 和 Wiki 共用现有 Nginx、域名与端口。`/wiki/` 加载带顶栏的 React 页面，`/wiki/docs/` 加载 VitePress，`/api/` 代理到 Panel。Markdown 源文件保存在开发机 `wiki/`，服务器只读挂载生成的静态文件。更新文章只需构建 Wiki 并切换版本目录，Panel 和 Web 容器均可持续运行。

## 首次部署

使用 Release 发布时，校验 `SHA256SUMS` 后将 `icps-labhub-site.tar.gz` 解压到空目录。该目录对应下文的 `web/dist/`，其中的 `wiki/docs/` 对应 `wiki/.vitepress/dist/`。使用源码部署时，先按 [项目说明](../README.md#构建与运行) 构建。

在已有 `panel` 服务的 Compose 中配置 `web`。以下路径相对于 Compose 文件。把 [nginx.conf](../deploy/nginx.conf) 复制到 `labhub/nginx.conf`。该配置支持文档短链接，缺少的文档返回 404。

```yaml
services:
  web:
    image: nginx:alpine
    depends_on: [panel]
    ports: ["${WEB_BIND:-127.0.0.1}:8080:80"]
    volumes:
      - ./labhub/nginx.conf:/etc/nginx/conf.d/default.conf:ro
      - ./labhub/web:/usr/share/nginx/html:ro
      - ./labhub/wiki:/srv/wiki:ro
    restart: unless-stopped
```

在开发机根目录运行 `node scripts/build-site.mjs`。将 `web/dist/` 下除 `wiki/` 外的内容复制到服务器 `labhub/web/`。按下节发布首份 Wiki 后，在服务器 Compose 目录运行 `docker compose up -d --no-deps web`。确认 `/overview`、`/wiki/`、`/wiki/docs/`、`/wiki/docs/en/` 和 `/api/v1/overview` 均可访问。

## 单独更新 Wiki

在开发机项目根目录执行，替换主机和路径。首次使用需按 [Wiki 说明](../wiki/README.md) 准备依赖。每次使用新目录，上传成功后在 Linux 宿主机原子替换 `docs` 相对软链接。挂载父目录可让 Nginx 立即看到新链接。

```sh
set -e
host=example-host
wiki_root=/opt/example/labhub/wiki
version=$(date +%Y%m%d-%H%M%S)
npm --prefix wiki run build
ssh "$host" "mkdir -p '$wiki_root/releases' && mkdir '$wiki_root/releases/$version'"
rsync -rt wiki/.vitepress/dist/ "$host:$wiki_root/releases/$version/"
ssh "$host" "cd '$wiki_root' && test -s releases/$version/index.html && test -s releases/$version/en/index.html && ln -s releases/$version next-$version && mv -Tf next-$version docs"
```

刷新中英文页面检查内容。回滚时在宿主机 `labhub/wiki/` 下运行 `ln -s releases/<旧版本> rollback && mv -Tf rollback docs`，将占位符替换为实际目录名。Wiki 更新独立于 Gitea 版本标签。
