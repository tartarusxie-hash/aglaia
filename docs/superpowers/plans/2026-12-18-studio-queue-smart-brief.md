# Aglaia 异步工作台与版本历史 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 完整交付多人排队生成、智能设计简报、草稿与历史、真实生成过场、源文件下载和基于旧版本继续修改的工作台。

**Architecture:** Pages Worker 负责认证与 HTTP，Cloudflare Queues 缓冲任务，独立 Worker 消费任务并调用模型，D1 保存草稿、任务状态与版本链。前端沿用 Astro 与连续表格语言，通过轮询恢复真实状态；修改始终创建新版本，下载不依赖短期素材签名 URL。

**Tech Stack:** Astro 5、TypeScript、原生浏览器 JavaScript、Cloudflare Pages Advanced Mode、Queues、Workers、D1、私有 S3 兼容存储、Node `node:test`、fflate。

## Global Constraints

- 依据 `docs/superpowers/specs/2026-12-18-studio-queue-smart-brief-design.md`；用户已明确批准总体方案并要求本轮完整实施。
- 不执行 `git commit`，除非用户另行明确要求。
- 不使用子代理；在当前会话逐项执行并验证。
- API Key 只在服务端解密，绝不进入队列消息、日志、历史、简报或下载。
- 不伪造生成百分比、不设置最短展示时间、不为了“显得值钱”故意延迟结果。
- 修改创建新版本，旧版本不可覆盖；草稿与生成记录均按用户隔离。
- 普通生成移除每账号每小时 5 次阻断；以任务并发、队列容量、幂等与套餐额度分离控制。
- 默认路径只要求品牌名与自然语言描述；专家路径保留全部内部风格与自定义颜色。
- 视觉保持连续表格、统一边框、无浮起卡片；支持移动端、键盘和 `prefers-reduced-motion`。
- 每个生产行为先写失败测试并观察失败，再写最小实现。
- 未获用户另行要求前，不接入支付或伪造下载收费。

---

## File Structure

- `worker/src/llm.js`：服务商、密钥加解密、公开配置与通用模型请求。
- `worker/src/studio-generation.js`：生成/修改提示词、HTML 校验、消费者执行与真实阶段更新。
- `worker/src/studio-brief.js`：智能简报模型调用和严格目录校验。
- `worker/src/design-catalog.js`：气质、内部风格映射、调色板和对比度检查。
- `worker/src/studio-drafts.js`：草稿 CRUD 与草稿素材关联。
- `worker/src/studio-download.js`：离线 HTML 和 ZIP 下载。
- `worker/src/queue-consumer.js`：Queues 消费者入口。
- `worker/src/studio.js`：HTTP 路由、任务创建、历史、状态和站长控制。
- `worker/src/db.js`、`worker/migrations/0001_init.sql`、`worker/migrations/0002_studio_queue.sql`：幂等原地迁移与新数据结构。
- `worker/wrangler.queue.jsonc`：消费者 Worker、D1 和 Queue consumer 配置。
- `src/lib/studio-client.ts`：前端 API 类型与请求封装。
- `src/components/Workbench.astro`：主状态机、智能/专家表单与自动草稿。
- `src/components/GenerationProgress.astro`：真实阶段过场。
- `src/components/GenerationResult.astro`：预览、下载、继续修改。
- `src/components/GenerationHistory.astro`：草稿和任务历史。
- `src/components/StudioAdmin.astro`：队列总控。
- `worker/test/api.test.mjs`、`worker/test/mock-d1.mjs`、`test/production.test.mjs`：行为与静态约束。

---

### Task 1: 版本化数据库迁移与任务数据结构

**Files:**
- Modify: `worker/migrations/0001_init.sql`
- Create: `worker/migrations/0002_studio_queue.sql`
- Modify: `worker/src/db.js`
- Modify: `worker/scripts/build-worker.mjs`
- Test: `worker/test/api.test.mjs`
- Test: `worker/test/mock-d1.mjs`

**Interfaces:**
- Produces: `ensureDb(env)` 可在新旧数据库重复执行；数据库保留旧 `status` CHECK，使用 `stage` 区分 `queued/preparing/generating/validating/finalizing/completed`，公开 API 映射为 queued/running；草稿与版本字段供后续任务使用。

- [ ] **Step 1: 写失败测试，覆盖旧表升级与重复迁移**

