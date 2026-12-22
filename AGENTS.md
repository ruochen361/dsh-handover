# AGENTS.md

本文件给在本仓库工作的编码代理。动手前先读这里，再读 `docs/DESIGN.md`（§5 平台契约、§7 Host、§10 Client、§11 配置、§16 风险）与 `docs/CHANGELOG.md`。**DESIGN 里的平台结论都来自实机验证（现基线 0.3.0-rc.3；v0.4.2 的重试契约、v0.5.0 的 agentPresets / connectWorkspace 契约与 v0.5.1 的 useWorkspaces / WorkspaceView 契约按安装的 0.3.0-rc.4 运行时补核），不要凭 DSH 常识推翻；要推翻先拿出证据。**

## 项目

`dsh-handover` 是 DeepSeek Harness（DSH）插件：把一轮**已结束**的对话折叠成一份自包含的六段式任务书（目标 / 已完成 / 未完成 / 关键文件与位置 / 约束与偏好 / 验收标准），先放进可编辑的**预览层**，用户确认「写入新会话」后才写进新会话的**输入框草稿**并跳过去——不自动发送、不动原会话。点击「交接」时先弹窗选择折叠最近几轮（留空用配置默认）、可选的目标 preset（留空沿用当前行为）与可选的目标 workspace（默认当前会话所属）。当前版本 **v0.5.1**，要求 DSH `>=0.3.0-rc.3 <0.4.0`。

三个半边：

- **Host** `index.js`：ESM 入口，`POST /dsh-handover/generate`（可选 `windowTurns` 覆盖单次折叠窗口；含 `?save=1` / `?describe=1` 配置代理）、`GET /dsh-handover/presets`（`agentPresets.list()` 的只读显示代理）、单飞、成功缓存、取消/超时、按 provider 的 DSH 策略自动重试、错误映射；依赖 `webServer` `sessionQuery` `llm` `agentPresets`。
- **纯逻辑** `lib/digest.mjs`（事件 → 素材文本 + 统计）、`lib/prompt.mjs`（system prompt / 模板 / 清洗）、`lib/config.mjs`（`CONFIG_DEFAULTS` / `LIMITS` / schemastery `Config` / `resolveConfig`）、`lib/retry.mjs`（`failureFacts` / `retryDelay`，与 `dsh-llm-retry` 同语义的重试判定）：不碰 ctx、网络、文件，可单测。
- **浏览器半** `client.js`：`window.__ModuleLoader__.load(...)`，负责回合尾部「交接」按钮、轮数 + 目标 preset + 目标 workspace 选择弹窗、状态机（`idle` / `choosing` / `loading` / `preview` / `writing` / `done` / `kept` / `error`）、请求、预览层（可编辑 textarea、复制、取消、缺段标黄/写入前自检/计费提示）、`connectWorkspace → retain → requestDraftInitialization → openSession → release` 的草稿写入，以及插件页的配置表单。

安装形态是本地 `link:`；Host 的**唯一运行时依赖**是 `@deepseek-ai/schemastery`，精确锁 `3.20.0`（与 DSH 运行时同版本，不要跟 npm `next`）；不 import 其它 `@deepseek-ai/*`。Client 只 `require('react')`，其余用浏览器原生 API。

## 目录

| 路径 | 作用 |
|---|---|
| `index.js` | Host：路由注册（generate / presets）、体校验、模型解析、单飞/缓存/取消、`?save=1` 保存代理与 `describe`、错误码 |
| `lib/digest.mjs` | 纯函数：最近 N 个完整回合 → 素材 markdown；`tool/result` 按 `callId` 归并 |
| `lib/prompt.mjs` | `systemPromptFor` / `OUTPUT_TEMPLATE` / `cleanOutput` / `missingHeadings` |
| `lib/config.mjs` | 默认值与范围、`numberField()` 生成带 min/max/step/description/volatile 的字段、`Config`、`resolveConfig` |
| `lib/retry.mjs` | 纯函数：`failureFacts`（失败归一化）与 `retryDelay`（normal / always、白名单、次数、退避/抖动、`providerRetryAfterMs`） |
| `client.js` | 槽位注册（`conversation.chat.turnTail`、`plugins.bundle.config`）、按钮状态机、轮数 + preset + 目标 workspace 选择弹窗、草稿写入、配置表单 |
| `test/*.test.mjs` | 9 个文件、111 例；`node --test --test-isolation=none` 串联 |
| `docs/DESIGN.md` | 设计、平台契约、算法、错误码、实测记录（实现唯一依据） |
| `docs/CHANGELOG.md` | 版本与修订记录 |
| `locale/{zh,en}.json` | 插件页 meta（标题/描述）；运行时文案内联在 `client.js` |
| `cordis.patch.yml` | 插件装载补丁 |
| `pnpm-workspace.yaml` | `nodeLinker: hoisted`，本地 link 安装的前提 |

