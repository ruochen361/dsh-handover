# CHANGELOG

## v0.5.1 — 2026-12-22（F4：跨 workspace 交接）

### 目标 workspace 选择（F4）

- 轮数选择弹窗新增「目标 workspace」下拉：选项来自 slot 标准 props `useWorkspaces`（`{ items: WorkspaceView[] }`，兼容数组），列出全部 workspace、不用 `sessionIds` 过滤（其它 workspace 的 `sessionIds` 可能为空）；默认选中当前会话所在的 workspace（`sessionIds.includes(sessionId)`）。找不到所属 workspace 时显示禁用占位项，仍可手动选其它 workspace。`default-workspace` 哨兵标题显示为本地化的「默认工作区」，无标题时退回路径 basename。选择只存在预览状态 `preview.workspaceId`，取消/关闭即丢弃，重新打开回到当前会话所在 workspace。
- 选中的目标 workspace **不进入** generate 请求体、缓存键或单飞键（仍是 7 个配置键，Host 无改动）。确认写入时才把目标 `workspaceId` 传给 `connectWorkspace(目标 wsId[, { agentPreset }])`——走与新会话相同的复用/创建路径，preset 与 workspace 可同时生效。
- 确认写入前会按当前 workspace 列表重新解析目标；若选过的目标在确认前被移除，显式报错并回到 `error`（不静默改投当前 workspace）；未选时仍按当前会话所属 workspace 解析（找不到时报旧错误）。
- 预览层显示「目标 workspace：{名称}」。新增文案中英双语内联进 `client.js`。

### 测试与文档

- 测试 111 例 / 9 文件全绿：`client` 新增 5 例（列出全部 workspace 且默认当前所属、跨 workspace 选择只改 `connectWorkspace` 的 wsId 不改 generate 请求体；workspace 与 preset 同时传给 `connectWorkspace`；关闭弹窗或预览丢弃选择、重开回到当前 workspace；目标 workspace 被移除时显式失败且不写草稿；会话不属于任何 workspace 时仍有占位提示并可手动选择）。原 2 个 preset 用例的选项过滤改用 `data-dsh-handover-preset-option`，以适配新增的 workspace 选项。
- DESIGN §1–§5 / §10 / §14–§16、README、ROADMAP F4 进度、AGENTS 基线与 CHANGELOG 同步。只改 `client.js`，刷新页面 Ctrl+R 即可生效。
- **真机验收**：用户于 2026-12-22 确认 F4 真机验收通过；自动测试覆盖 Client 的 workspace 列表、选择与写入参数。

## v0.5.0 — 2026-12-22（F3：交接弹窗可选目标 preset）

### 目标 preset 选择（F3）

- Host 新增只读路由 `GET /dsh-handover/presets`（`kind: 'exact'`、`auth: 'required'`）：在 `ctx.inject` 的依赖中追加 `agentPresets`，调用 `agentPresets.list()`，只向 Client 返回 `id` / `name` / `description` / `order` / `broken`。非 GET 回 405 `method-not-allowed`；服务缺失、`list()` 抛错或返回非数组回 503 `presets-unavailable`。重入与卸载时两条路由一并注销。
- 轮数选择弹窗新增「目标 preset」下拉：打开弹窗时加载列表，按 `order` 升序（缺省排后），默认「不指定（沿用当前行为）」。选项显示 `name`（缺失时回退 `id`），有 `description` 时作为提示；`broken` 项置灰并带上诊断 `title`。加载中 / 空列表 / 加载失败都不阻断确认，失败时显示警告与可重试按钮，选中项随关闭或重新加载作废。
- 选中的 preset 只保存在预览状态 `preview.agentPreset`，**不进入 generate 请求体或缓存键**。只有用户在预览里确认「写入新会话」时才调用 `connectWorkspace(wsId, { agentPreset })`；不选时仍调用单参数 `connectWorkspace(wsId)`，退回原行为。DSH 的 `connectWorkspace` 会选用未列 preset 或相同 preset 的 blank，并按请求的 `agentPreset` 复用/新建会话。取消预览不保留本次选择。
- 无新增配置键（仍为 7 个）、无 generate 协议变更、无新增依赖。`@deepseek-ai/*` 运行时依赖不变；仍只 import `@deepseek-ai/schemastery`。