```js
test("工作台队列迁移：旧 generation_runs 原地升级且重复执行不丢数据", async () => {
  const env = freshEnv({ legacyStudioSchema: true });
  const owner = await ownerSession(env);
  const before = await call(env, "GET", "/api/studio/status", { cookie: owner.cookie });
  assert.equal(before.status, 200);
  __resetMigrationForTests();
  const after = await call(env, "GET", "/api/studio/status", { cookie: owner.cookie });
  assert.equal(after.status, 200);
  assert.equal(env.DB.generationRuns.size, 1);
  assert.equal([...env.DB.generationRuns.values()][0].version, 1);
  assert.ok(env.DB.studioDrafts);
});
```

- [ ] **Step 2: 运行测试并确认因缺少迁移失败**

Run: `node --test --test-name-pattern='工作台队列迁移' worker/test/api.test.mjs`
Expected: FAIL，旧结构没有 `version` 或草稿表。

- [ ] **Step 3: 添加新列、新表与索引**

核心字段：

```sql
ALTER TABLE generation_runs ADD COLUMN stage TEXT NOT NULL DEFAULT 'queued';
ALTER TABLE generation_runs ADD COLUMN parent_id TEXT;
ALTER TABLE generation_runs ADD COLUMN root_id TEXT;
ALTER TABLE generation_runs ADD COLUMN version INTEGER NOT NULL DEFAULT 1;
ALTER TABLE generation_runs ADD COLUMN revision_instruction TEXT NOT NULL DEFAULT '';
ALTER TABLE generation_runs ADD COLUMN direction_json TEXT NOT NULL DEFAULT '{}';
ALTER TABLE generation_runs ADD COLUMN idempotency_key_hash TEXT;
ALTER TABLE generation_runs ADD COLUMN draft_id TEXT;
ALTER TABLE generation_runs ADD COLUMN attempts INTEGER NOT NULL DEFAULT 0;
ALTER TABLE generation_runs ADD COLUMN queued_at INTEGER;
ALTER TABLE generation_runs ADD COLUMN started_at INTEGER;
ALTER TABLE generation_runs ADD COLUMN updated_at INTEGER;
CREATE TABLE studio_drafts (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  input_json TEXT NOT NULL,
  direction_json TEXT NOT NULL DEFAULT '{}',
  parent_generation_id TEXT,
  submitted_generation_id TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE TABLE draft_assets (
  draft_id TEXT NOT NULL REFERENCES studio_drafts(id) ON DELETE CASCADE,
  asset_id TEXT NOT NULL REFERENCES studio_assets(id) ON DELETE CASCADE,
  PRIMARY KEY (draft_id, asset_id)
);
CREATE TABLE generation_downloads (
  id TEXT PRIMARY KEY,
  generation_id TEXT NOT NULL REFERENCES generation_runs(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at INTEGER NOT NULL
);
```

在 `db.js` 对每个新增列先检查 `PRAGMA table_info(generation_runs)`，缺失才执行对应 `ALTER`；新表使用 `CREATE TABLE IF NOT EXISTS`。回填 `root_id=id`、`queued_at=created_at`、`updated_at=created_at`，旧 `pending` 的数据库状态保持不变，仅将 `stage` 回填为 `queued`。将版本号写入 `schema_migrations`，重复执行直接跳过。

- [ ] **Step 4: 更新构建脚本内联全部迁移，并运行完整迁移测试**

Run: `npm run test:worker`
Expected: 迁移测试与既有测试全部 PASS。

---

### Task 2: 拆分模型配置与生成引擎

**Files:**
- Create: `worker/src/llm.js`
- Create: `worker/src/studio-generation.js`
- Modify: `worker/src/studio.js`
- Test: `worker/test/api.test.mjs`

**Interfaces:**
- `resolvedSettings(env) -> { safe, apiKey }`
- `requestModel(env, settings, apiKey, messages, maxTokens?) -> { content, promptTokens, completionTokens }`
- `executeGeneration(env, generationId) -> { ok: true, generation }`，永久错误抛 `error.retryable=false`，临时错误 `error.retryable=true`。

- [ ] **Step 1: 写失败测试，锁定初始生成与父版本修改提示**

```js
assert.match(engineObserved.prompt, /完整、原创、可运行的单页网站/);
assert.equal(engineObserved.thinking.type, "disabled");
assert.match(revisionObserved.prompt, /父版本完整 HTML/);
assert.match(revisionObserved.prompt, /把页脚改成三列/);
assert.ok(revisionObserved.prompt.includes(parent.html));
```

