# ICPS LabHub WebUI (`web/`)

基于 React 18、TypeScript、Vite 6、Ant Design 5 和 Apache ECharts 5 实现服务器状态功能，并统一进入 VitePress 知识库。监控业务口径遵循 [WebUI 设计](../docs/webui.md) 与 [panel/openapi.yaml](../panel/openapi.yaml)。

## 品牌配置

课题组名称位于 `web/public/labhub-config.json` 的 `groupName` 字段。默认组名 `ICPS` 会显示为中文“ICPS 信息中心”和英文“ICPS LabHub”。修改已构建站点的 `web/dist/labhub-config.json` 即可更新名称，无需重新构建。WebUI 使用 `cache: no-store` 请求该配置。

## 页面与导航

- 顶栏在“服务器状态”与“知识库”之间切换，当前产品名与语言选择在顶栏显示。知识库页面在 LabHub 框架内嵌入 VitePress。
- VitePress 单独运行于本地 5174 端口，主 WebUI Dev Server 将 `/wiki/docs/` 代理至 Wiki。请分别在两个终端运行 `npm run dev --prefix wiki` 和 `npm run dev --prefix web`。
- 整站构建运行 `node scripts/build-site.mjs`，依次构建 VitePress、暂存其静态文件，然后构建 WebUI，最终产物在 `web/dist/`。
- 访问根路径 `/` 时跳转到总览 `/overview`。侧栏提供资源页面及通知中心。
  1. **网络（`/network`）**提供用户流量汇总、IPv4 公网下行高亮、分时段趋势和排名。
  2. **GPU（`/gpu`）**提供按服务器查看的整卡历史、用户三维及综合当量统计。
  3. **CPU 与内存（`/cpu`）**共享筛选与刷新，展示整机 CPU 利用率及核时、整机内存、用户 PSS 容量时和 SwapPss。旧 `/memory` 路由保留筛选条件后跳转。
  4. **磁盘（`/disk`）**默认展示「文件系统」。复用 `GET /api/v1/overview`，支持按服务器筛选与分组，逐挂载点列出路径、来源、类型、已用量、总量、可用量、占用率及实际采样时间，保留重复来源与容量不可用挂载，支持 60 秒无重叠自动刷新与窄屏卡片布局。「用户使用」（`tab=current`）展示用户最新的家目录快照。仅加载当前标签需要的数据。
  5. **总览（`/overview`）**顶部保留服务器与 GPU 时段汇总（今天、近 7 天、近 30 天、近 90 天、全部），下方通过单次 `GET /api/v1/overview` 按服务器分组展示最近 1 分钟 CPU 利用率、最新整机内存点采样、基于 BigInt 容量加权去重计算的综合磁盘占用率（含实际快照时间、部分缺失提醒与 `/disk?server=<id>` 链接）及逐卡 GPU 显存、核心、带宽（NVML `memory_utilization` 显存访问活动）状态。支持 60 秒无重叠自动刷新、刷新失败保留旧快照、离线保留采样时间标注、宽窄屏 GPU 卡片 2 列和 1 列自适应及钻取至单服、单卡详情页。