## 命令

```powershell
node --check index.js
node --check client.js
npm test        # 9 个文件、111 例，全绿才算改完
```

- 新增测试文件必须加进 `package.json` 的 `test` 脚本：`--test-isolation=none` 下所有文件共享进程，顺序按脚本里的排列走（config/schema/prompt/digest 在上，route/host-route/client 在下）。
- 不要用 `node --test test/` 目录形式：本机沙箱下会 `spawn EPERM`；显式列文件即可（`npm test` 已如此）。
- 测试不得写真实 `~/.dsh`；临时目录用 `mkdtemp`，不引入第三方测试框架。

## 硬契约（改动前必须守住）

1. **每个配置字段必须 `.volatile()`**：DSH settings 的 `volatileForm()` 只保留 `.meta.volatile === true` 的字段；一个 volatile 字段都没有时整个 namespace 不出现在 `describe()` 里，插件页看不到配置区，`write()` 也会抛 `Plugin entry "<id>" has no volatile fields`（v0.2 首版实际踩中）。`test/schema.test.mjs` 断言每个字段 `meta.volatile === true`。
2. **配置是稳定引用，请求开头拍快照**：`config` 里的字段是 loader 原地写入的 ref；`handle` 第一行 `resolveConfig(rawConfig)` 用 `Symbol.for('cosmokit.volatile.write')` 解包成普通值。不要把 ref 直接塞进 `foldEvents` / `cacheKey` / `llm.stream`——会得到 `[object Object]` 或失真缓存键。一次请求内配置一致，保存只影响下一个请求。
3. **激活校验从严**：越界、小数、未知枚举在激活时抛 `ValidationError`（带 `$.字段` 路径），插件不激活；字段缺省或显式 `null` 取默认；未知键保留在 config 里，但 `resolveConfig` 只取 7 个白名单键。
4. **配置保存必须走 `?save=1` 的 Host 代理**：桌面端 settings RPC 的响应回不到插件组件，直连页面 `form.mutate` 会让 promise 永不 settle、页面卡「保存中」。代理只接受 `{ op: 'set', path: [已知键] }`、`ops` 非空且不超过 7 条、可带 `expectedRevision`；写完 `describe()` 回传 `value`/`revision`。`settings` 服务缺失回 503 `settings-unavailable`。
5. **单飞与取消**：同 key（`sessionId:cut:生效windowTurns:draftMode:language:maxDigestChars:maxOutputTokens:timeoutMs`，`windowTurns` 取请求覆盖值或配置值）在飞时复用同一个 Promise；owner 被取消（客户端断开 / 实例 dispose）时等待者收 503 `cancelled`，不能挂到客户端超时。同一会话不同 key 并发 → 429 `busy`。`dispose()` 要 abort 所有在飞 controller。
6. **截断不交付**：`finish.kind === 'max-tokens'` → 502 `output-truncated`；清洗后 `text.trim().length < 40` → 502 `empty-output`（先判空再补段）；六段缺一由 `ensureHeadings` 补「（未提及）」，**只补标题、不改模型正文**；成功响应另带 `missing`（`missingHeadings(cleaned)` 的标题数组，完整时 `[]`），只给预览层提示用。预览层另做写入前自检 `briefGaps(text)`：按当前编辑文本标黄缺口（整段缺失 / 无正文 / 仍为「（未提及）」），**只提示不阻断、不改写入文本**。
7. **缓存 key 必须含所有影响产物的配置**（见第 5 条列表，含请求覆盖的 `windowTurns`）；只缓存成功、失败不缓存；TTL 5 分钟、上限 50 条。
8. **模型解析顺序**：`seq ≤ cut` 的最后一个 `request/header` 的 `data.header.config` → `agentDefaultModel.currentSelection()`（可选服务，缺失不算错）→ 都没有回 422 `no-model`。不要传 `purpose` / `temperature`。
9. **先预览后落草稿 + 草稿三态**：生成成功先停在 `preview`（可编辑预览层，不建会话、不 retain、不导航；取消/Esc 只关预览、不写 handed 记忆）。只有用户点「写入新会话」/ Ctrl+Enter 才走 `connectWorkspace → retain → requestDraftInitialization → openSession → release`（**先 open 后 release**，反过来新 shell 会从旧草稿种子重建、刚写的文本丢失，rc.3 实测）；写进草稿的 `prompt` 是**预览里的编辑后原文**（不二次清洗、不二次补段）；内容 `trim()` 为空禁用写入；`writing` 期间按钮/取消禁用、`running` 守卫连点只写一次。草稿三态：只有 `requestDraftInitialization` 返回 `applied` 才 `openSession` 导航；`preserved`（`draftMode: keep`）→ `kept` 状态 + 黄色警告 + 停留原会话；`blocked` → `error`。默认 `append`：`connectWorkspace` 可能复用用户已打字的 blank，覆盖会丢输入、keep 会丢任务书。
10. **binding 必须自己 `retain`**：`connectWorkspace` 只建 Host 会话、不保留（`navigation.ts:217-219`），所以 `ctx.sessions.binding(newId)` 是 `undefined`。用 `sessions.retain(newId, { source: 'handover', facets: { conversation: true }, signal: AbortSignal.timeout(15_000) })` 拿 binding、`await ref.ready`、写草稿，然后 `openSession`（mainView 的 retain 接手、同一 binding/shell），**之后**才释放本地引用（`finally` 兜底）。先 release 会让 scope retire，openSession 新建的 shell 从 localStorage 旧草稿种子重建——2026-12-17 实测整段新任务书丢失。
11. **会话身份来自 slot props**：`HandoverButton` 用 `sessionId` prop（session 作用域标准 props），不要读全局「当前会话」（多标签页会串）。按钮只在 `turn.end` 存在且 `turn.status === 'closed'` 时渲染；`status` 缺失时按旧行为只看 `turn.end`。
12. **路由注册只做一次、重入先注销**：generate 与 presets 两条路由都 `kind: 'exact'`、显式 `auth: 'required'`；`ctx.inject` 回调可能因依赖消失再出现而重入，先 `unregisterRoute()` 再注册；注册失败只 `console.warn` 不炸宿主。`globalThis[Symbol.for('dsh-handover.host')]` 是进程级单例，新实例 `apply` 时先 `dispose()` 旧实例（DSH 会反复 apply 且不保证 dispose）。
13. **请求边界**：generate 读体上限 `maxBodyBytes`（默认 64 KiB）、等待 10 s；`?save=1` 读体上限 256 KiB。超时后 `req.resume()` 排空、5 s 未排完 `destroy()`，不要一上来就 destroy（真实 HTTP 下响应还没写出去就 RST）。
14. **locale 分工**：运行时文案在 `client.js` 内联、经 `ctx.locale.register(NS, { zh, en })` 注册；`locale/*.json` 只给插件页 meta（title/description，可选 detail）。`test/locale.test.mjs` 守着 `exports`/`files` 声明、非空标题、中英确实不同。
15. **隐私**：日志只打事件名/错误，不打会话内容、不打素材、不打任务书；素材不落盘（Host 内存缓存可用来重试，5 分钟）。
16. **自动重试沿用 provider 的 DSH 策略（v0.4.2）**：`generate` 开头调 `sctx.llm.providerRetryPolicy(model.provider)` 取策略（方法缺失或读取抛错 → 告警后单次尝试）；用 `lib/retry.mjs` 的 `retryDelay` 判定，不新增配置键、不在插件里另造重试开关。只重试抛出的异常与 `finish.kind` 为 `error` / `aborted` 的 attempt；每次 attempt 重置 `text` / `finish`，半截输出不混入最终任务书；`max-tokens`、`empty-output` 等结束态不重试。`timeoutMs` 覆盖全部尝试与退避等待（单一 timer + 一个 controller），取消/dispose 必须唤醒退避等待并立即结束（`waitForRetry`），不得在 abort 后再发起 attempt。重试计数在每个 HTTP 请求内从 0 起，失败不缓存；每次重试都是计费调用；日志只打 code / retry 序号 / 毫秒数。
17. **目标 preset 只读代理（v0.5.0）**：`GET /dsh-handover/presets` 只把 `agentPresets.list()` 的 `id/name/description/order/broken` 显示字段返回给 Client，不透传其它字段；非 GET → 405，服务缺失/列表抛错/非数组 → 503 `presets-unavailable`。`broken` 项只置灰、不删除；加载失败/空列表不阻断按默认行为继续。选中的 preset 只存在预览状态，不进入 generate 请求或缓存键；只有用户确认「写入新会话」时才把 `agentPreset` 传给 `connectWorkspace` 的第二参数，不选时必须仍用单参数调用。列表请求序号守卫迟到响应，关闭弹窗/重新加载后失效。
18. **跨 workspace（v0.5.1）**：目标 workspace 下拉来自 slot 标准 props `useWorkspaces`（`{ items: WorkspaceView[] }`，兼容数组；每项至少有 `workspaceId` / `path` / `title` / `sessionIds`）。列出全部 `workspaceId` 非空的 workspace，**不要用 `sessionIds` 过滤**（其它 workspace 的 `sessionIds` 可能为空）；默认选中 `sessionIds.includes(sessionId)` 的当前所属，找不到时就显示 `disabled` 占位项，但用户仍可手选别的。`title === 'default-workspace'` 显示为本地化的「默认工作区」，无标题退回 `path` basename / `workspaceId`。目标 workspace id 只存在预览状态 `preview.workspaceId`，不进入 generate 请求体/缓存键/单飞键，不新增配置键（仍 7 个）。确认写入时按当前列表重新解析目标：选过的目标已被移除 → `errorNoTargetWorkspace`，不调用 `connectWorkspace`、不写草稿、不改投；未选则按当前会话所属解析（旧 `errorNoWorkspace`）。`connectWorkspace(目标 workspaceId, { agentPreset }?)` 与 preset 组合生效，其余 `retain → requestDraftInitialization → openSession → release` 流程不变。关闭弹窗/取消预览丢弃选择，重开回到当前 workspace。

