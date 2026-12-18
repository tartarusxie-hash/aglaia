# Aglaia · 阿格莱亚

**aglaia.design** —— 拆解好网站，做出好产品。

阿格莱亚是双入口产品：

1. **免费官方 MCP**（`https://aglaia.design/mcp`）：给 AI agent 的整站设计配方。三个只读工具 `list_facets` → `search_recipes` → `mix_recipes`，返回原创生成提示词、配色、冲突规则、验收标准与 `do_not_copy` 边界。公开免 token，永久免费。公开目录为编辑策展摘要（`editorial_summary`），不冒充整站深挖。
2. **在线工作台**（`/pick/`）：不懂设计风格与配色的人，用自然语言写需求、上传素材，服务端模型整理出三个设计方向，选定后经队列真实生成完整网站，隔离预览、版本修改、HTML/ZIP 下载。

旧版资源库、分区与轮播已于 2026-12 退役（旧路由为退役页），旧代码保留在仓库中未物理清除。

## 架构

- 前端：Astro 5 + Tailwind + 原生 TypeScript/JavaScript 组件；连续表格视觉语言，中英双语（`/` 与 `/en/`）。
- 部署：Cloudflare Pages Advanced Mode，Worker 为 `_worker.js`。
- 数据：Cloudflare D1（绑定 `DB`，库 `aglaia-db`）；异步生成走 Cloudflare Queues（`aglaia-generation-queue`）。
- 素材：私有对象存储，适配顺序 R2 → S3 兼容 → 阿里云 OSS；浏览器只访问同源接口。生产实际走 S3 兼容存储。
- 模型：OpenAI / DeepSeek / Moonshot，站长总控可切换；密钥只存服务端。
- 账号：邮箱 + 密码；站长总控需邮箱与 admin 角色双重服务端校验。账号页含数据导出、注销与客服入口。
- 成本账：`model_usage` 表分开记录简报与整站每次模型调用（含失败与重试），站长总控显示拆分。

## 商业化状态

收费闭环开发中（定价已定：Free 5 credits 只预览、Starter $12/10 credits、Pro $19/月或 $190/年 30 credits/月；MCP 永久免费）。当前下载无收费限制。账本以 D1 为真源，Creem 只做支付与订阅。

## 许可与边界

- 本仓库代码以 **MIT** 许可发布，见 [LICENSE](LICENSE)。
- 配方只学规则、不取资产：不复制参考站的截图、图片、Logo、文案、代码与标志性品牌组合；站名仅作来源标注，每条配方携带 `do_not_copy`。
- 仓库内历史内容（`content/` 等旧资源库条目）保留各自标注的许可。

## 开发

```bash
npm install
npm run build        # Astro 构建 + sitemap + worker 打包（migration-sql.js 由 worker/migrations/*.sql 再生，勿手改）
npm run test:worker  # worker 单元测试（内存 mock D1）
```

## 生产部署门禁

生产发布统一使用：

```bash
npm run deploy
```

该命令会依次运行源码与 Worker 测试、门禁自测和正式构建，然后先发布到 Cloudflare Pages 候选环境。候选环境必须通过上线验收，才会继续发布 `main`；正式发布后会再对 `https://aglaia.design` 执行一次相同复检。任一阶段失败都会以非零退出码结束，候选验收失败时不会执行正式发布。

单独复检当前正式站点：

```bash
npm run qa:launch
```

每次报告包含 `ok`、`checks`、`failures` 和原始检测数据，保存在 `qa/launch-audit/report.json`，历史快照保存在对应输出目录的 `history/`。部署流程的候选与正式报告分别归档到 `qa/deploy-gate/<时间>/preview/` 和 `production/`。审计不会创建账号或提交网站生成任务。