- [ ] **Step 2: 运行并确认模块尚不存在**

Run: `node --test --test-name-pattern='生成引擎' worker/test/api.test.mjs`
Expected: FAIL，新接口未定义。

- [ ] **Step 3: 移动现有模型逻辑，不降低安全与完整性检查**

保留 DeepSeek 非思考、16,000 输出上限、Token 用量、`finish_reason=length` 和闭合标签检查。新增：

```js
export function revisionPrompt(parent, instruction) {
  return `你正在修改一个已有网站。父版本完整 HTML：\n${parent.html}\n` +
    `原始简报：${parent.input_json}\n本次修改指令：${instruction}\n` +
    `保留用户未要求改变的内容与交互，只输出完整新 HTML，不输出解释。`;
}
```

`executeGeneration` 按 `preparing → generating → validating → finalizing → completed` 更新真实阶段，成功后保存 HTML 与用量；任何失败不得覆盖父版本。

- [ ] **Step 4: 运行全部 Worker 测试**

Run: `npm run test:worker`
Expected: PASS，现有 DeepSeek 与生成测试行为不回归。

---

### Task 3: 队列任务创建、幂等与消费者

**Files:**
- Create: `worker/src/queue-consumer.js`
- Create: `worker/wrangler.queue.jsonc`
- Modify: `worker/src/studio.js`
- Modify: `worker/src/index.js`
- Test: `worker/test/api.test.mjs`

**Interfaces:**
- `POST /api/studio/generations` 返回 HTTP 202 和 `{ generation }`。
- `POST /api/studio/generations/:id/revisions` 返回 HTTP 202。
- Queue message: `{ generation_id: string, message_nonce: string }`。
- `queueConsumer.queue(batch, env)` 调用 `executeGeneration(env, id)`。

- [ ] **Step 1: 写失败测试：202、双击去重、第二次可排队、刷新可读**

```js
const first = await createGeneration({ idempotencyKey: "brief-submit-1" });
const duplicate = await createGeneration({ idempotencyKey: "brief-submit-1" });
const second = await createGeneration({ idempotencyKey: "brief-submit-2" });
assert.equal(first.status, 202);
assert.equal(duplicate.data.generation.id, first.data.generation.id);
assert.equal(second.status, 202);
assert.equal(env.GENERATION_QUEUE.messages.length, 2);
assert.notEqual(second.status, 429);
```

- [ ] **Step 2: 运行并确认仍返回旧同步 201**

Run: `node --test --test-name-pattern='队列任务' worker/test/api.test.mjs`
Expected: FAIL，`201 !== 202`。

- [ ] **Step 3: 实现任务入队与原子认领**

```js
const keyHash = await sha256(`${session.userId}:${request.headers.get("Idempotency-Key")}`);
const existing = await env.DB.prepare(
  "SELECT * FROM generation_runs WHERE user_id=? AND idempotency_key_hash=?"
).bind(session.userId, keyHash).first();
if (existing) return json({ generation: publicGeneration(existing, false) }, 202);
// 创建 queued 记录后仅发送 { generation_id, message_nonce }。
```

删除 `studio-generate-user` 每小时 5 次与 `studio-generate-ip` 每小时 20 次的旧调用。检查本人 `running` 与 `queued` 数量，默认最多 1 个运行、2 个排队；双击由幂等优先处理。

消费者：

```js
export default {
  async queue(batch, env) {
    for (const message of batch.messages) {
      try {
        await executeGeneration(env, message.body.generation_id);
        message.ack();
      } catch (error) {
        if (error?.retryable === false) message.ack();
        else message.retry({ delaySeconds: Math.min(120, 2 ** error.attempts) });
      }
    }
  },
};
```

认领使用 `UPDATE ... WHERE id=? AND status='queued' RETURNING id`，防止两个消费者执行同一任务。

- [ ] **Step 4: 写消费者失败测试并验证重试/永久错误**

覆盖临时 429 调 `retry()`、401 标记失败并 `ack()`、重复消息不重复生成、父版本不变。

- [ ] **Step 5: 添加消费者配置并运行测试**