### 测试与文档

- 测试 106 例 / 9 文件全绿，`node --check index.js` 与 `node --check client.js` 通过：`host-route` 45 例（新增 GET 成功/过滤、405、服务缺失或列表失败 503、依赖重入注销）；`client` 11 例（新增弹窗加载并选中「研究」后写入时传 `agentPreset`、关闭重开后迟到响应被丢弃、失败/重试/默认降级路径）。
- DESIGN §3–§7 / §10 / §14–§17、README（特性、使用、依赖说明）、ROADMAP F3 进度、AGENTS 当前基线与 CHANGELOG 同步。
- **真机验收**：用户于 2026-12-22 确认 F3 真机验收通过；自动测试覆盖 Host 列表契约与 Client 状态/调用参数。

## v0.4.2 — 2026-12-19（交接生成按 provider 的 DSH 重试策略自动重试）

### 自动重试

- Host 的 `POST /dsh-handover/generate` 在生成时读取 `ctx.llm.providerRetryPolicy(provider)`，复用当前 provider 在会话内使用的同一套 DSH 重试策略：`normal` 按 `retryableCodes` 与 `maxRetries`，`always` 不看 code 与次数；指数退避、抖动、`providerRetryAfterMs` 的处理与 `dsh-llm-retry` 一致（超过 `maxDelayMs` 的提示在 `normal` 下放弃重试，在 `always` 下退回本地退避）。不新增配置键、不改请求/成功响应字段、`client.js` 无需改动。
- 只重试抛出的异常或 `finish.kind` 为 `error` / `aborted` 的模型调用；每次尝试重置 `text`，失败前的半截输出不会混入最终任务书。`max-tokens`、`empty-output` 与后处理结果不重试。失败事实经 `failureFacts` 归一化：未知异常 code 为 `UNKNOWN`，`normal` 不会重试。
- `timeoutMs` 现在是**整次交接**的墙钟上限，覆盖全部尝试与退避等待；退避中的等待能被取消唤醒，客户端断开 / 实例 `dispose` / 超时后立即停止，不再发起下一次调用，并分别回 503 `cancelled` / 504 `timeout`。重试计数在每个 HTTP 请求内从 0 开始，失败不缓存。
- 重试耗尽或失败不可重试仍回 502 `llm-failed`，保留原错误文案；发生过重试时追加 ` (after N attempts)`（仍截断到 300 字符）。每次失败与退避以 `console.warn` 记一行（仅 code / retry 序号 / 毫秒数，不含会话内容）。
- **兼容性**：运行时的 `ctx.llm` 没有 `providerRetryPolicy`（旧 Host），或读取策略抛错（告警后）时退回单次尝试，行为与 v0.4.1 一致；`engines.dsh` 不变（`>=0.3.0-rc.3 <0.4.0`）。重试契约按安装的 DSH `0.3.0-rc.4` 的 `dsh-llm` / `dsh-llm-retry` 包源核对，未改 DSH。
- 代码：新增纯逻辑 `lib/retry.mjs`（`failureFacts` / `retryDelay`），`index.js` 的 `generate` 改为按策略循环；`stats.elapsedMs` 现在包含全部尝试与退避等待。

### 测试与文档

- 测试 100 例 / 9 文件：新增 `test/retry.test.mjs` 8 例（策略分支、退避与抖动、retry-after、畸形策略、失败归一化）；`host-route` 新增 8 例（错误 finish / 抛错后重试成功且丢弃半截输出、次数用尽与跨请求重置 / 失败不缓存、超时覆盖退避、退避中 dispose 取消、无策略 API、策略读取抛错、`always` 重试 AUTH），既有失败用例补「不重试」断言。`npm test` 100 例全绿。
- DESIGN §5 / §7.5–7.7 / §12 / §14–§17、README（特性、使用、`timeoutMs` 与计费说明）、AGENTS 当前基线同步。

## v0.4.1 — 2026-12-18（F2 缺口提示：缺段标黄 + 写入前自检）

### 缺口提示（F2）