## 编码约定

- Node ESM；2 空格缩进、单引号、不写分号，跟随现有文件风格。`lib/*.mjs` 保持无副作用，允许注入时钟/上限以便测试。
- 面向用户的文案用中文（英文界面走 locale 字典）；错误响应统一 `{ ok: false, code, message }`，`message` 说清「哪里错、怎么改」，仓库内截断到 300 字符。
- 失败要可见：不要静默吞错后继续；客户端把 Host `code` 映射成本地化文案，只有未知 code 才直接显示服务端 message。
- 测试：成功路径 + 失败/非法请求 + 幂等（双击不重复计费、缓存命中）+ 取消/超时；测试数变了同步 README 与 CHANGELOG。
- README 面向用户（安装、使用、配置表、隐私与成本）；实现细节进 DESIGN，不要两处各写一半。
- 查 DSH 自身 API 时先看安装版文档/源码（`dsh-doc` 技能），不要凭记忆；DESIGN §5 的结论对应 0.3.0-rc.3（2026-12-17 重核）；v0.4.2 的 `providerRetryPolicy` / `dsh-llm-retry` 契约、v0.5.0 的 `agentPresets.list` / `connectWorkspace(agentPreset)` 契约与 v0.5.1 的 `useWorkspaces` / `WorkspaceView` 契约按已安装的 0.3.0-rc.4 运行时核对，升级 DSH 后需重新验证。