`wrangler.queue.jsonc` 绑定同一 D1，配置 `aglaia-generation-queue` consumer；密钥与存储变量只通过 Cloudflare 绑定/secret 注入。

Run: `npm run test:worker`
Expected: PASS。

---

### Task 4: 智能简报、受控风格与调色板

**Files:**
- Create: `worker/src/design-catalog.js`
- Create: `worker/src/studio-brief.js`
- Modify: `worker/src/studio.js`
- Test: `worker/test/api.test.mjs`

**Interfaces:**
- `POST /api/studio/briefs -> { brief, directions, recommended_direction_id }`
- `createDesignBrief(env, { brand, description, language? })`
- 每个方向：`{ id, name, description, reason, style, palette, preview_type, preview_src }`。

- [ ] **Step 1: 写失败测试，拒绝模型编造风格与低对比颜色**

```js
env.LLM_FETCH = async () => jsonModelResponse({
  brief: { industry: "宠物生活", audience: "年轻养猫人群", language: "中文" },
  directions: [{ style: "not-in-catalog", palette_id: "warm-natural" }]
});
const response = await call(env, "POST", "/api/studio/briefs", { cookie, json: validBrief });
assert.equal(response.status, 502);
assert.equal(response.data.error, "brief_invalid");
```

另测三个合法方向返回完整背景、正文、辅助、强调和边框色，默认推荐 ID 必须属于返回方向。

- [ ] **Step 2: 运行并确认接口 404**

Run: `node --test --test-name-pattern='智能简报' worker/test/api.test.mjs`
Expected: FAIL，接口不存在。

- [ ] **Step 3: 建立目录与短 JSON 模型调用**

目录至少覆盖冷静专业、温暖亲和、极简高端、年轻活泼、大胆实验；调色板定义五类角色。实现 WCAG 相对亮度和正文/背景对比检查，正文对比不足 4.5:1 的目录项不得通过测试。

请求使用 `response_format:{type:"json_object"}`、低输出上限和 DeepSeek 非思考；响应经字段长度、数组数量、风格 ID、调色板 ID、预览资源白名单校验。参考图只能来自本地受控目录，否则 `preview_type="wireframe"`。

- [ ] **Step 4: 运行智能简报与全量测试**

Run: `npm run test:worker`
Expected: PASS。

---

### Task 5: 服务端草稿与素材生命周期

**Files:**
- Create: `worker/src/studio-drafts.js`
- Modify: `worker/src/studio.js`
- Modify: `worker/src/studio-assets.js`
- Test: `worker/test/api.test.mjs`

**Interfaces:**
- `POST/PUT/GET/DELETE /api/studio/drafts[/:id]`
- `saveDraft(env, session, input)` 返回草稿；`draft_assets` 保存素材关系。

- [ ] **Step 1: 写失败测试：自动保存、归属、已提交状态与素材保留**

```js
const draft = await call(env, "POST", "/api/studio/drafts", { cookie, json: draftInput });
assert.equal(draft.status, 201);
assert.equal((await call(env, "GET", `/api/studio/drafts/${id}`, { cookie: outsider })).status, 404);
await cleanupExpiredAssets(env);
assert.equal(env.DB.studioAssets.has(assetId), true);
```

- [ ] **Step 2: 运行并确认接口缺失**

Run: `node --test --test-name-pattern='服务端草稿' worker/test/api.test.mjs`
Expected: FAIL。

- [ ] **Step 3: 实现草稿 CRUD 与引用安全**

标题取品牌名或“未命名网站”；输入与方向 JSON 有界。保存素材时将草稿引用持久化并清除临时过期时间；删除草稿只删除没有其他引用的素材。提交任务写入 `submitted_generation_id`，历史不再把该草稿显示为未提交。

- [ ] **Step 4: 运行全部草稿、素材和清理测试**

Run: `npm run test:worker`
Expected: PASS。

---

### Task 6: 历史、离线下载与版本修改 API

**Files:**
- Create: `worker/src/studio-download.js`
- Modify: `worker/src/studio.js`
- Modify: `worker/src/studio-assets.js`
- Test: `worker/test/api.test.mjs`

**Interfaces:**
- `GET /api/studio/history?filter=all|draft|active|failed|completed`
- `GET /api/studio/generations/:id/download?format=html|zip`
- 修改沿用 Task 3 的 revisions 端点。

- [ ] **Step 1: 写失败测试：历史不返回 HTML、下载权限、离线素材、版本链**