- 预览层把「素材未提及」的段落**标黄**（warning 底色 + 边框）：`payload.missing` 只读列出模型生成时素材没提到的段落，与草稿里补的「（未提及）」一一对应；提示文案改写为「可在上面直接改写」。
- 新增**写入前自检**（纯客户端，`briefGaps(text)`）：按六段模板实时检查当前编辑后的正文——整段被删、段内没有正文、或只剩「（未提及）」占位都算缺口；缺段时标黄（`data-dsh-handover-gaps="true"`）列出段名并提醒「写入新会话后不会自动补齐」；六段齐全时显示通过文案（`data-dsh-handover-gaps="none"`）；正文为空时不渲染自检（仍由「空内容禁用写入」拦住）。
- 自检**只提示不阻断**，也不改写入草稿的文本（仍是预览里编辑后的原文）；编辑即重算，不另存 state。无新增配置键、无协议变更。
- 中英文案同步（新增 `previewGaps` / `previewGapsOk`，改写 `previewMissing`）；测试 84 例 / 8 文件（数量不变；`client` 既有用例新增 F2 断言：缺段列表、空正文不显示自检、占位符仍标黄、六段齐全显示通过）。

## v0.4.0 — 2026-12-17（生成后先预览可编辑，再写入新会话；按 DSH 0.3.0-rc.3 复核）

### 预览后再落草稿（F1）

- 生成成功后不再直接跳到新会话：先进入**可编辑预览层**（`role="dialog"`，`data-dsh-handover-preview`）。任务书放在纯文本 `textarea` 里，标出模型名、素材统计、素材未提及的段落（已补「（未提及）」）与计费提示；支持「复制」、「取消」、`Esc`、点遮罩。
- 预览里编辑的文字即时生效；点「写入新会话」或 `Ctrl+Enter` 才 `connectWorkspace → retain → requestDraftInitialization → openSession → release`。写入的是**编辑后文本原文**：不二次清洗、不二次补段；内容删空时「写入新会话」与「复制」禁用。写入中（`writing`）按钮、取消禁用，连点只建一次会话。在这一步之前取消预览不会建会话或产生 blank（模型调用已发生并计费，预览层写明）。
- **实测修正（rc.3 真机验收抓到）**：写草稿后必须先 `openSession` 再 `release()`。先释放本地 retain 会让该会话的 scope 立即 retire（refcount 归零），`openSession` 用 mainView 再 retain 时 materialize 出新 binding，新 shell 从 localStorage 里的旧草稿种子重建，刚写入（含用户编辑）的文本被旧值顶掉。同一会话的多次 retain 共享同一 scope/binding/shell，先 open 后 release 就不会重建。测试期望同步为 `['connect','retain','draft','open','release']`。
- 状态机新增 `preview` / `writing` 两态；`done` 只在草稿 `applied` 且 `openSession` 未抛错后出现。
- **Host 协议**：成功响应新增 `missing`（`missingHeadings(cleaned)` 的缺失段落标题数组，完整时为 `[]`），`prompt` 仍是补段后的正文。请求、错误码与配置键不变（仍是 7 个配置键）。

### 平台基线（F0：按 DSH 0.3.0-rc.3 复核）

- §5 七项平台契约逐条重核并记录差异（settings `describe()` 直返数组且无 `writable`；`configForms` 不在 Client 服务目录但真实存在、`ConfigForm` 新增 `set/unset/mutate`；`turnTail` 的 `TurnLocation.status`；草稿三态；`sessions.retain` 的 `source` 交叉联合与空 `facets`；`connectWorkspace`；`sessionQuery.readSession` / `llm.stream`）。
- 真机验收：rc.3 上 `configForms` 取到表单、插件页 7 字段可见可保存；已结束回合点「交接」→ 选轮数 → 生成成功 → 新会话草稿出现且未发送、原会话日志未改动。首次 `llm-failed` 查明是上游 429 限流。
- `engines.dsh` 下界提到 `>=0.3.0-rc.3 <0.4.0`（rc.1/rc.2 用户须先升级 DSH）；依赖仍是精确锁定的 `@deepseek-ai/schemastery@3.20.0`。
- 测试 84 例 / 8 文件（数量不变，改动 `client` 与 `host-route` 中既有用例覆盖预览层与 `missing`）。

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