## 改动流程

1. 先判断改动属于哪个模块，读 DESIGN 对应小节；与 §16「不做/风险」冲突的需求先停下来问。
2. 协议变动（请求/响应字段、错误码、草稿语义、配置键）三处同步：`index.js`、`client.js`、DESIGN §7/§10/§11。
3. 新行为补测试；`npm test` 111 例全绿。
4. 功能变更升 `package.json` 版本（普通 semver），在 `docs/CHANGELOG.md` 顶部加 `## vX.Y.Z — YYYY-MM-DD（一句话）`。
5. 提交前 `node --check index.js && node --check client.js && npm test`。
6. 发版一条命令：`npm run release -- --current "一句话说明"`（版本已随改动升好时，说明也可直接放第二个位置参数）；想让脚本自己升 patch 就去掉 `--current`，第二参仍当说明。脚本会验证语法与 `npm test`、改版本、写 `docs/CHANGELOG.md`、commit + tag；**不会自动 push**，加 `--publish` 才 `npm publish`（`package.json` 目前不带 `private`，`--publish` 会直接发）。先看效果用 `--dry-run`，不想动 git 用 `--no-git`，环境跑不动测试时用 `--skip-tests`。
7. Host 改动要重载插件或重启 DSH 才生效；只改 `client.js` 刷新页面（Ctrl+R）即可。
8. 除非用户明确要求，不要 `git commit` / `git tag`；结束时说明改了哪些文件、测试结果、是否需要重载/刷新。

