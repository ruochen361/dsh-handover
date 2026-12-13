# CHANGELOG

## v0.3.1 — 2026-12-13（适配 DSH 0.3.0-rc.1）

- `engines.dsh` 改为 `>=0.3.0-rc.1 <0.4.0`；`@deepseek-ai/schemastery` 跟随运行时的 `~3.20.0` 锁到 `3.20.0`（0.2.x 用户请留在 v0.3.0）。
- **Host**：`settings.describe()` 在 0.3.0-rc.1 直返 `SettingsDescriptor[]`（0.2.x 是 `{ writable, namespaces }`）。`describeInto` 同时兼容两种形状，`writable` 改取 `settings.writable` getter，修复保存后回读失效。
- **Client**：配置表单的 `configForms` 改走 `ctx.get('configForms')`（0.3.0 推荐的选查方式，不再依赖 `ctx.reflect`）；旧壳仍回退 `ctx.reflect.get`。
- **核对结论**：`webServer` / `sessionQuery.readSession` / `llm.stream` / `sessions.retain` / `requestDraftInitialization` / `conversation.chat.turnTail` / `plugins.bundle.config` / `__ModuleLoader__` 均在 0.3.0-rc.1 保持兼容；`uiWorkspace.startSession()` 虽新增但是 `void` 且吞掉 blocked/preserved，本插件继续用显式三态流程。
- 测试 84 例（新增 1 例：`describe` 兼容旧 `{ namespaces }` 形状）。

## v0.3.0 — 2026-12-11（点击交接可选折叠轮数）

### 交接弹窗

- 点击回合尾部的「交接」不再立即生成，先弹出轮数选择器：预设 1 / 3 / 5 / 10 / 20 与「全部 · N」，也可输入 1–100 的整数；留空表示沿用插件设置里的 `windowTurns`。Esc、点遮罩或「取消」关闭；确认后沿用原状态机生成。
- 会话超过 100 个完整回合时，选择器不再显示「全部 · 100」，改为「最近 100 轮」并提示单次上限，避免让用户误以为折叠了全部回合。
- 选择只对本次请求生效，不写回配置；本页会记住上次明确选择的轮数，下次弹窗预填。改动只在 `client.js`，刷新页面即生效。

### Host 协议

- `POST /dsh-handover/generate` 新增可选 `windowTurns`（1–100 整数）：有值时覆盖本次折叠窗口，缺省仍读配置。校验失败回 400 `bad-request`；成功缓存与单飞 key 使用生效后的轮数，切换轮数不会读到旧任务书。
- `lib/config.mjs` 导出 `LIMITS`，请求校验与 schema 共用同一组范围。

### 健壮性

- 配置保存区分 30 秒 abort（超时）与网络/解析失败（保存失败），并移除超时文案中不存在的诊断日志承诺。
- 交接跳转改为先释放 handover 的 retain 再 `openSession`；只有导航成功才写入已交接标记，避免 `openSession` 失败后重挂载误显示「已交接」。

### 测试与文档

- 测试 83 例 / 8 文件：新增 `windowTurns` 校验、覆盖窗口与缓存键、弹窗渲染与请求体断言；覆盖超过 100 回合时的「最近 100 轮」文案分支、保存错误分类、释放与已交接标记顺序。
- README / DESIGN 更新弹窗流程与协议；`windowTurns` 的定位改为「默认轮数」。

## v0.2.0 — 2026-12-09（配置迁移到 schemastery、插件页可编辑、locale 补齐与 MIT）

### 配置与表单