```js
assert.equal(history.data.items[0].html, undefined);
assert.equal((await download(owner, id)).headers.get("Content-Type"), "text/html; charset=utf-8");
assert.equal((await download(outsider, id)).status, 404);
assert.match(zipText, /index\.html/);
assert.equal(version1.html, originalHtml);
assert.equal(version2.parent_id, version1.id);
assert.equal(version2.version, 2);
```

- [ ] **Step 2: 运行并确认历史/下载 404**

Run: `node --test --test-name-pattern='历史与下载' worker/test/api.test.mjs`
Expected: FAIL。

- [ ] **Step 3: 实现历史聚合与安全下载**

历史按 `updated_at` 排序返回草稿和任务摘要、真实输入、方向、版本与错误，不返回 HTML。下载验证任务归属和完成状态，清理文件名中的路径与控制字符。HTML 下载将 `asset://` 替换为 data URL；ZIP 用 fflate 输出 `index.html`、`assets/`、`brief.json`、`VERSION.txt`，所有路径固定生成，不使用用户文件名作为 zip 路径。记录 `generation_downloads`。

- [ ] **Step 4: 运行下载内容敏感信息扫描与全量测试**

Run: `npm run test:worker`
Expected: PASS；响应不含密钥、会话或其他用户信息。

---

### Task 7: 小白默认路径、专家模式与自动草稿前端

**Files:**
- Create: `src/lib/studio-client.ts`
- Modify: `src/components/Workbench.astro`
- Modify: `src/components/AssetManager.astro`
- Modify: `src/views/PickPage.astro`
- Test: `test/production.test.mjs`

**Interfaces:**
- 主事件：`aglaia:job-created`、`aglaia:history-refresh`。
- 草稿字段与 Task 5 一致；任务请求发送 `Idempotency-Key`。

- [ ] **Step 1: 写失败静态测试，锁定默认两字段与专家折叠**

```js
assert.match(workbench, /name="description"/);
assert.match(workbench, /帮我推荐设计方案/);
assert.match(workbench, /data-direction-select/);
assert.match(workbench, /data-expert-fields/);
assert.match(workbench, /Idempotency-Key/);
assert.match(workbench, /草稿已保存/);
assert.doesNotMatch(workbench, /保持页面打开/);
```

- [ ] **Step 2: 运行并确认旧表单不满足**

Run: `node --test --test-name-pattern='智能工作台' test/production.test.mjs`
Expected: FAIL。

- [ ] **Step 3: 实现主状态机**

默认显示品牌名、描述与可选素材；简报成功后展示可编辑推断摘要与三个方向，默认选中推荐项。专家模式保留原完整字段并映射为同一标准输入。所有用户文本用 `textContent` 渲染。输入防抖 800ms 自动创建/更新草稿；网络失败保留表单并允许重试。提交用 `crypto.randomUUID()` 作为幂等键，同一未完成任务重复点击不换新键。

- [ ] **Step 4: 验证桌面/移动结构与全量生产测试**

Run: `npm run test:production`
Expected: PASS。

---

### Task 8: 真实生成过场、历史恢复、结果下载与继续修改

**Files:**
- Create: `src/components/GenerationProgress.astro`
- Create: `src/components/GenerationResult.astro`
- Create: `src/components/GenerationHistory.astro`
- Modify: `src/components/Workbench.astro`
- Test: `test/production.test.mjs`

**Interfaces:**
- Progress 接收任务公开对象并渲染 `queued/preparing/generating/validating/finalizing`。
- Result 提供 HTML/ZIP 下载和 revision 输入。
- History 通过 `aglaia:draft-open`、`aglaia:generation-open` 与主状态机通信。

- [ ] **Step 1: 写失败测试，锁定状态、下载和版本控件**

```js
for (const stage of ["preparing", "generating", "validating", "finalizing"]) assert.match(progress, new RegExp(stage));
assert.match(progress, /prefers-reduced-motion/);
assert.match(result, /format=html/);
assert.match(result, /format=zip/);
assert.match(result, /revisions/);
assert.match(history, /未提交草稿/);
assert.doesNotMatch(progress, /%\s*完成|minimumDelay|setTimeout\([^,]+,\s*\d{5,}/);
```

- [ ] **Step 2: 运行并确认组件缺失**

Run: `node --test --test-name-pattern='生成过场与历史' test/production.test.mjs`
Expected: FAIL。