## 排查清单（真机）

- **按钮不出现**：先看回合是否 `turn.end` 且 `status === 'closed'`；再看 `conversation.chat.turnTail` 槽是否注册（`id` / `order` / `label`）、client bundle 是否已加载（桌面端 bundle 启用 + 刷新）。
- **插件页没有配置区**：两关排查——(a) Host 关：`cordis_inspect` 的 Config 目录里有没有 `dsh-handover`，`settings.describe()` 返回的数组里是否有 `ns === 'dsh-handover'`（0.3.0-rc.1 起直返数组，0.2.x 是 `{ namespaces }`）、7 个字段是否都带 `meta.volatile`；(b) Client 关：`plugins.bundle.config` 槽的 `key` 是否等于包名、`ctx.get('configForms')` 是否取到表单（旧壳 `ctx.reflect.get` 兜底；不可用时组件显示「配置加载中/不可用」）。
- **保存卡「保存中」**：是否绕开了 `?save=1`；`settings` 服务是否可用；`expectedRevision` 是否过期（冲突会回 `{ ok: false, code }` 而不是传输错误）。
- **交接失败**：看响应 `code`——`no-model`（先在会话里发一条消息）、`busy`（同会话正在生成）、`cancelled`（关页面/插件重载/退避等待中被取消）、`output-truncated`（调大 `maxOutputTokens`）、`timeout`（整次重试+退避超过 `timeoutMs`，调大它或稍后再试）、`llm-failed`（按 provider 策略重试后仍失败或不可重试；v0.4.2 起上游 429 `RATE_LIMIT` 若在策略白名单内会自动重试，重试耗尽才落在这里——看 Host 日志有无 `model request failed (CODE); retry N in … ms`，消息里 `(after N attempts)` 表示已试次数；若是 AUTH 等不可重试 code 则不会重试，别先怀疑契约）。
- **跳转失败**：`connectWorkspace` / `retain` 抛错（workspace 不含该 `sessionId`、15 s `ref.ready` 超时）；`blocked` 表示草稿写入被拒。
- **升级后插件「消失」**：v0.2 校验变严，旧配置越界会让插件不激活；启动日志里找 `ValidationError` 的 `$.字段`，改配置或删掉 `cordis.patch.yml` 里的 `config:` 越界项。
- **`Cannot find package '@deepseek-ai/cosmokit'`**：本地 link 安装缺依赖，在插件目录 `pnpm install`；确认 `pnpm-workspace.yaml` 仍是 `nodeLinker: hoisted`（pnpm 11 不读项目 `.npmrc`）。