- **配置从原始对象迁到 schemastery `Config`**（`index.js` 导出，由 Cordis 在激活时校验并补默认值）；7 个字段全部 `.volatile()`：DSH settings 的 `volatileForm()` 只保留 volatile 字段，一个都没有时整个 namespace 被静默跳过，插件页也就没有配置入口。
- **严格校验**：越界、小数、未知枚举值在激活时报 `ValidationError`（文案带 `$.字段` 路径，如 `$.windowTurns expected number >= 1 but got 0`），不再静默回退默认值；每次请求开头用 `resolveConfig` 拍快照并解包 volatile 引用，保存只影响之后的请求。
- **插件页配置表单**：这版 DSH 不会自动把 Host schema 画成表单，改由 `client.js` 向 `plugins.bundle.config` 槽注册 `HandoverConfig`（key = 包名）；保存 POST 到 `/dsh-handover/generate?save=1`，Host 调 `settings.mutate` 后把 `value`/`revision` 回传——绕开桌面端 settings RPC 响应回不到插件组件、页面卡「保存中」的问题。
- **本地 link 安装**：`pnpm-workspace.yaml` 设 `nodeLinker: hoisted`（pnpm 11 不读项目 `.npmrc` 的 node-linker），否则 bundled Node 24 的 ESM 不展开 pnpm junction，报 `Cannot find package '@deepseek-ai/cosmokit'`；README 补「先 `pnpm install`」的说明。

### locale 与许可

- 新增 `locale/{zh,en}.json`（插件页标题/描述）与 `test/locale.test.mjs`：守卫 `exports`/`files` 声明、标题描述非空、中英标题确实不同、`meta.detail` 指向的文件存在。
- `client.js` 里残留的中文文案接入 `locale.register`（按钮、错误原因、取消/打开超时等）。
- 加 MIT `LICENSE`，`package.json` 补 `license` 与 `repository`。

### 测试

- 新增 `test/schema.test.mjs`（10 例：`Config` 是 schemastery/standard schema、每个字段 `meta.volatile === true`、补默认、越界/小数/枚举拒绝、`resolveConfig` 接受普通值与引用、表单投影的 default/min/max/step/description/枚举项、`simplify` 只留非默认）。
- `host-route.test.mjs` 扩到保存代理（`?save=1`：应用 ops、revision 冲突、未知字段、非 set 操作、settings 服务缺失）与 `describe`；`client.test.mjs` 扩到配置页渲染与 `configForms` 兜底。
- 共 78 例（8 个文件）。

## v0.1.0 — 2026-12-08（首个版本：手动「交接」+ 六段式任务书 + 草稿写入）

- **Host**：`POST /dsh-handover/generate` 精确路由（`auth: 'required'`）；`sessionQuery.readSession` → `foldEvents` → `llm.stream` → `{ prompt, model, stats }`。单飞（同 key 复用 Promise）、成功缓存 5 分钟/50 条、生成超时 90 s、客户端断开即 abort、错误码映射（400/404/405/415/422/429/502/503/504）。
- **摘要**（`lib/digest.mjs`）：取最近 `windowTurns`（12）个完整回合；`tool/result` 按 `callId` 归并（并行乱序也对得上），`reasoning` 丢弃，游离事件计入统计；总预算 `maxDigestChars`（30000），超限先丢最早整轮，任何截断都留「（已省略…）」标记。
- **提示词**（`lib/prompt.mjs`）：system prompt 含六段式模板（目标 / 已完成 / 未完成 / 关键文件与位置 / 约束与偏好 / 验收标准）；缺段由 `ensureHeadings` 补「（未提及）」，只补标题不改正文；命中 max-tokens 一律 502 `output-truncated`，不把半截任务书交给用户。
- **Client**：回合尾部「交接」按钮，六态状态机（`idle` / `loading` / `done` / `kept` / `error`）；`connectWorkspace` 复用/新建 blank → 自己 `retain` 拿 binding → `requestDraftInitialization` 三态（`applied` / `preserved` / `blocked`）→ 只有 `applied` 才 `openSession` 导航；不自动发送、不继承 preset。
- **配置** 7 键：`windowTurns` 12、`maxDigestChars` 30000、`maxOutputTokens` 8192、`timeoutMs` 90000、`maxBodyBytes` 65536、`draftMode` append、`language` auto。
- **测试** 6 个文件（digest / prompt / route / config / host-route / client）。
