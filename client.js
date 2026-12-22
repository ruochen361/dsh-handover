// dsh-handover · 客户端半边（M1 交付）
//
// 职责：在回合尾部挂一个「交接」按钮——把本轮及之前的对话折叠成任务书，
// 开一个新的空白会话并把任务书写进输入框。
//
// 约束（见 docs/DESIGN.md §10）：不操作 DOM、不改会话日志、不引第三方依赖、
// 不 import @deepseek-ai/*。除 React 外只用浏览器原生 API。

window.__ModuleLoader__.load({
  id: 'dsh-handover',
  factory(require) {
    const React = require('react')
    const { useEffect, useRef, useState } = React

    const NS = 'dsh-handover'
    const ENDPOINT = '/dsh-handover/generate'
    const PRESETS_ENDPOINT = '/dsh-handover/presets'
    // Writes go through the plugin's own route: the settings RPC reply is lost on
    // the way back to this component on the desktop build, which leaves the form
    // spinning forever. The route runs the same `settings.mutate` host-side.
    const SAVE_ENDPOINT = '/dsh-handover/generate?save=1'
    const CLIENT_TIMEOUT_MS = 120 * 1000
    const RETAIN_TIMEOUT_MS = 15 * 1000
    const DONE_RESET_MS = 2 * 1000
    // Must match LIMITS.windowTurns in lib/config.mjs; the Host rejects anything else.
    const MIN_TURNS = 1
    const MAX_TURNS = 100
    // Must match BRIEF_HEADINGS in lib/prompt.mjs; used by the preview's gap self-check.
    const BRIEF_SECTIONS = ['目标', '已完成', '未完成', '关键文件与位置', '约束与偏好', '验收标准']
    // Host-side sentinel title for the automatic first-use workspace; shown localized.
    const DEFAULT_WORKSPACE_TITLE = 'default-workspace'
    const PICK_TITLE_ID = 'dsh-handover-pick-title'
    const PREVIEW_TITLE_ID = 'dsh-handover-preview-title'

    const ZH = {
      action: '交接',
      title: '选择交接轮数，把这段对话折叠成任务书，在新会话里继续',
      pickTitle: '交接几轮对话？',
      pickIntro: '按完整回合向前折叠；留空则使用插件设置中的折叠回合数。',
      pickLabel: '回合数',
      pickPlaceholder: '默认',
      pickHint: '当前已有 {available} 个完整回合；输入的轮数超过实际可用时按实际折叠（范围 1–100）。',
      pickHintCapped: '当前已有 {available} 个完整回合；单次最多折叠 {max} 轮。',
      pickInvalid: '请输入 1–100 之间的整数',
      pickAll: '全部',
      pickAllCapped: '最近 {max} 轮',
      pickDefault: '跟随设置',
      pickCancel: '取消',
      pickConfirm: '开始交接',
      pickPresetLabel: '目标 preset',
      pickPresetDefault: '默认（不指定）',
      pickPresetHint: '不选时沿用现有行为；选中的 preset 只用于这次新建的会话。',
      pickPresetsLoading: '正在加载 preset…',
      pickPresetsEmpty: '没有可选 preset，将沿用当前行为。',
      pickPresetsFailed: 'preset 列表加载失败，仍可按默认行为继续。',
      pickPresetsRetry: '重试',
      pickPresetBroken: '{name}（不可用）',
      pickWorkspaceLabel: '目标 workspace',
      pickWorkspaceHint: '默认是当前会话所在的 workspace；选别的会在那里新建或复用空白会话，写入后跳过去。',
      pickWorkspaceDefault: '默认工作区',
      pickWorkspaceMissing: '未找到当前会话的 workspace',
      previewTitle: '预览任务书',
      previewIntro: '模型生成的任务书如下，可以直接修改。确认后写进新会话的输入框草稿，不会自动发送。',
      previewModel: '模型：{name}',
      previewTarget: '目标 workspace：{name}',
      previewStats: '素材 {turns} 个回合 · 用时 {seconds}s',
      previewMissing: '素材未提及：{sections}（生成时已按模板补「（未提及）」，可在上面直接改写）',
      previewGaps: '写入前自检：{sections} 还没有正文（段落被删掉，或仍是「（未提及）」）——写入新会话后不会自动补齐。',
      previewGapsOk: '六段齐全，可以写入新会话。',
      previewCost: '本次模型调用已计费；取消预览不会退回。',
      previewCopy: '复制',
      previewCopied: '已复制',
      previewCopyFailed: '复制失败，请手动全选复制',
      previewWrite: '写入新会话',
      previewWriting: '写入中…',
      previewing: '预览中',
      previewEmpty: '内容为空，无法写入',
      loading: '生成中',
      done: '已交接',
      kept: '已有草稿，任务书未写入',
      keptHint: '——清空输入框或改用 append 后再试',
      error: '生成失败',
      retry: '点击重试',
      errorSep: '：',
      retrySuffix: '（点击重试）',
      retryHint: '，点击重试',
      errorNoWorkspace: '找不到这个会话所属的工作区',
      errorNoTargetWorkspace: '找不到目标 workspace，它可能已被移除',
      errorDraftBlocked: '新会话的输入框当前不可写入',
      errorNotRetained: '新会话没能打开',
      errorOpenTimeout: '新会话打开超时',
      errorCancelled: '生成已取消',
      errorTimeout: '生成超时',
      errorBusy: '上一次交接还没完成',
      errorAuth: '登录已过期，请刷新页面',
      errorBadRequest: '请求参数有误',
      errorSessionNotFound: '会话不存在或已归档',
      errorEmptyRange: '这段对话还没有可以交接的内容',
      errorNoModel: '找不到可用模型',
      errorLlmFailed: '模型调用失败',
      errorEmptyOutput: '模型没有返回可用内容',
      errorOutputTruncated: '任务书被输出上限截断，可调大 maxOutputTokens 后重试',
      errorServer: 'Host 内部错误',
      errorTooLarge: '请求过大',
      errorNetwork: '连不上 Host',
      cfgTitle: '交接设置',
      cfgIntro: '保存后下一次生成立即生效，无需重启插件。',
      cfgUnavailable: '当前没有可编辑的配置',
      cfgLoading: '配置加载中',
      cfgReadOnly: '当前部署的配置不能在这里修改',
      cfgSave: '保存',
      cfgSaving: '保存中…',
      cfgSaved: '已保存',
  cfgTimeout: '保存超时：Host 在 30 秒内没有响应。请重启 DSH 后再试。',
      cfgFailed: '保存失败，请检查后重试',
      cfgInvalid: '有字段不合法',
      cfgWindowTurns: '默认折叠回合数',
      cfgWindowTurnsHint: '点击交接时的默认轮数（1–100），弹窗里可临时改',
      cfgMaxDigestChars: '素材字符上限',
      cfgMaxDigestCharsHint: '拼给模型的素材文本预算（1000–200000）',
      cfgMaxOutputTokens: '输出 token 上限',
      cfgMaxOutputTokensHint: '任务书输出上限，含推理 token（256–200000）',
      cfgTimeoutMs: '生成超时（ms）',
      cfgTimeoutMsHint: '单次生成的墙钟上限（1000–600000）',
      cfgMaxBodyBytes: '请求体上限（字节）',
      cfgMaxBodyBytesHint: '生成接口接受的 body 大小（1024–1048576）',
      cfgDraftMode: '草稿冲突处理',
      cfgDraftModeHint: '新会话已有草稿时：append 追加、replace 替换、keep 保留并停下',
      cfgLanguage: '任务书语言',
      cfgLanguageHint: 'auto 跟随对话，或强制 zh / en',
    }

    const EN = {
      action: 'Hand over',
      title: 'Choose how many turns to fold into a task brief in a new session',
      pickTitle: 'How many turns should be handed over?',
      pickIntro: 'Complete turns are folded backwards. Leave the field empty to use the turn count from the plugin settings.',
      pickLabel: 'Turns',
      pickPlaceholder: 'Default',
      pickHint: 'This session has {available} complete turns; values above the actual count fold whatever is available (range 1–100).',
      pickHintCapped: 'This session has {available} complete turns; at most {max} can be folded at once.',
      pickInvalid: 'Enter a whole number from 1 to 100',
      pickAll: 'All',
      pickAllCapped: 'Latest {max} turns',
      pickDefault: 'Use setting',
      pickCancel: 'Cancel',
      pickConfirm: 'Start handover',
      pickPresetLabel: 'Target preset',
      pickPresetDefault: 'Default (unspecified)',
      pickPresetHint: 'Leave unspecified for the existing behavior; the chosen preset only applies to the session created now.',
      pickPresetsLoading: 'Loading presets…',
      pickPresetsEmpty: 'No presets are available; the current behavior will be used.',
      pickPresetsFailed: 'Could not load presets; you can still continue with the default behavior.',
      pickPresetsRetry: 'Retry',
      pickPresetBroken: '{name} (unavailable)',
      pickWorkspaceLabel: 'Target workspace',
      pickWorkspaceHint: 'Defaults to this session\'s workspace. Another choice creates or reuses a blank session there and switches to it after writing.',
      pickWorkspaceDefault: 'Default workspace',
      pickWorkspaceMissing: 'This session\'s workspace was not found',
      previewTitle: 'Preview the brief',
      previewIntro: 'This is the model\'s brief — edit it freely. Confirming writes it into a new session\'s input draft; nothing is sent automatically.',
      previewModel: 'Model: {name}',
      previewTarget: 'Target workspace: {name}',
      previewStats: '{turns} source turns · {seconds}s',
      previewMissing: 'Not covered by the source: {sections} (generated as "not mentioned" placeholders; edit them above if you can fill the gap)',
      previewGaps: 'Pre-write check: {sections} still have no content (section removed, or left as "not mentioned") — writing the draft will not fill them in.',
      previewGapsOk: 'All six sections have content — ready to write.',
      previewCost: 'The model call has already been billed; cancelling the preview does not refund it.',
      previewCopy: 'Copy',
      previewCopied: 'Copied',
      previewCopyFailed: 'Copy failed — select the text and copy it manually',
      previewWrite: 'Write to new session',
      previewWriting: 'Writing…',
      previewing: 'Previewing',
      previewEmpty: 'The brief is empty; nothing to write',
      loading: 'Generating',
      done: 'Handed over',
      kept: 'A draft already exists; brief not written',
      keptHint: '. Clear the draft first, or use draftMode: append',
      error: 'Handover failed',
      retry: 'retry',
      errorSep: ': ',
      retrySuffix: ' (retry)',
      retryHint: ' — click to retry',
      errorNoWorkspace: 'No workspace found for this session',
      errorNoTargetWorkspace: 'The target workspace is no longer available',
      errorDraftBlocked: 'The new session input is not writable right now',
      errorNotRetained: 'The new session could not be opened',
      errorOpenTimeout: 'Timed out opening the new session',
      errorCancelled: 'Generation was cancelled',
      errorTimeout: 'Timed out',
      errorBusy: 'A previous handover is still running',
      errorAuth: 'Signed out; refresh the page',
      errorBadRequest: 'Bad request',
      errorSessionNotFound: 'Session not found or archived',
      errorEmptyRange: 'Nothing to hand over yet',
      errorNoModel: 'No model available',
      errorLlmFailed: 'The model call failed',
      errorEmptyOutput: 'The model returned no usable text',
      errorOutputTruncated: 'The brief hit the output cap; raise maxOutputTokens',
      errorServer: 'Internal host error',
      errorTooLarge: 'Request too large',
      errorNetwork: 'Host unreachable',
      cfgTitle: 'Handover settings',
      cfgIntro: 'Saved values apply to the next generation; no restart needed.',
      cfgUnavailable: 'No editable configuration here',
      cfgLoading: 'Loading configuration',
      cfgReadOnly: 'This deployment stores configuration read-only',
      cfgSave: 'Save',
      cfgSaving: 'Saving…',
      cfgSaved: 'Saved',
  cfgTimeout: 'Save timed out: the Host did not answer within 30 seconds. Restart DSH and try again.',
      cfgFailed: 'Save failed; check the values and try again',
      cfgInvalid: 'Some fields are invalid',
      cfgWindowTurns: 'Default turns to fold',
      cfgWindowTurnsHint: 'Default for the handover dialog (1–100); you can change it per handover',
      cfgMaxDigestChars: 'Digest character cap',
      cfgMaxDigestCharsHint: 'Text budget for the digest (1000–200000)',
      cfgMaxOutputTokens: 'Output token cap',
      cfgMaxOutputTokensHint: 'Brief output cap, reasoning included (256–200000)',
      cfgTimeoutMs: 'Generation timeout (ms)',
      cfgTimeoutMsHint: 'Wall-clock limit per generation (1000–600000)',
      cfgMaxBodyBytes: 'Request body cap (bytes)',
      cfgMaxBodyBytesHint: 'Accepted body size (1024–1048576)',
      cfgDraftMode: 'Draft conflict',
      cfgDraftModeHint: 'When the new session already has a draft: append, replace, or keep',
      cfgLanguage: 'Brief language',
      cfgLanguageHint: 'auto follows the conversation, or force zh / en',
    }

    /** 服务端 code → 文案 key；未知 code 落到按状态码猜。 */
    const CODE_KEYS = {
      'bad-request': 'errorBadRequest',
      'invalid-json': 'errorBadRequest',
      'body-too-large': 'errorTooLarge',
      'empty-range': 'errorEmptyRange',
      'session-not-found': 'errorSessionNotFound',
      'no-model': 'errorNoModel',
      busy: 'errorBusy',
      'llm-failed': 'errorLlmFailed',
      'empty-output': 'errorEmptyOutput',
      'output-truncated': 'errorOutputTruncated',
      cancelled: 'errorCancelled',
      timeout: 'errorTimeout',
    }

    const STATUS_KEYS = {
      400: 'errorBadRequest',
      401: 'errorAuth',
      403: 'errorAuth',
      404: 'errorSessionNotFound',
      413: 'errorTooLarge',
      422: 'errorNoModel',
      429: 'errorBusy',
      500: 'errorServer',
      502: 'errorLlmFailed',
      504: 'errorTimeout',
    }

    // ------------------------------------------------------------------
    // 插件级句柄：apply 时注入；组件通过它拿服务与文案
    // ------------------------------------------------------------------

    const host = {
      ctx: null,
      t: (key) => key,
    }

    /** 文案取值带兜底：locale 缺 key 时退回 key 本身，不让按钮变成空白。 */
    function text(key) {
      try {
        const value = host.t(key)
        return typeof value === 'string' && value.length > 0 ? value : key
      } catch {
        return key
      }
    }

    function failure(key) {
      const error = new Error(key)
      error.code = key
      throw error
    }

    function timeoutSignal(ms) {
      if (typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function') {
        return AbortSignal.timeout(ms)
      }
      const controller = new AbortController()
      setTimeout(() => controller.abort(), ms)
      return controller.signal
    }

    /**
     * Parse the picker's text into an optional override.
     * Empty input means "use the configured windowTurns"; anything else must be
     * an integer within the range the Host accepts.
     * @returns {{ok: true, turns: number | undefined} | {ok: false}}
     */
    function parseTurns(raw) {
      const value = String(raw ?? '').trim()
      if (value === '') return { ok: true, turns: undefined }
      if (!/^\d+$/.test(value)) return { ok: false }
      const turns = Number(value)
      if (!Number.isInteger(turns) || turns < MIN_TURNS || turns > MAX_TURNS) return { ok: false }
      return { ok: true, turns }
    }

    /** Validate the Host roster and keep only fields the picker can render. */
    function sanitizePresetRoster(payload) {
      if (payload?.ok !== true || !Array.isArray(payload.presets)) return null
      const roster = []
      const seen = new Set()
      for (const value of payload.presets) {
        if (value === null || typeof value !== 'object' || Array.isArray(value)) continue
        if (typeof value.id !== 'string' || value.id.trim() === '' || seen.has(value.id)) continue
        seen.add(value.id)
        const preset = { id: value.id }
        if (typeof value.name === 'string' && value.name.trim() !== '') preset.name = value.name
        if (typeof value.description === 'string' && value.description.trim() !== '') preset.description = value.description
        if (typeof value.order === 'number' && Number.isFinite(value.order)) preset.order = value.order
        if (typeof value.broken === 'string' && value.broken !== '') preset.broken = value.broken
        roster.push(preset)
      }
      return roster
    }

    /**
     * 按六段模板自检当前正文：整段缺失、没有正文、或只剩「（未提及）」占位的小节都算缺口。
     * 只用于预览层的「写入前自检」提示；写入草稿的仍是编辑后原文，不补段。
     * @param {string} text - 预览里当前的正文。
     * @returns {string[]} 有缺口的小节名（不带 `## `，按模板顺序）。
     */
    function briefGaps(text) {
      const lines = (typeof text === 'string' ? text : '').split(/\r?\n/)
      const gaps = []
      for (const name of BRIEF_SECTIONS) {
        const index = lines.findIndex((line) => line.trim() === `## ${name}`)
        if (index === -1) {
          gaps.push(name)
          continue
        }
        let body = ''
        for (let i = index + 1; i < lines.length; i += 1) {
          if (/^##\s/.test(lines[i].trim())) break
          body += `${lines[i]}\n`
        }
        const trimmed = body.trim()
        if (trimmed === '' || trimmed === '（未提及）') gaps.push(name)
      }
      return gaps
    }

    /** SnapshotSelectorHook 必须传选择器；模块级稳定引用避免每次渲染换函数。 */
    const identitySelector = (value) => value

    function workspaceList(snapshot) {
      if (Array.isArray(snapshot)) return snapshot
      if (Array.isArray(snapshot?.items)) return snapshot.items
      return []
    }

    /** Label for a workspace option: stored title, localized default title, or the path basename. */
    function workspaceName(workspace) {
      const title = typeof workspace?.title === 'string' ? workspace.title.trim() : ''
      if (title !== '' && title !== DEFAULT_WORKSPACE_TITLE) return title
      if (title === DEFAULT_WORKSPACE_TITLE) return text('pickWorkspaceDefault')
      const path = typeof workspace?.path === 'string' ? workspace.path.trim() : ''
      const base = path.split(/[\\/]/).filter(Boolean).pop() ?? ''
      return base || path || String(workspace?.workspaceId ?? '')
    }

    // ------------------------------------------------------------------
    // 插件页配置表单
    //
    // 这版 DSH 的插件页不会自动把 Host 的 Config schema 画成表单：bundle 页只画
    // 通过 `plugins.bundle.config` 槽注册进来的组件，表单控件和保存动作都由插件
    // 自己提供（页面把 `form.state` / `form.mutate` 当 props 传进来）。
    // 保存走 volatile 字段，Host 会把新值写进运行中插件的 config 引用，不重启。
    // ------------------------------------------------------------------

    const CONFIG_FIELDS = [
      { key: 'windowTurns', kind: 'number', min: 1, max: 100, step: 1 },
      { key: 'maxDigestChars', kind: 'number', min: 1000, max: 200000, step: 1 },
      { key: 'maxOutputTokens', kind: 'number', min: 256, max: 200000, step: 1 },
      { key: 'timeoutMs', kind: 'number', min: 1000, max: 600000, step: 1 },
      { key: 'maxBodyBytes', kind: 'number', min: 1024, max: 1048576, step: 1 },
      { key: 'draftMode', kind: 'select', options: ['append', 'replace', 'keep'] },
      { key: 'language', kind: 'select', options: ['auto', 'zh', 'en'] },
    ]

    const cfgLabelStyle = { fontSize: 13, color: 'var(--dsw-alias-label-primary, #1f2329)' }
    const cfgHintStyle = { fontSize: 12, color: 'var(--dsw-alias-label-tertiary, #8a8f99)', marginTop: 2 }
    const cfgInputStyle = {
      width: '100%',
      maxWidth: 320,
      boxSizing: 'border-box',
      fontSize: 13,
      lineHeight: '20px',
      padding: '4px 8px',
      borderRadius: 6,
      border: '1px solid var(--dsw-alias-border-secondary, #d0d5dd)',
      background: 'var(--dsw-alias-bg-primary, #fff)',
      color: 'var(--dsw-alias-label-primary, #1f2329)',
    }
    const cfgRowStyle = { display: 'flex', flexDirection: 'column', gap: 4, marginBottom: 12 }
    const cfgNoteStyle = { fontSize: 12, color: 'var(--dsw-alias-label-secondary, #6b6b6b)' }
    // 缺口提示统一标黄：底色 + 边框 + warning 字色。
    const previewGapStyle = {
      marginTop: 8,
      padding: '6px 8px',
      borderRadius: 6,
      fontSize: 12,
      lineHeight: '18px',
      color: 'var(--dsw-alias-label-warning, #b45309)',
      background: 'rgba(245, 158, 11, 0.12)',
      border: '1px solid rgba(245, 158, 11, 0.35)',
    }

    // 弹窗用 fixed 覆盖层，不受回合尾部行内布局与换行影响。
    const pickOverlayStyle = {
      position: 'fixed',
      inset: 0,
      zIndex: 1000,
      display: 'flex',
      alignItems: 'center',
      justifyContent: 'center',
      padding: 16,
      background: 'rgba(15, 23, 42, 0.35)',
    }
    const pickPanelStyle = {
      width: 'min(420px, 100%)',
      boxSizing: 'border-box',
      padding: '16px 18px',
      borderRadius: 10,
      border: '1px solid var(--dsw-alias-border-secondary, #d0d5dd)',
      background: 'var(--dsw-alias-bg-primary, #fff)',
      color: 'var(--dsw-alias-label-primary, #1f2329)',
      boxShadow: '0 12px 40px rgba(15, 23, 42, 0.24)',
    }
    const pickCancelStyle = {
      fontSize: 13,
      lineHeight: '24px',
      padding: '2px 14px',
      borderRadius: 6,
      border: '1px solid var(--dsw-alias-border-secondary, #d0d5dd)',
      background: 'transparent',
      color: 'inherit',
      cursor: 'pointer',
    }
    const pickConfirmStyle = {
      ...pickCancelStyle,
      border: 'none',
      background: 'var(--dsw-alias-label-primary, #1f2329)',
      color: 'var(--dsw-alias-bg-primary, #fff)',
    }

    function pickChipStyle(active) {
      return {
        fontSize: 12,
        lineHeight: '20px',
        padding: '2px 10px',
        borderRadius: 999,
        border: `1px solid ${active ? 'var(--dsw-alias-label-primary, #1f2329)' : 'var(--dsw-alias-border-secondary, #d0d5dd)'}`,
        background: active ? 'var(--dsw-alias-bg-secondary, #f5f6f8)' : 'transparent',
        color: 'inherit',
        cursor: 'pointer',
      }
    }

    // 预览层：同一套遮罩/面板底色，但更宽、可滚动，正文是可编辑的纯文本。
    const previewOverlayStyle = { ...pickOverlayStyle }
    const previewPanelStyle = {
      ...pickPanelStyle,
      width: 'min(760px, 100%)',
      maxHeight: '88vh',
      display: 'flex',
      flexDirection: 'column',
      boxSizing: 'border-box',
    }
    const previewEditorStyle = {
      width: '100%',
      boxSizing: 'border-box',
      minHeight: 'min(44vh, 420px)',
      maxHeight: '52vh',
      resize: 'vertical',
      padding: '10px 12px',
      fontSize: 13,
      lineHeight: '20px',
      fontFamily: 'inherit',
      color: 'var(--dsw-alias-label-primary, #1f2329)',
      background: 'var(--dsw-alias-bg-primary, #fff)',
      border: '1px solid var(--dsw-alias-border-secondary, #d0d5dd)',
      borderRadius: 8,
      outline: 'none',
      whiteSpace: 'pre-wrap',
    }

    function cfgMessage(key) {
      return React.createElement('div', { style: cfgNoteStyle }, text(key))
    }

    function HandoverConfig(props) {
      const ownerForm = props?.form
      // bundle 页只传 `view`；配置表单由插件自己向 settings 的 configForms 服务要。
      // 用 ctx.get 读而不是 declare inject：settings client 不在时也不阻断按钮注册。
      // DSH 0.3.0-rc.1 推荐 ctx.get(name) 可选查找；reflect 作为旧壳兜底。
      const configForms = host.ctx?.get?.('configForms') ?? host.ctx?.reflect?.get?.('configForms', false)
      const controller = ownerForm === undefined && typeof configForms?.get === 'function'
        ? configForms.get(NS)
        : null
      const [, bump] = useState(0)
      const [phase, setPhase] = useState('idle')
      const [invalid, setInvalid] = useState(null)
      // The save route answers with the namespace's fresh value + revision, so the
      // form shows what the host actually stored instead of what was typed.
      const [remote, setRemote] = useState(null)

      useEffect(() => {
        if (typeof controller?.subscribe !== 'function') return undefined
        return controller.subscribe(() => bump((count) => count + 1))
      }, [controller])

      const state = ownerForm?.state ?? controller?.getSnapshot?.()
      const mutate = ownerForm?.mutate
        ?? (controller ? (ops, revision) => controller.mutate(ops, revision) : null)

      if (props?.view !== 'page') return null
      if (!state) return cfgMessage('cfgUnavailable')
      if (state.status === 'loading') return cfgMessage('cfgLoading')
      if (state.status !== 'ready') return cfgMessage('cfgUnavailable')

      const values = remote?.value ?? state.value ?? {}
      const revision = remote?.revision ?? state.revision
      const readOnly = state.writable !== true
      const busy = phase === 'saving'
      const disabled = readOnly || busy

      async function submit(event) {
        event.preventDefault()
        if (disabled) return
        const data = new FormData(event.currentTarget)
        const ops = []
        for (const field of CONFIG_FIELDS) {
          const raw = data.get(field.key)
          if (typeof raw !== 'string') continue
          if (field.kind === 'number') {
            const value = Number(raw)
            if (!Number.isInteger(value) || value < field.min || value > field.max) {
              setInvalid(field.key)
              setPhase('invalid')
              return
            }
            ops.push({ op: 'set', path: [field.key], value })
          } else {
            ops.push({ op: 'set', path: [field.key], value: raw })
          }
        }
        setInvalid(null)
        setPhase('saving')
        const abort = new AbortController()
        const timer = setTimeout(() => abort.abort(), 30_000)
        try {
          const response = await fetch(SAVE_ENDPOINT, {
            method: 'POST',
            credentials: 'same-origin',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ ops, expectedRevision: revision }),
            signal: abort.signal,
          })
          // A host without the save route falls back to the platform form.
          if (response.status === 404 && typeof mutate === 'function') {
            const accepted = await mutate(ops, revision)
            setPhase(accepted ? 'saved' : 'failed')
            return
          }
          const result = await response.json().catch(() => ({}))
          if (result?.ok === true) {
            setRemote({
              revision: typeof result.revision === 'number' ? result.revision : revision,
              value: result.value !== null && typeof result.value === 'object' ? result.value : values,
            })
            setPhase('saved')
          } else if (result?.code === 'stale-revision') {
            setPhase('invalid')
          } else {
            setPhase('failed')
          }
        } catch (error) {
          // 只有主动 abort 才是超时；Failed to fetch / 非 JSON 响应等按失败处理。
          setPhase(error?.name === 'AbortError' ? 'timeout' : 'failed')
        } finally {
          clearTimeout(timer)
        }
      }

      const rows = CONFIG_FIELDS.map((field) => {
        const value = values[field.key]
        const control = field.kind === 'select'
          ? React.createElement(
            'select',
            { name: field.key, defaultValue: value == null ? '' : String(value), disabled, style: cfgInputStyle },
            field.options.map((option) => React.createElement(
              'option',
              { key: option, value: option },
              option,
            )),
          )
          : React.createElement('input', {
            type: 'number',
            name: field.key,
            defaultValue: value == null ? '' : String(value),
            min: field.min,
            max: field.max,
            step: field.step,
            disabled,
            style: cfgInputStyle,
          })
        const bad = invalid === field.key
        return React.createElement(
          'label',
          { key: field.key, style: cfgRowStyle },
          React.createElement('span', { style: bad ? { ...cfgLabelStyle, color: 'var(--dsw-alias-label-warning, #b45309)' } : cfgLabelStyle }, text(`cfg${field.key[0].toUpperCase()}${field.key.slice(1)}`)),
          control,
          React.createElement('span', { style: cfgHintStyle }, text(`cfg${field.key[0].toUpperCase()}${field.key.slice(1)}Hint`)),
        )
      })

      const note = phase === 'saved'
        ? text('cfgSaved')
        : phase === 'failed'
          ? text('cfgFailed')
          : phase === 'timeout'
            ? text('cfgTimeout')
            : phase === 'invalid'
              ? text('cfgInvalid')
              : null

      return React.createElement(
        'form',
        { key: String(revision ?? 0), onSubmit: submit, style: { marginTop: 12 } },
        React.createElement('div', { style: { ...cfgLabelStyle, fontWeight: 600, marginBottom: 4 } }, text('cfgTitle')),
        React.createElement('div', { style: { ...cfgHintStyle, marginBottom: 12 } }, text('cfgIntro')),
        ...rows,
        React.createElement(
          'div',
          { style: { display: 'flex', alignItems: 'center', gap: 12 } },
          React.createElement(
            'button',
            { type: 'submit', disabled, style: { fontSize: 12, lineHeight: '20px', padding: '2px 12px', borderRadius: 6, border: '1px solid var(--dsw-alias-border-secondary, #d0d5dd)', background: 'var(--dsw-alias-bg-secondary, #f5f6f8)', color: 'inherit', cursor: disabled ? 'default' : 'pointer' } },
            busy ? text('cfgSaving') : text('cfgSave'),
          ),
          note === null ? null : React.createElement('span', { style: cfgNoteStyle }, note),
        ),
        readOnly ? React.createElement('div', { style: { ...cfgNoteStyle, marginTop: 8 } }, text('cfgReadOnly')) : null,
      )
    }

    // ------------------------------------------------------------------
    // 组件
    // ------------------------------------------------------------------

    // 外层只做「能不能渲染」与「hook 是否存在」的分派，自身不调 hook：
    // 有条件地调用 hook 会改变调用次数，React 会抛 #310。
    // 本次页面生命周期内已经成功交接过的 (sessionId, endSeq)：跳去新会话再回来时，
    // 原回合的按钮仍是「已交接」，而不是装作没发生过。刷新页面即清空。
    const deliveredCuts = new Set()
    // 本页最后一次明确选择的轮数；下次打开弹窗时预填，清空即回到插件设置。
    let lastChosenTurns = null

    function HandoverButton(props) {
      const turn = props?.turn
      const sessionId = props?.sessionId
      if (!turn || turn.end == null || typeof sessionId !== 'string') return null
      // §10.2：只有已关闭的回合才值得交接；运行中/中止的回合折叠出来是半成品。
      if (turn.status !== undefined && turn.status !== 'closed') return null
      if (typeof props.useWorkspaces !== 'function') {
        return React.createElement(HandoverBody, { ...props, workspaces: null })
      }
      return React.createElement(WorkspaceBridge, props)
    }

    function WorkspaceBridge(props) {
      const workspaces = props.useWorkspaces(identitySelector)
      return React.createElement(HandoverBody, { ...props, workspaces })
    }

    function HandoverBody(props) {
      const { turn, seq, sessionId } = props
      const workspaces = workspaceList(props.workspaces)
      const deliveredKey = `${sessionId}:${String(turn?.end?.seq ?? seq)}`
      const [phase, setPhase] = useState('idle')
      const [handed, setHanded] = useState(() => deliveredCuts.has(deliveredKey))
      const [reason, setReason] = useState(null)
      const [elapsed, setElapsed] = useState(0)
      const [choosing, setChoosing] = useState(false)
      const [turnsInput, setTurnsInput] = useState('')
      const [turnsInvalid, setTurnsInvalid] = useState(false)
      const [agentPresetId, setAgentPresetId] = useState('')
      const [workspaceTargetId, setWorkspaceTargetId] = useState('')
      const [presetPhase, setPresetPhase] = useState('idle')
      const [presetRoster, setPresetRoster] = useState([])
      const alive = useRef(true)
      const running = useRef(false)
      const flight = useRef(null)
      const presetRequest = useRef(0)
      const [preview, setPreview] = useState(null)
      const [copied, setCopied] = useState(null)

      // 当前回合号 = 到本回合为止的完整回合数；用于「全部」与提示文案。
      const availableTurns = Number.isInteger(turn?.turn) && turn.turn > 0 ? turn.turn : 1
      const allTurns = Math.min(availableTurns, MAX_TURNS)
      // 超过单次上限时不能再叫「全部」，否则按钮会承诺折 150 轮、实际只折 100 轮。
      const capped = availableTurns > MAX_TURNS
      const allLabel = capped
        ? text('pickAllCapped').replace('{max}', String(MAX_TURNS))
        : text('pickAll')
      const hintText = capped
        ? text('pickHintCapped')
          .replace('{available}', String(availableTurns))
          .replace('{max}', String(MAX_TURNS))
        : text('pickHint').replace('{available}', String(availableTurns))
      const orderedPresets = presetRoster.slice().sort((left, right) => {
        const leftOrder = typeof left.order === 'number' ? left.order : Number.MAX_SAFE_INTEGER
        const rightOrder = typeof right.order === 'number' ? right.order : Number.MAX_SAFE_INTEGER
        return leftOrder - rightOrder
      })
      const selectedPreset = orderedPresets.find((preset) => preset.id === agentPresetId) ?? null
      // F4：当前会话所属 workspace（按 sessionIds 判定）；目标 workspace 只在弹窗里选，
      // 其它 workspace 的 sessionIds 可能为空，所以选项列表不做任何过滤。
      const currentWorkspace = workspaces.find(
        (item) => Array.isArray(item?.sessionIds) && item.sessionIds.includes(sessionId),
      ) ?? null
      const currentWorkspaceId = typeof currentWorkspace?.workspaceId === 'string'
        ? currentWorkspace.workspaceId
        : ''
      const workspaceOptions = workspaces.filter(
        (item) => item !== null && typeof item === 'object'
          && typeof item.workspaceId === 'string' && item.workspaceId !== '',
      )
      const selectedWorkspaceId = workspaceOptions.some((item) => item.workspaceId === workspaceTargetId)
        ? workspaceTargetId
        : ''

      useEffect(() => () => {
        alive.current = false
        running.current = false
        // §10.3：卸载时取消在飞请求，别让一次已经没人看的生成继续烧 token。
        try {
          flight.current?.abort()
        } catch {
          // AbortController 不可用时不阻塞卸载
        }
      }, [])

      useEffect(() => {
        if (phase !== 'done') return undefined
        const timer = setTimeout(() => {
          if (alive.current) setPhase('idle')
        }, DONE_RESET_MS)
        return () => clearTimeout(timer)
      }, [phase])

      function openChooser() {
        if (running.current) return
        setTurnsInvalid(false)
        setTurnsInput(lastChosenTurns === null ? '' : String(lastChosenTurns))
        setAgentPresetId('')
        // 每次打开都回到「当前会话所在 workspace」；上次的选择只属于上一次交接。
        setWorkspaceTargetId(currentWorkspaceId)
        setChoosing(true)
        loadPresets()
      }

      function closeChooser() {
        presetRequest.current += 1
        setChoosing(false)
        setTurnsInvalid(false)
        setAgentPresetId('')
        setWorkspaceTargetId('')
      }

      function choosePreset(value) {
        setTurnsInput(String(value))
        setTurnsInvalid(false)
      }

      async function loadPresets() {
        presetRequest.current += 1
        const requestId = presetRequest.current
        setPresetPhase('loading')
        setPresetRoster([])
        try {
          const response = await fetch(PRESETS_ENDPOINT, { method: 'GET', credentials: 'same-origin' })
          let payload = null
          try {
            payload = await response.json()
          } catch {
            // 非 JSON 响应按加载失败处理，用户仍可使用默认行为。
          }
          if (!alive.current || presetRequest.current !== requestId) return
          const roster = response.ok ? sanitizePresetRoster(payload) : null
          if (roster === null) {
            setPresetPhase('error')
            return
          }
          setPresetRoster(roster)
          setPresetPhase('ready')
        } catch {
          if (!alive.current || presetRequest.current !== requestId) return
          setPresetPhase('error')
        }
      }

      function confirmChoice() {
        const parsed = parseTurns(turnsInput)
        if (!parsed.ok) {
          setTurnsInvalid(true)
          return
        }
        const selectedPresetId = agentPresetId
        // 选过的目标在弹窗还开着时被移除：保留原 id 交给写入前重解析报错，
        // 不把它当成「没选」而静默改投当前会话的 workspace。
        const targetWorkspaceId = selectedWorkspaceId !== ''
          ? selectedWorkspaceId
          : (workspaceTargetId !== '' && workspaceTargetId !== currentWorkspaceId ? workspaceTargetId : '')
        lastChosenTurns = parsed.turns ?? null
        presetRequest.current += 1
        setChoosing(false)
        setTurnsInvalid(false)
        setWorkspaceTargetId('')
        run(parsed.turns, selectedPresetId, targetWorkspaceId)
      }

      async function run(turns, agentPreset = '', targetWorkspaceId = '') {
        if (running.current) return
        running.current = true
        setPhase('loading')
        setReason(null)
        setElapsed(0)
        const startedAt = Date.now()
        const ticker = setInterval(() => {
          if (alive.current) setElapsed(Math.floor((Date.now() - startedAt) / 1000))
        }, 1000)
        const controller = new AbortController()
        flight.current = controller
        const guard = setTimeout(() => controller.abort(), CLIENT_TIMEOUT_MS)
        try {
          const endSeq = turn?.end?.seq ?? seq
          const requestBody = { sessionId, endSeq }
          // 空选择不传字段，Host 用插件设置里的 windowTurns。
          if (turns !== undefined) requestBody.windowTurns = turns
          const response = await fetch(ENDPOINT, {
            method: 'POST',
            credentials: 'same-origin',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify(requestBody),
            signal: controller.signal,
          })
          let payload = null
          try {
            payload = await response.json()
          } catch {
            // 非 JSON 错误体按状态码兜底
          }
          if (!alive.current) return
          if (!response.ok || payload?.ok !== true) {
            const byCode = CODE_KEYS[payload?.code]
            setReason(byCode ?? STATUS_KEYS[response.status] ?? 'errorLlmFailed')
            setPhase('error')
            return
          }
          // §10.3：生成成功先停在预览层；确认之前不建会话、不 retain、不导航。
          setPreview({
            text: typeof payload.prompt === 'string' ? payload.prompt : '',
            draftMode: payload.draft?.mode ?? 'append',
            model: payload.model ?? null,
            stats: payload.stats ?? null,
            missing: Array.isArray(payload.missing) ? payload.missing : [],
            agentPreset: typeof agentPreset === 'string' && agentPreset !== '' ? agentPreset : null,
            workspaceId: typeof targetWorkspaceId === 'string' && targetWorkspaceId !== '' ? targetWorkspaceId : null,
          })
          setCopied(null)
          setPhase('preview')
        } catch (error) {
          if (!alive.current) return
          const code = typeof error?.code === 'string' ? error.code : null
          if (code && text(code) !== code) setReason(code)
          else if (error?.name === 'AbortError') setReason('errorTimeout')
          else setReason('errorNetwork')
          setPhase('error')
        } finally {
          clearInterval(ticker)
          clearTimeout(guard)
          running.current = false
          if (flight.current === controller) flight.current = null
        }
      }

      function closePreview() {
        if (running.current) return
        setPreview(null)
        setCopied(null)
        setPhase('idle')
      }

      function updatePreviewText(value) {
        setPreview((current) => (current === null ? current : { ...current, text: value }))
        setCopied(null)
      }

      function copyPreview() {
        const value = preview?.text ?? ''
        if (value === '') return
        try {
          const clipboard = typeof navigator !== 'undefined' ? navigator.clipboard : undefined
          if (!clipboard || typeof clipboard.writeText !== 'function') {
            setCopied('failed')
            return
          }
          Promise.resolve(clipboard.writeText(value)).then(
            () => { if (alive.current) setCopied('ok') },
            () => { if (alive.current) setCopied('failed') },
          )
        } catch {
          setCopied('failed')
        }
      }

      // §10.4：确认后才建新会话 → retain → 写草稿 → 释放 → 导航。
      // 写进去的是预览里编辑后的文本原样，Host 不再看到编辑结果。
      async function commitPreview() {
        if (running.current || preview === null) return
        const finalText = preview.text
        const draftMode = preview.draftMode
        if (finalText.trim() === '') return
        running.current = true
        setPhase('writing')
        setReason(null)
        try {
          const ctx = host.ctx
          const uiWorkspace = ctx?.uiWorkspace
          const sessions = ctx?.sessions
          const conversation = ctx?.conversation
          if (!uiWorkspace?.connectWorkspace || !sessions?.retain) failure('errorNotRetained')

          // F4：目标 workspace 是弹窗里选择、存在预览里的那个；旧的缺省路径回退到
          // 当前会话所属 workspace（sessionIds 判定）。选过的目标被移除时不再静默改投。
          const targetId = typeof preview.workspaceId === 'string' ? preview.workspaceId : ''
          const workspace = targetId !== ''
            ? workspaces.find((item) => item?.workspaceId === targetId)
            : workspaces.find(
              (item) => Array.isArray(item?.sessionIds) && item.sessionIds.includes(sessionId),
            )
          if (!workspace) failure(targetId !== '' ? 'errorNoTargetWorkspace' : 'errorNoWorkspace')

          // connectWorkspace 只建 Host 会话、不 retain；binding 必须自己借。
          const newId = typeof preview.agentPreset === 'string' && preview.agentPreset !== ''
            ? await uiWorkspace.connectWorkspace(workspace.workspaceId, { agentPreset: preview.agentPreset })
            : await uiWorkspace.connectWorkspace(workspace.workspaceId)
          const ref = sessions.retain(newId, {
            source: 'handover',
            facets: { conversation: true },
            signal: timeoutSignal(RETAIN_TIMEOUT_MS),
          })
          let released = false
          const releaseRef = () => {
            if (released) return
            released = true
            try {
              ref.release()
            } catch {
              // 释放失败不影响已经写入的草稿
            }
          }
          try {
            try {
              await ref.ready
            } catch (error) {
              if (error?.name === 'AbortError') failure('errorOpenTimeout')
              throw error
            }
            if (!alive.current) return
            const result = conversation.input.requestDraftInitialization(ref.binding, {
              prompt: finalText,
              whenDraftExists: draftMode,
            })
            if (result === 'blocked') failure('errorDraftBlocked')
            if (result === 'preserved') {
              setPreview(null)
              setCopied(null)
              setPhase('kept')
              return
            }
            // 先导航、后释放 handover 的 retain：openSession 内部会自己 retain mainView，
            // 同一会话的 retain 共享同一个 scope/binding/shell；rc.3 实测若先释放，
            // 主视图的 shell 会从旧草稿种子重建，刚写进去的文本丢失。
            uiWorkspace.openSession(newId)
            releaseRef()
            // 只有导航成功才标记已交接，避免 openSession 抛错后重挂载误显示“已交接”。
            deliveredCuts.add(deliveredKey)
            setPreview(null)
            setCopied(null)
            setHanded(true)
            setPhase('done')
          } finally {
            releaseRef()
          }
        } catch (error) {
          if (!alive.current) return
          const code = typeof error?.code === 'string' ? error.code : null
          if (code && text(code) !== code) setReason(code)
          else if (error?.name === 'AbortError') setReason('errorTimeout')
          else setReason('errorNetwork')
          setPreview(null)
          setCopied(null)
          setPhase('error')
        } finally {
          running.current = false
        }
      }

      const doneLike = phase === 'done' || (phase === 'idle' && handed)
      const label = phase === 'loading'
        ? `${text('loading')} · ${elapsed}s`
        : phase === 'writing'
          ? text('previewWriting')
          : phase === 'preview'
            ? text('previewing')
            : doneLike
              ? text('done')
              : phase === 'kept'
                ? text('kept')
                : phase === 'error'
                  ? `${text('error')}${text('errorSep')}${text(reason ?? 'errorLlmFailed')}${text('retrySuffix')}`
                  : text('action')

      const title = phase === 'preview' || phase === 'writing'
        ? text('previewTitle')
        : doneLike
          ? text('done')
          : phase === 'kept'
            ? `${text('kept')}${text('keptHint')}`
            : phase === 'error'
              ? `${text('error')}${text('errorSep')}${text(reason ?? 'errorLlmFailed')}${text('retryHint')}`
              : text('title')

      // done 的 2s 展示窗与预览层打开期间都禁点：避免连点两次把同一份任务书 append 两遍。
      const busy = phase === 'loading' || phase === 'done' || preview !== null
      const disabled = busy || choosing
      const button = React.createElement(
        'button',
        {
          type: 'button',
          'data-dsh-handover': choosing
            ? 'choosing'
            : preview !== null
              ? (phase === 'writing' ? 'writing' : 'preview')
              : phase === 'idle' && handed ? 'handed' : phase,
          disabled,
          'aria-busy': busy ? 'true' : undefined,
          title,
          onClick: openChooser,
          style: {
            fontSize: 12,
            lineHeight: '20px',
            padding: '2px 6px',
            borderRadius: 6,
            border: 'none',
            background: 'transparent',
            color: phase === 'error'
              ? 'var(--dsw-alias-label-warning, #b45309)'
              : 'var(--dsw-alias-label-secondary, #6b6b6b)',
            cursor: disabled ? 'default' : 'pointer',
            opacity: busy ? 0.7 : 1,
            whiteSpace: 'nowrap',
          },
        },
        label,
      )

      const presetSelectDisabled = presetPhase !== 'ready' || orderedPresets.length === 0
      const presetOptions = presetPhase === 'loading'
        ? [React.createElement(
            'option',
            { key: 'preset-loading', 'data-dsh-handover-preset-option': 'true', value: '' },
            text('pickPresetsLoading'),
          )]
        : [
            React.createElement(
              'option',
              { key: 'preset-default', 'data-dsh-handover-preset-option': 'true', value: '' },
              text('pickPresetDefault'),
            ),
            ...orderedPresets.map((preset) => {
              const presetLabel = preset.name ?? preset.id
              const broken = typeof preset.broken === 'string' && preset.broken !== ''
              return React.createElement(
                'option',
                {
                  key: `preset-option-${preset.id}`,
                  'data-dsh-handover-preset-option': 'true',
                  value: preset.id,
                  disabled: broken,
                  title: broken ? preset.broken : preset.description,
                },
                broken ? text('pickPresetBroken').replace('{name}', presetLabel) : presetLabel,
              )
            }),
          ]
      let presetHint = text('pickPresetHint')
      if (presetPhase === 'loading') presetHint = text('pickPresetsLoading')
      else if (presetPhase === 'ready' && orderedPresets.length === 0) presetHint = text('pickPresetsEmpty')
      else if (presetPhase === 'ready' && selectedPreset?.description) presetHint = selectedPreset.description

      const chooserDialog = choosing ? React.createElement(
        'div',
        {
          style: pickOverlayStyle,
          onClick: (event) => event.stopPropagation(),
          onMouseDown: (event) => {
            event.stopPropagation()
            if (event.target === event.currentTarget) closeChooser()
          },
          onKeyDown: (event) => {
            if (event.key === 'Escape') {
              event.stopPropagation()
              closeChooser()
            }
          },
        },
        React.createElement(
          'div',
          {
            role: 'dialog',
            'aria-modal': 'true',
            'aria-labelledby': PICK_TITLE_ID,
            'aria-describedby': 'dsh-handover-pick-hint',
            style: pickPanelStyle,
            onClick: (event) => event.stopPropagation(),
            onMouseDown: (event) => event.stopPropagation(),
          },
          React.createElement(
            'div',
            { id: PICK_TITLE_ID, style: { fontSize: 15, fontWeight: 600, marginBottom: 6 } },
            text('pickTitle'),
          ),
          React.createElement(
            'div',
            { style: { ...cfgHintStyle, lineHeight: '18px', marginBottom: 12 } },
            text('pickIntro'),
          ),
          React.createElement(
            'div',
            { style: { display: 'flex', flexWrap: 'wrap', gap: 6, marginBottom: 12 } },
            ...[1, 3, 5, 10, 20].map((value) => React.createElement(
              'button',
              {
                key: `preset-${value}`,
                type: 'button',
                onClick: () => choosePreset(value),
                style: pickChipStyle(turnsInput.trim() === String(value)),
              },
              String(value),
            )),
            ...([1, 3, 5, 10, 20].includes(allTurns) ? [] : [React.createElement(
              'button',
              {
                key: 'preset-all',
                type: 'button',
                title: capped ? allLabel : `${allLabel} · ${availableTurns}`,
                onClick: () => choosePreset(allTurns),
                style: pickChipStyle(turnsInput.trim() === String(allTurns)),
              },
              capped ? allLabel : `${allLabel} · ${allTurns}`,
            )]),
            React.createElement(
              'button',
              {
                key: 'preset-default',
                type: 'button',
                onClick: () => choosePreset(''),
                style: pickChipStyle(turnsInput.trim() === ''),
              },
              text('pickDefault'),
            ),
          ),
          React.createElement(
            'label',
            { style: { display: 'flex', alignItems: 'center', gap: 8, marginBottom: 6 } },
            React.createElement('span', { style: { fontSize: 13 } }, text('pickLabel')),
            React.createElement('input', {
              type: 'number',
              min: MIN_TURNS,
              max: MAX_TURNS,
              step: 1,
              value: turnsInput,
              placeholder: text('pickPlaceholder'),
              autoFocus: true,
              onChange: (event) => {
                setTurnsInput(event.target.value)
                if (turnsInvalid) setTurnsInvalid(false)
              },
              onKeyDown: (event) => {
                if (event.key === 'Enter') {
                  event.preventDefault()
                  confirmChoice()
                }
              },
              style: { ...cfgInputStyle, maxWidth: 120 },
            }),
          ),
          React.createElement(
            'div',
            {
              id: 'dsh-handover-pick-hint',
              style: {
                fontSize: 12,
                minHeight: 18,
                color: turnsInvalid
                  ? 'var(--dsw-alias-label-warning, #b45309)'
                  : 'var(--dsw-alias-label-tertiary, #8a8f99)',
              },
            },
            turnsInvalid
              ? text('pickInvalid')
              : hintText,
          ),
          React.createElement(
            'div',
            { style: { marginTop: 12 } },
            React.createElement(
              'label',
              { style: { display: 'flex', alignItems: 'center', gap: 8 } },
              React.createElement('span', { style: { fontSize: 13, whiteSpace: 'nowrap' } }, text('pickPresetLabel')),
              React.createElement(
                'select',
                {
                  'data-dsh-handover-preset': 'true',
                  value: agentPresetId,
                  disabled: presetSelectDisabled,
                  onChange: (event) => setAgentPresetId(event.target.value),
                  style: { ...cfgInputStyle, maxWidth: 'none', flex: 1, minWidth: 0 },
                },
                ...presetOptions,
              ),
            ),
            React.createElement(
              'div',
              {
                style: {
                  ...cfgHintStyle,
                  marginTop: 4,
                  color: presetPhase === 'error'
                    ? 'var(--dsw-alias-label-warning, #b45309)'
                    : cfgHintStyle.color,
                },
              },
              presetPhase === 'error' ? text('pickPresetsFailed') : presetHint,
            ),
            presetPhase === 'error'
              ? React.createElement(
                  'button',
                  {
                    type: 'button',
                    'data-dsh-handover-preset-retry': 'true',
                    onClick: loadPresets,
                    style: { ...pickCancelStyle, marginTop: 6 },
                  },
                  text('pickPresetsRetry'),
                )
              : null,
          ),
          React.createElement(
            'div',
            { style: { marginTop: 12 } },
            React.createElement(
              'label',
              { style: { display: 'flex', alignItems: 'center', gap: 8 } },
              React.createElement('span', { style: { fontSize: 13, whiteSpace: 'nowrap' } }, text('pickWorkspaceLabel')),
              React.createElement(
                'select',
                {
                  'data-dsh-handover-workspace': 'true',
                  value: selectedWorkspaceId,
                  disabled: workspaceOptions.length === 0,
                  onChange: (event) => setWorkspaceTargetId(event.target.value),
                  style: { ...cfgInputStyle, maxWidth: 'none', flex: 1, minWidth: 0 },
                },
                ...(selectedWorkspaceId === ''
                  ? [React.createElement(
                      'option',
                      {
                        key: 'workspace-placeholder',
                        'data-dsh-handover-workspace-option': 'true',
                        value: '',
                        disabled: true,
                      },
                      text('pickWorkspaceMissing'),
                    )]
                  : []),
                ...workspaceOptions.map((workspace) => React.createElement(
                  'option',
                  {
                    key: `workspace-option-${workspace.workspaceId}`,
                    'data-dsh-handover-workspace-option': 'true',
                    value: workspace.workspaceId,
                    title: typeof workspace.path === 'string' ? workspace.path : undefined,
                  },
                  workspaceName(workspace),
                )),
              ),
            ),
            React.createElement(
              'div',
              { style: { ...cfgHintStyle, marginTop: 4 } },
              text('pickWorkspaceHint'),
            ),
          ),
          React.createElement(
            'div',
            { style: { display: 'flex', justifyContent: 'flex-end', gap: 8, marginTop: 14 } },
            React.createElement(
              'button',
              { type: 'button', onClick: closeChooser, style: pickCancelStyle },
              text('pickCancel'),
            ),
            React.createElement(
              'button',
              { type: 'button', onClick: confirmChoice, style: pickConfirmStyle },
              text('pickConfirm'),
            ),
          ),
        ),
      ) : null

      // §10.3 预览层：模型正文的纯文本编辑框，确认前不碰会话。
      const previewModelName = preview === null || preview.model === null
        ? ''
        : [preview.model.provider, preview.model.model]
          .filter((part) => typeof part === 'string' && part !== '')
          .join(' / ')
      const previewModelText = previewModelName === ''
        ? null
        : text('previewModel').replace('{name}', previewModelName)
          + (typeof preview.model.reasoningEffort === 'string' ? ` (${preview.model.reasoningEffort})` : '')
      const previewStatsLine = preview === null || preview.stats === null
        || typeof preview.stats?.turns !== 'number'
        ? null
        : text('previewStats')
          .replace('{turns}', String(preview.stats.turns))
          .replace('{seconds}', ((Number(preview.stats.elapsedMs) || 0) / 1000).toFixed(1))
      const previewWorkspace = preview === null
        ? null
        : (typeof preview.workspaceId === 'string' && preview.workspaceId !== ''
            ? (workspaces.find((item) => item?.workspaceId === preview.workspaceId) ?? null)
            : currentWorkspace)
      const previewWorkspaceText = previewWorkspace === null
        ? null
        : text('previewTarget').replace('{name}', workspaceName(previewWorkspace))
      const previewEmpty = preview !== null && preview.text.trim() === ''
      const previewGaps = preview === null ? [] : briefGaps(preview.text)
      const writing = phase === 'writing'
      const previewDialog = preview === null ? null : React.createElement(
        'div',
        {
          'data-dsh-handover-preview-overlay': 'true',
          style: previewOverlayStyle,
          onClick: (event) => event.stopPropagation(),
          onMouseDown: (event) => {
            event.stopPropagation()
            if (event.target === event.currentTarget) closePreview()
          },
          onKeyDown: (event) => {
            if (event.key === 'Escape') {
              event.stopPropagation()
              closePreview()
            }
          },
        },
        React.createElement(
          'div',
          {
            role: 'dialog',
            'aria-modal': 'true',
            'aria-labelledby': PREVIEW_TITLE_ID,
            'data-dsh-handover-preview': 'true',
            style: previewPanelStyle,
            onClick: (event) => event.stopPropagation(),
            onMouseDown: (event) => event.stopPropagation(),
          },
          React.createElement(
            'div',
            {
              style: {
                display: 'flex',
                alignItems: 'baseline',
                justifyContent: 'space-between',
                gap: 12,
                marginBottom: 6,
              },
            },
            React.createElement(
              'div',
              { id: PREVIEW_TITLE_ID, style: { fontSize: 15, fontWeight: 600 } },
              text('previewTitle'),
            ),
            previewModelText === null
              ? null
              : React.createElement(
                'div',
                {
                  'data-dsh-handover-model': 'true',
                  style: {
                    fontSize: 12,
                    color: 'var(--dsw-alias-label-tertiary, #8a8f99)',
                    whiteSpace: 'nowrap',
                  },
                },
                previewModelText,
              ),
          ),
          React.createElement(
            'div',
            { style: { ...cfgHintStyle, lineHeight: '18px', marginBottom: 8 } },
            text('previewIntro'),
          ),
          previewWorkspaceText === null
            ? null
            : React.createElement(
              'div',
              {
                'data-dsh-handover-target-workspace': 'true',
                style: {
                  fontSize: 12,
                  lineHeight: '18px',
                  marginBottom: 8,
                  color: 'var(--dsw-alias-label-secondary, #6b6b6b)',
                },
              },
              previewWorkspaceText,
            ),
          React.createElement('textarea', {
            'data-dsh-handover-editor': 'true',
            'aria-label': text('previewTitle'),
            value: preview.text,
            readOnly: writing,
            spellCheck: false,
            onChange: (event) => updatePreviewText(event.target.value),
            onKeyDown: (event) => {
              if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
                event.preventDefault()
                commitPreview()
              }
            },
            style: previewEditorStyle,
          }),
          previewStatsLine === null
            ? null
            : React.createElement(
              'div',
              {
                'data-dsh-handover-stats': 'true',
                style: {
                  fontSize: 12,
                  color: 'var(--dsw-alias-label-tertiary, #8a8f99)',
                  marginTop: 8,
                },
              },
              previewStatsLine,
            ),
          preview.missing.length === 0
            ? null
            : React.createElement(
              'div',
              {
                'data-dsh-handover-missing': 'true',
                style: previewGapStyle,
              },
              text('previewMissing').replace(
                '{sections}',
                preview.missing
                  .map((item) => String(item).replace(/^#{1,6}\s*/, ''))
                  .join(', '),
              ),
            ),
          previewEmpty
            ? null
            : previewGaps.length === 0
              ? React.createElement(
                'div',
                {
                  'data-dsh-handover-gaps': 'none',
                  style: {
                    marginTop: 8,
                    fontSize: 12,
                    lineHeight: '18px',
                    color: 'var(--dsw-alias-label-tertiary, #8a8f99)',
                  },
                },
                text('previewGapsOk'),
              )
              : React.createElement(
                'div',
                {
                  'data-dsh-handover-gaps': 'true',
                  style: previewGapStyle,
                },
                text('previewGaps').replace('{sections}', previewGaps.join('、')),
              ),
          previewEmpty
            ? React.createElement(
              'div',
              {
                'data-dsh-handover-empty': 'true',
                style: {
                  fontSize: 12,
                  marginTop: 8,
                  color: 'var(--dsw-alias-label-warning, #b45309)',
                },
              },
              text('previewEmpty'),
            )
            : null,
          React.createElement(
            'div',
            {
              style: {
                fontSize: 12,
                lineHeight: '18px',
                marginTop: 10,
                color: 'var(--dsw-alias-label-secondary, #6b6b6b)',
              },
            },
            text('previewCost'),
          ),
          React.createElement(
            'div',
            {
              style: {
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'flex-end',
                flexWrap: 'wrap',
                gap: 8,
                marginTop: 14,
              },
            },
            copied === null
              ? null
              : React.createElement(
                'span',
                {
                  'data-dsh-handover-copied': copied,
                  role: 'status',
                  style: {
                    fontSize: 12,
                    marginRight: 'auto',
                    color: copied === 'failed'
                      ? 'var(--dsw-alias-label-warning, #b45309)'
                      : 'var(--dsw-alias-label-secondary, #6b6b6b)',
                  },
                },
                text(copied === 'ok' ? 'previewCopied' : 'previewCopyFailed'),
              ),
            React.createElement(
              'button',
              {
                type: 'button',
                'data-dsh-handover-action': 'cancel',
                onClick: closePreview,
                disabled: writing,
                style: pickCancelStyle,
              },
              text('pickCancel'),
            ),
            React.createElement(
              'button',
              {
                type: 'button',
                'data-dsh-handover-action': 'copy',
                onClick: copyPreview,
                disabled: previewEmpty,
                style: pickCancelStyle,
              },
              text('previewCopy'),
            ),
            React.createElement(
              'button',
              {
                type: 'button',
                'data-dsh-handover-action': 'write',
                onClick: commitPreview,
                disabled: writing || previewEmpty,
                style: pickConfirmStyle,
              },
              writing ? text('previewWriting') : text('previewWrite'),
            ),
          ),
        ),
      )

      return React.createElement(React.Fragment, null, button, chooserDialog, previewDialog)
    }

    // ------------------------------------------------------------------
    // 插件入口
    // ------------------------------------------------------------------

    function apply(ctx) {
      host.ctx = ctx
      const disposers = []
      const keep = (disposer) => {
        if (typeof disposer === 'function') disposers.push(disposer)
      }

      if (typeof ctx.locale?.register === 'function') {
        keep(ctx.locale.register(NS, { zh: ZH, en: EN }))
        const bound = ctx.locale.bind(NS)
        host.t = (key) => bound(key)
      }

      keep(ctx.slots.inject('conversation.chat.turnTail', () =>
        ctx.slots.register(
          {
            name: 'conversation.chat.turnTail',
            id: NS,
            order: 50,
            label: () => text('action'),
          },
          HandoverButton,
        ),
      ))

      // 插件页不自动渲染配置；把表单注册到 bundle 页的配置槽。
      keep(ctx.slots.inject('plugins.bundle.config', () =>
        ctx.slots.register(
          {
            name: 'plugins.bundle.config',
            key: NS,
          },
          HandoverConfig,
        ),
      ))

      if (typeof ctx.effect === 'function') {
        ctx.effect(() => () => {
          host.ctx = null
          while (disposers.length > 0) {
            const disposer = disposers.pop()
            try {
              disposer()
            } catch {
              // 单个清理失败不影响其余
            }
          }
        })
      }
    }

    // 服务要先在 inject 里声明才能读：slots / uiWorkspace / sessions / conversation / locale。
    return { inject: ['slots', 'uiWorkspace', 'locale', 'sessions', 'conversation'], apply }
  },
})
