# dsh-handover

[![npm version](https://img.shields.io/npm/v/dsh-handover?color=cb3837&logo=npm&logoColor=white)](https://www.npmjs.com/package/dsh-handover)
[![npm downloads](https://img.shields.io/npm/dm/dsh-handover?color=cb3837&logo=npm&logoColor=white)](https://www.npmjs.com/package/dsh-handover)
[![dsh](https://img.shields.io/badge/dsh-0.3.0--rc.3%20~%200.3.x-4D6BFE)](#安装)
[![dshfind](https://dshfind.com/api/badge/ruochen361/dsh-handover?lang=zh)](https://dshfind.com/zh/plugins/ruochen361/dsh-handover?ref=badge)
[![License: MIT](https://img.shields.io/badge/license-MIT-yellow.svg)](LICENSE)

![一轮对话结束后点「交接」，任务书先出现在可编辑预览层，确认后以草稿形式开在新会话，不自动发送](docs/preview.svg)

**把一轮对话压成一份自包含的任务书：先预览、可编辑，确认后再在新会话里以草稿形式开出。**

一轮结束后，点输入框上方的「交接」：先在弹出的选择器里选交接最近几轮（留空则用插件设置里的默认值），当前模型再把这几轮折叠成一份六段式任务书——目标、已完成、未完成、关键文件与位置、约束与偏好、验收标准——**先放进一个可编辑的预览层**。你在预览里检查、修改、复制，确认「写入新会话」之后才写进新会话的**输入框草稿**并跳过去。你可以继续编辑、换模型，再决定发不发。

## 特性

- **先选范围**：交接前弹出轮数选择器，预设常用轮数，也可填 1–100；默认值仍由插件设置控制。
- **先审后落**：生成结果先进预览层——任务书可编辑、可复制，标出模型名、素材统计、素材未提及的段落（已补「（未提及）」），并提醒本次调用已计费。编辑时按当前文本做**写入前自检**：整段被删、没有正文或仍是「（未提及）」都会标黄列出段名（只提示，不阻止你把任务书写完）；六段齐全才显示通过。取消预览不建会话、不产生空白会话；内容删空时不能写入；「写入新会话」写的是你编辑后的原文。
- **一份任务书，不是一整段历史**：新会话没有上下文负担，成本和干扰都随任务书走。
- **只写草稿**：预览确认前不建会话；写入的是新会话草稿，不自动发送、不动原会话。
- **可换模型**：新会话按默认 preset 开，模型随便挑。
- **失败可见**：按钮直接显示原因，支持点击重试。

## 安装

```bash
dsh plugin --profile web add dsh-handover
```

装好后重启 DSH，或在插件页确认 `dsh-handover` 已启用。要求 DSH `>=0.3.0-rc.3 <0.4.0`（`engines.dsh`；rc.1/rc.2 请先升级 DSH）；0.2.x 请用插件 v0.3.0。插件依赖 `@deepseek-ai/schemastery`（精确锁 `3.20.0`；0.3.0-rc.3 运行时自带 `3.20.1`，插件走自己的 `3.20.0` 副本，可正常工作）：从 npm 安装时随插件装好；本地 `link:` 开发需在插件目录装好依赖（仓库用 hoisted 布局，见 `pnpm-workspace.yaml`），否则 Host 启动会报找不到依赖。

升级插件后：`index.js` 的改动要重启 DSH；只改 `client.js` 时刷新页面（Ctrl+R）即可生效。

## 使用

1. 正常对话，等某一轮结束。
2. 点输入框上方的「交接」，在弹窗里选择交接最近几轮：可直接点预设，也可输入 1–100；留空表示使用插件设置里的默认轮数。**取消**或 Esc 关闭弹窗，不会调用模型。
3. 点「开始交接」，按钮显示「生成中 · Ns」，成功后**进入预览层**：任务书可编辑，带模型名、素材统计、缺段标黄、写入前自检与计费提示，可「复制」或「取消」。
4. 在预览里检查、修改；点「写入新会话」（或 Ctrl+Enter）才建会话、写草稿并跳过去。**取消**、Esc 或点遮罩只关预览，不建会话。
5. 在新会话里继续检查、修改任务书；想换模型就换；回车发送，或直接丢弃。

交接成功后，「已交接」的本页记忆会保留：跳去新会话再回到原会话，那一轮的按钮仍显示「已交接」；再点一次会重新生成（命中 Host 5 分钟缓存，不重复烧 token）。刷新页面后复位。生成中关掉页面会中止 Host 侧调用；同一会话的并发请求返回「生成已取消」，不会一直转圈。

## 配置

v0.2 起 `index.js` 导出 `Config`（schemastery schema），由 Cordis 在激活时校验并补默认值。7 个字段都标了 `.volatile()`：DSH 的 settings 服务只列出含 volatile 字段的 schema，否则整个 namespace 会被静默跳过。

这版 DSH 的插件页**不会**自动把 Host 的 schema 画成表单：bundle 详情页只渲染插件自己通过 `plugins.bundle.config` 槽注册的组件。因此配置表单由 `client.js` 自带——插件管理 → `dsh-handover` → 配置区，7 个字段的默认值、范围、说明与 schema 同源，保存由组件 POST 到插件自己的 `?save=1` 路由，Host 端调 `settings.mutate`（带 revision 的原子写入）再把新值原样回传——桌面端这条 settings RPC 的响应回不到插件组件里，直连页面 `mutate` 会一直卡在“保存中”。保存后新值由 loader 原地写进运行中插件的配置引用并**立即生效**，下一次生成就用新值，不需要重启或重载插件。原有 `cordis.patch.yml` 的 `config:` 写法仍然有效，表单与 YAML 改的是同一份配置。

| 键 | 默认 | 范围 | 说明 |
|---|---|---|---|
| `windowTurns` | `12` | 1–100 | 弹窗默认折叠的完整轮次数；弹窗里可临时改，留空即用此值 |
| `maxDigestChars` | `30000` | 1000–200000 | 素材文本字符预算 |
| `maxOutputTokens` | `8192` | 256–200000 | 任务书输出上限（含推理 token） |
| `timeoutMs` | `90000` | 1000–600000 | 单次生成墙钟上限；客户端另有 120 s 兜底 |
| `maxBodyBytes` | `65536` | 1024–1048576 | 请求体上限 |
| `draftMode` | `append` | `append` / `replace` / `keep` | 目标草稿已存在时：追加 / 替换 / 保留并停在原会话 |
| `language` | `auto` | `auto` / `zh` / `en` | 任务书语言；`auto` 跟随对话 |

校验是严格的：越界、小数、未知枚举值会在激活时报错并指出字段（如 `$.windowTurns expected number >= 1 but got 0`），不再静默回退默认值。字段缺省或显式写 `null` 时按该字段默认值处理（与表单清空一致）。未知键会被保留但不参与校验，也不影响运行。运行时在每次请求开始时再走一遍 `resolveConfig`，把 volatile 引用解包成普通值快照——因此保存只影响之后的请求，正在跑的那次生成仍用它开始时的配置。

## 隐私与成本

- 只读已落盘的事件；素材不落盘、不打日志、不发第三方，只发给当前会话所用的模型路由。
- 每次**确认交接**是一次独立 LLM 调用（≈ 一次长回复）；只打开或取消弹窗不产生调用。生成后取消预览**不退回**已经发生的调用（预览层写明）；命中 Host 5 分钟缓存的再次预览不重复计费。