各资源历史趋势按查询跨度动态调整粒度。接口及统计口径见 [历史趋势](../docs/webui.md#历史趋势)。

## 本地开发、测试与构建

所有命令可在仓库根目录通过 `npm --prefix web ...` 或进入 `web/` 目录执行。

### 1. 安装依赖

```bash
npm --prefix web ci --ignore-scripts --no-audit --no-fund
# 或首次生成锁文件时：
npm --prefix web install --ignore-scripts --no-audit --no-fund
```

### 2. 本地开发（配置 Vite 同源代理）

生产环境与开发环境均只请求同源相对路径（`/api/...`、`/healthz`、`/openapi.yaml`），不内置生产 Mock。本地开发通过 Vite 代理转发至运行中的 Panel 服务：

```bash
# 复制示例环境变量（可选，默认代理到 http://127.0.0.1:8080）
cp web/.env.example web/.env.local
# 修改 VITE_API_PROXY_TARGET=http://<panel-host>:<port>

npm --prefix web run dev
```

### 3. 类型检查、代码检查、自动化测试与生产构建

```bash
npm --prefix web run typecheck
npm --prefix web run lint
npm --prefix web run test
npm --prefix web run build
```

构建后运行 `npm --prefix web run preview`，再访问 `http://127.0.0.1:4173/`。可给命令设置 `VITE_API_PROXY_TARGET` 指向已有 Panel。Wiki 文档只依赖静态文件，监控页的数据来自配置的 Panel。

整站生产构建产物输出至 `web/dist/`。`/wiki/` 由 LabHub SPA 路由处理，`/wiki/docs/` 直接提供 VitePress 文件，文档短链接解析至对应的 `.html` 文件。

## 接口对接说明与 OpenAPI 缺口记录

当前实现以 [panel/openapi.yaml](../panel/openapi.yaml)（`1.0.0`）为唯一契约依据，未虚构任何接口、字段或数据覆盖。前端已在界面明确提示以下契约缺口并交由后端维护者按需补齐：

| 序号 | 涉及模块 / 接口 | 当前 OpenAPI 现状与缺口 | 前端当前处理方式 |
| --- | --- | --- | --- |
| 1 | **全量分页总数与汇总**（所有 `/api/v1/*` 列表接口） | 仅返回 `rows`、`coverage` 与 `next_offset`，无 `total` 总条数及跨页全量 `summary` 字段。 | 使用诚实的 `上一页 / 下一页` 游标分页，明确提示“接口未返回总条数”；当存在 `next_offset` 时，明确标注 BigInt 合计仅代表当前已加载页，不冒充全量总计。 |
| 2 | **服务端排序与搜索**（所有汇总表接口） | 查询参数不含 `sort_by`、`sort_order`、`search`。 | 表格排序与过滤仅作用于当前已加载页，并在表头副标题如实说明。 |
| 3 | **各详情页实时快照与部分设备元数据**（GPU、CPU、内存详情页） | 总览页与磁盘页「文件系统」标签已接入单次 `GET /api/v1/overview`（提供每分钟 CPU、最新内存、文件系统容量快照与逐卡 GPU 快照）；但详情页接口 `/api/v1/gpu/devices`、`/api/v1/cpu/hosts`、`/api/v1/memory/hosts` 仍为所选时段聚合，且 `GPUDevices` 不含 `gpu_index` 与 `process_count`，`CPUHosts` 不含逻辑核心数 `cpu_count`。 | 总览页按服务器展示每分钟资源与综合磁盘占用率，逐挂载点明细统一在 `/disk`「文件系统」标签按服务器分组查看；顶部快捷时间仅控制 GPU 时段汇总，不触发总览快照重拉；GPU/CPU/内存详情页继续明确标注时段聚合口径与“API 未提供”字段。 |
| 4 | **用户候选范围**（`/api/v1/users`） | OpenAPI 注明仅返回时段内有**网络活动**的 UID 候选，可能遗漏仅有 GPU/CPU/内存/家目录活动的用户。 | 严格按 `server_id` + 时间范围请求 `/api/v1/users`（独立于 `scope`），并在非网络页下拉面板提供手动添加 `UID` 与精确 `username` 输入入口。 |
| 5 | **跨服务器精确用户多选**（`uid` / `username` 参数） | 支持重复 `uid` 参数或单个精确 `username` 字符串（与 `user_mode`/`uid` 独立），暂不支持 `username[]` 数组或 `(server_id, uid)` 二元组。 | 支持多选有明确 UID 的候选或单选跨服归并用户名；当用户尝试同时选择多个跨服归并用户名或混选时，弹出非阻塞说明提示并保持合法请求。 |
| 6 | **GPU 综合当量生效权重**（`/api/v1/gpu/users`） | 响应未返回后端当前生效权重（如默认 5:3:2）。 | 只读展示后端返回的 `combined_card_hours`，界面注明“设计默认 5:3:2，当前 API 未返回实际生效权重配置”。 |
| 7 | **跨服用户统计**（`/api/v1/network` 等） | 跨多服按用户名归并时响应为 `server_id: null`。 | 表格显示“跨服归并”。筛选单台服务器可看该服务器的用户统计。 |