- [ ] **Step 3: 实现真实状态过场与恢复**

过场只根据任务阶段切换 CSS/SVG 线框，不显示虚假百分比，完成立即切预览。轮询可见时每 2.5 秒、隐藏时每 8 秒，终端状态停止。加载页面时读取最近草稿和未完成任务；历史筛选草稿、排队/运行、失败、完成。点击历史恢复提交内容，已完成项显示桌面/手机预览。

- [ ] **Step 4: 实现下载与继续修改**

下载使用同源 URL 和 Content-Disposition，不从 iframe 反向取 HTML。修改指令保存为带来源版本的草稿，再提交 revisions；父版本仍可从历史打开。所有状态变化刷新历史。

- [ ] **Step 5: 运行生产测试**

Run: `npm run test:production`
Expected: PASS。

---

### Task 9: 站长队列总控与可靠性观测

**Files:**
- Modify: `worker/src/studio.js`
- Modify: `src/components/StudioAdmin.astro`
- Test: `worker/test/api.test.mjs`
- Test: `test/production.test.mjs`

**Interfaces:**
- `GET /api/studio/admin/overview` 增加 `queue` 指标。
- `PUT /api/studio/admin/queue` 更新并发和暂停开关。
- `POST /api/studio/admin/generations/:id/retry` 重新入队失败任务。

- [ ] **Step 1: 写失败测试：普通用户禁止、站长可调、失败重试不新建版本**

```js
assert.equal((await putQueue(regular)).status, 403);
assert.equal((await putQueue(owner, { concurrency: 5, paused: false })).status, 200);
assert.equal(retried.data.generation.id, failedId);
assert.equal(retried.data.generation.version, failedVersion);
```

- [ ] **Step 2: 运行并确认接口缺失**

Run: `node --test --test-name-pattern='站长队列' worker/test/api.test.mjs`
Expected: FAIL。

- [ ] **Step 3: 实现指标、配置与重试**

指标包含 queued/running/failed/succeeded、平均等待与生成时间、429/超时/截断数；并发限制在合理安全范围，暂停只阻止新任务，不影响历史与下载。重试把同一失败任务重置为 queued 并记录尝试次数，不复制版本。

- [ ] **Step 4: 更新连续表格后台并运行全量测试**

Run: `npm run test:worker && npm run test:production`
Expected: PASS。

---

### Task 10: 生产队列配置、构建与端到端验收

**Files:**
- Verify: `worker/wrangler.queue.jsonc`
- Verify: Cloudflare Pages `GENERATION_QUEUE` producer binding
- Verify: D1 原地迁移和消费者 secrets/存储绑定
- Test: 真实生产 API 与下载文件

- [ ] **Step 1: 运行全部自动化与构建**

Run: `npm run test:worker && npm run test:production && npm run build`
Expected: 全部 PASS，Astro 与 Worker 构建成功。

- [ ] **Step 2: 创建队列并部署消费者**

```bash
npx --yes wrangler@4.175.0 queues create aglaia-generation-queue
npx --yes wrangler@4.175.0 deploy --config worker/wrangler.queue.jsonc
```

确认 consumer 使用同一 D1、同一加密密钥和私有存储绑定；不在命令输出或仓库写入 API Key。

- [ ] **Step 3: 给 Pages 生产环境绑定 producer**

在 Cloudflare Pages 项目 `aglaia` 的生产绑定中添加 Queue `aglaia-generation-queue`，变量名 `GENERATION_QUEUE`。随后部署同一 `dist`：

```bash
npx --yes wrangler@4.175.0 pages deploy dist --project-name aglaia --branch main --commit-dirty=true
```

- [ ] **Step 4: 用临时站长会话执行端到端验收**

验证：简报三方向 → 自动草稿 → 首次 202 → 第二次 202 而非旧 429 → 重复幂等键同 ID → 状态流转 → 刷新恢复数据 → 完成 HTML → HTML/ZIP 下载 → 基于版本 1 创建版本 2 → 父版本不变 → 历史分类准确 → 站长队列指标。临时会话与诊断内容全部清理。

- [ ] **Step 5: 检查关键页面与目标完成条件**

确认 `/`、`/account/`、`/connect/`、`/pick/` 均为 200；核对所有显式需求均有真实生产证据。只有全部通过后才将目标标记完成。