## 当前基线（2026-12-22，平台契约按 DSH 0.3.0-rc.3 重核；v0.4.2 重试、v0.5.0 preset 与 v0.5.1 workspace 契约按 0.3.0-rc.4 运行时补核）

- 版本 0.5.1（2026-12-22，F4 跨 workspace 交接；0.5.0 的 F3 目标 preset、0.4.2 的自动重试、0.4.1 的 F2 与 0.4.0 的 F1+F0 见 CHANGELOG）；路由 `POST /dsh-handover/generate`（可选 `windowTurns` 覆盖单次折叠窗口，成功响应 `{ ok, prompt, missing, model, stats, draft }`，`?save=1` 保存、`?describe=1` 读配置值）与 `GET /dsh-handover/presets`（只读显示元数据 `{ ok, presets }`）；`describe()` 在 0.3.x 直返 `SettingsDescriptor[]`，Host 兼容旧形状。
- 安装运行版本 **DSH `0.3.0-rc.4`**（2026-12-19 升级）；DESIGN §5.1 仍是 2026-12-17 按 rc.3 的七项重核结论（settings/configForms/槽位/草稿/retain/readSession/llm 全过；`source:'handover'` 与 `facets` 在 rc.3 类型上不合法但运行时不校验）；v0.4.2 的 `ctx.llm.providerRetryPolicy` 与 `dsh-llm-retry` recover/退避规则按安装的 rc.4 包源核对（未在 rc.4 上做真实 429 的 E2E）。
- 真机验收：F0 已于 2026-12-17 通过——配置区改值保存落盘（`cordis.patch.yml` `windowTurns: 12`）、已结束回合点「交接」→ 选轮数 → 新会话输入框出现六段式任务书且未自动发送、原会话日志未改动；首次失败的 `llm-failed` 已查明为上游 429 限流。F1（预览层）真机验收同日通过（Ctrl+R 载入新 client 后）：点「交接」→ 选 1 轮 → 生成成功停在可编辑预览层，在 textarea 末尾追加 ` XYZZY-3` 后点「写入新会话」→ 新会话输入框草稿为编辑后文本（含 ` XYZZY-3`，未被旧草稿顶掉）、未自动发送。验收中抓到并修掉一个真 bug：先 `release()` 再 `openSession()` 会把 scope retire 掉，新 shell 从 localStorage 旧草稿种子重建、刚写的文本丢失（见硬契约 9/10 与 DESIGN §10.2/§16）——现已改成先 `openSession` 再 `release()`。真机期间上游 429 多次（表现为「生成失败：模型调用失败」），重试/选小轮数才成功，不是契约问题。
- F2 缺口提示（v0.4.1，2026-12-18）：预览层 `previewMissing` 块改用标黄样式（warning 底色 + 边框）；`briefGaps(text)` 按六段模板实时自检当前编辑文本（整段缺失 / 无正文 / 仅「（未提及）」→ `data-dsh-handover-gaps="true"` 标黄列名并提示写入后不会补齐；齐全 → `data-dsh-handover-gaps="none"` 显示通过；空正文不渲染）。只提示不阻断、不改写入文本；无新增配置键、无协议变更；只改 `client.js`（刷新页面生效）；84 例全绿。
- 自动重试（v0.4.2，2026-12-19）：Host `generate` 读 `ctx.llm.providerRetryPolicy(provider)` 并按与 `dsh-llm-retry` 相同的 normal/always 规则重试抛错与 `error`/`aborted` finish（退避 500 ms 起、封顶 10 s、抖动 0.1 是 DSH 默认 normal 值；`always` 不看 code/次数；`providerRetryAfterMs` 不超过 `maxDelayMs` 时采用），每次 attempt 重置输出文本，`timeoutMs` 覆盖全部尝试与退避，失败不缓存；无该 API 或读取抛错时退回单次尝试。只改 `index.js`、新增 `lib/retry.mjs` 与测试；`client.js` 未改（无需刷新页面，重载 Host 插件或重启 DSH 后生效）；无新增配置键/请求/响应字段；100 例全绿，尚未在真实 provider 429 上做真机验收。
- F3 目标 preset（v0.5.0，2026-12-22）：Host 新增 `GET /dsh-handover/presets`，`ctx.inject` 追加 `agentPresets`，调用 `agentPresets.list()` 白名单返回 `id/name/description/order/broken`；非 GET 405，服务缺失/抛错/非数组 503 `presets-unavailable`。Client 弹窗打开时加载列表，默认不指定；按 `order` 升序，`broken` 项置灰并显示原因，加载失败/空列表不阻断确认、失败可重试、请求序号守卫迟到响应。选中项只存入预览状态，不进 generate 请求体/缓存键；只有确认「写入新会话」时才以 `connectWorkspace(wsId, { agentPreset })` 传参，不选仍调用单参数 `connectWorkspace(wsId)`。`connectWorkspace` 契约已核对：复用未列/相同 preset 的 blank，并按请求 preset 复用或新建。无新增配置键/依赖；106 例全绿；**F3 已由用户于 2026-12-22 真机验收通过**。
- F4 跨 workspace（v0.5.1，2026-12-22）：弹窗新增「目标 workspace」下拉，选项来自 `useWorkspaces` 标准 props 返回的全部 workspace（不用 `sessionIds` 过滤；其它 workspace 的 `sessionIds` 可能为空），默认按 `sessionIds.includes(sessionId)` 选当前所属；缺失时显示禁用占位项，仍可手选其它 workspace。`default-workspace` 哨兵标题显示为本地化的「默认工作区」，无标题退回路径 basename。选中的 `workspaceId` 只存在预览状态 `preview.workspaceId`，不进 generate 请求/缓存键；预览显示目标 workspace；确认写入时按当前列表重新解析目标（选过的目标被移除 → `errorNoTargetWorkspace`，不调用 `connectWorkspace`、不写草稿、不改投），再 `connectWorkspace(目标 wsId, { agentPreset }?)`（preset 可同传）。取消/关闭丢弃选择，重开回到当前 workspace。只改 `client.js`；无新增配置键/依赖；111 例全绿；**F4 已由用户于 2026-12-22 真机验收通过**（刷新页面 Ctrl+R 即可生效）。
- 配置 7 键默认值：`windowTurns=12`(1–100，弹窗默认值)、`maxDigestChars=30000`(1000–200000)、`maxOutputTokens=8192`(256–200000)、`timeoutMs=90000`(1000–600000)、`maxBodyBytes=65536`(1024–1048576)、`draftMode='append'`、`language='auto'`。
- 常量：成功缓存 5 min / 50 条；读体等待 10 s（save 路由 256 KiB）；模型消息截断 300 字符；未激活告警 5 s；`sessionId` ≤ 200；客户端请求超时 120 s；`retain` 超时 15 s；输出 < 40 字符视为空；弹窗轮数范围 1–100。
- 测试 111 例 / 9 文件（`client` 16、`config` 4、`digest` 12、`host-route` 45、`locale` 4、`prompt` 4、`retry` 8、`route` 8、`schema` 10；含 `describe` 旧形状兼容 1 例；v0.5.0 新增 `host-route` 4 例与 `client` 2 例；v0.5.1 新增 `client` 5 例）。
- 依赖：`@deepseek-ai/schemastery` 精确 `3.20.0`；`engines.dsh = ">=0.3.0-rc.3 <0.4.0"`；v0.5.0 / v0.5.1 未新增依赖。Host 依赖的四个服务是 `webServer`、`sessionQuery`、`llm`、`agentPresets`；缺任一个时 `ctx.inject` 不回调，插件不激活。
- 已知限制：只接已结束回合；目标 preset 与目标 workspace 只影响新建/复用的新会话，不改变原会话，也不自动继承原会话 preset（必须显式选择）；不读磁盘文件；不自动发送；`connectWorkspace` 复用失败会留一个空 blank，需用户手动删；自动重试依赖 Host 的 `ctx.llm.providerRetryPolicy`，旧运行时退回单次尝试。
- 仓库目录 `D:\workspace\dsh-plugins\dsh-handover`，包名同名，profile 里是 `link:` 指向这个目录。
