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
    const CLIENT_TIMEOUT_MS = 120 * 1000
    const RETAIN_TIMEOUT_MS = 15 * 1000
    const DONE_RESET_MS = 2 * 1000

    const ZH = {
      action: '交接',
      title: '把这段对话折叠成任务书，在新会话里继续',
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
    }

    const EN = {
      action: 'Hand over',
      title: 'Fold this conversation into a task brief and continue in a new session',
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

    /** SnapshotSelectorHook 必须传选择器；模块级稳定引用避免每次渲染换函数。 */
    const identitySelector = (value) => value

    function workspaceList(snapshot) {
      if (Array.isArray(snapshot)) return snapshot
      if (Array.isArray(snapshot?.items)) return snapshot.items
      return []
    }

    // ------------------------------------------------------------------
    // 组件
    // ------------------------------------------------------------------

    // 外层只做「能不能渲染」与「hook 是否存在」的分派，自身不调 hook：
    // 有条件地调用 hook 会改变调用次数，React 会抛 #310。
    // 本次页面生命周期内已经成功交接过的 (sessionId, endSeq)：跳去新会话再回来时，
    // 原回合的按钮仍是「已交接」，而不是装作没发生过。刷新页面即清空。
    const deliveredCuts = new Set()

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
      const alive = useRef(true)
      const running = useRef(false)
      const flight = useRef(null)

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

      async function run() {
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
          const response = await fetch(ENDPOINT, {
            method: 'POST',
            credentials: 'same-origin',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ sessionId, endSeq }),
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

          const ctx = host.ctx
          const uiWorkspace = ctx?.uiWorkspace
          const sessions = ctx?.sessions
          const conversation = ctx?.conversation
          if (!uiWorkspace?.connectWorkspace || !sessions?.retain) failure('errorNotRetained')

          // 当前会话所属 workspace：GlobalStandardProps 的 useWorkspaces 已给出。
          const workspace = workspaces.find(
            (item) => Array.isArray(item?.sessionIds) && item.sessionIds.includes(sessionId),
          )
          if (!workspace) failure('errorNoWorkspace')

          // connectWorkspace 只建 Host 会话、不 retain；binding 必须自己借。
          const newId = await uiWorkspace.connectWorkspace(workspace.workspaceId)
          const ref = sessions.retain(newId, {
            source: 'handover',
            facets: { conversation: true },
            signal: timeoutSignal(RETAIN_TIMEOUT_MS),
          })
          try {
            try {
              await ref.ready
            } catch (error) {
              if (error?.name === 'AbortError') failure('errorOpenTimeout')
              throw error
            }
            if (!alive.current) return
            const result = conversation.input.requestDraftInitialization(ref.binding, {
              prompt: payload.prompt,
              whenDraftExists: payload.draft?.mode ?? 'append',
            })
            if (result === 'blocked') failure('errorDraftBlocked')
            if (result === 'preserved') {
              setPhase('kept')
              return
            }
            deliveredCuts.add(deliveredKey)
            setHanded(true)
            uiWorkspace.openSession(newId)
            setPhase('done')
          } finally {
            try {
              ref.release()
            } catch {
              // 释放失败不影响已经写入的草稿
            }
          }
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

      const doneLike = phase === 'done' || (phase === 'idle' && handed)
      const label = phase === 'loading'
        ? `${text('loading')} · ${elapsed}s`
        : doneLike
          ? text('done')
          : phase === 'kept'
            ? text('kept')
            : phase === 'error'
              ? `${text('error')}${text('errorSep')}${text(reason ?? 'errorLlmFailed')}${text('retrySuffix')}`
              : text('action')

      const title = doneLike
        ? text('done')
        : phase === 'kept'
          ? `${text('kept')}${text('keptHint')}`
          : phase === 'error'
            ? `${text('error')}${text('errorSep')}${text(reason ?? 'errorLlmFailed')}${text('retryHint')}`
            : text('title')

      // done 的 2s 展示窗内也禁点：避免连点两次把同一份任务书 append 两遍。
      const busy = phase === 'loading' || phase === 'done'
      return React.createElement(
        'button',
        {
          type: 'button',
          'data-dsh-handover': phase === 'idle' && handed ? 'handed' : phase,
          disabled: busy,
          'aria-busy': busy ? 'true' : undefined,
          title,
          onClick: run,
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
            cursor: busy ? 'default' : 'pointer',
            opacity: busy ? 0.7 : 1,
            whiteSpace: 'nowrap',
          },
        },
        label,
      )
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
