// Jev Subagents — GUI-часть плагина jev-free-v2 (OpenCode Desktop)
// DSH-стиль: сводка, дерево ветвей, Gantt-таймлайн, лог событий, карточка агента,
// статистика, графики, фильтры, экспорт, персистентный кэш, контекст-окно, превью.
import plugin from "@opencode/plugin"
import ui from "@opencode/ui"

const PALETTE = [
  "avatar-cyan", "avatar-purple", "avatar-orange", "avatar-green",
  "avatar-pink", "avatar-blue", "avatar-yellow", "avatar-red",
]

const TOOL_GLYPH: Record<string, string> = {
  read: "📄", write: "✍️", edit: "✏️", multiedit: "✏️", bash: "⌨️",
  glob: "🔍", grep: "🔎", task: "🧩", webfetch: "🌐", list: "📁",
  patch: "🩹", todowrite: "📝", todoread: "📝", generate_image: "🎨",
}

function toolGlyph(name: string): string {
  return TOOL_GLYPH[String(name).toLowerCase()] || "🔧"
}

function agentColor(name: string): string {
  let h = 0
  for (const c of name) h = (h * 31 + c.charCodeAt(0)) >>> 0
  return PALETTE[h % PALETTE.length]
}

function fmtTokens(n: number): string {
  if (!n) return "0"
  if (n >= 1000000) return (n / 1000000).toFixed(2) + "M"
  if (n >= 1000) return (n / 1000).toFixed(n >= 10000 ? 0 : 1) + "k"
  return String(n)
}

function fmtMoney(n: number): string {
  if (!n) return "$0"
  if (n < 0.01) return "$" + n.toFixed(4)
  return "$" + n.toFixed(2)
}

function fmtElapsed(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000))
  if (s < 60) return s + "с"
  const m = Math.floor(s / 60)
  if (m < 60) return m + "м" + (s % 60 ? " " + (s % 60) + "с" : "")
  const h = Math.floor(m / 60)
  return h + "ч" + (m % 60 ? " " + (m % 60) + "м" : "")
}

function fmtClock(t: number): string {
  const d = new Date(t)
  const p = (n: number) => (n < 10 ? "0" + n : String(n))
  return p(d.getHours()) + ":" + p(d.getMinutes()) + ":" + p(d.getSeconds())
}

function statusMeta(status: string): { color: string; tone: string; label: string; short: string } {
  switch (status) {
    case "busy":
      return { color: "status-success", tone: "accent", label: "работает", short: "▸" }
    case "waiting-permission":
      return { color: "status-warning", tone: "warning", label: "ждёт разрешения", short: "⏸" }
    case "waiting-question":
      return { color: "status-warning", tone: "warning", label: "ждёт ответа", short: "❓" }
    case "error":
      return { color: "status-danger", tone: "danger", label: "ошибка", short: "✗" }
    default:
      return { color: "text-weaker", tone: "", label: "завершён", short: "✓" }
  }
}

function truncate(text: string, max: number): string {
  const t = String(text).replace(/\s+/g, " ").trim()
  return t.length > max ? t.slice(0, max - 1) + "…" : t
}

export default plugin.defineWindow((ctx: any) => {
  const Sessions = ctx.GetService("Sessions")
  const Tabs = ctx.GetService("Tabs")
  const Server = ctx.GetService("Server")
  const Layout = ctx.GetService("Layout")
  const Store = ctx.GetService("Store")
  const System = ctx.GetService("System")
  const Toast = ctx.GetService("Toast")
  const Models = ctx.GetService("Models")

  const changed = ctx.CreateSignal()
  const tick = ctx.CreateSignal()
  const searchEditor = ctx.CreateEditor("")

  // --- Персистентный кэш статистики (переживает перезапуск Desktop) ---
  // Ключ с версией: смена схемы парсинга инвалидирует старые записи
  const savedStats = Store.Value<Record<string, any>>("subagent-stats-v2", {})

  // Последний запущенный инструмент каждого субагента (из потока событий сервера)
  const lastTool = new Map<string, string>()
  const lastToolTitle = new Map<string, string>()
  // Живое превью последнего текста (для работающих агентов)
  const previewLive = new Map<string, string>()

  type Stats = {
    tokens: number
    input: number
    output: number
    reasoning: number
    cache: number
    cost: number
    messages: number
    toolCalls: number
    tools: string[]
    lastTokens: number
    lastText: string
    savedAt: number
    failed: boolean
  }
  const stats = new Map<string, Stats>()
  const fetching = new Set<string>()

  // Поднять сохранённую статистику при старте
  try {
    const pre = savedStats.Get() || {}
    for (const k of Object.keys(pre)) stats.set(k, pre[k] as Stats)
  } catch (e) {
    // пусто — начнём с нуля
  }

  function persistStats() {
    try {
      const cur = savedStats.Get() || {}
      let keys = Object.keys(cur)
      if (keys.length > 200) {
        keys.sort((a, b) => (cur[a].savedAt || 0) - (cur[b].savedAt || 0))
        for (const k of keys.slice(0, keys.length - 200)) delete cur[k]
      }
      savedStats.Set(cur)
    } catch (e) {
      // персист не критичен
    }
  }

  function ensureStats(id: string, status: string) {
    if (status === "busy" || stats.has(id) || fetching.has(id)) return
    fetching.add(id)
    task.spawn(async () => {
      const st: Stats = {
        tokens: 0, input: 0, output: 0, reasoning: 0, cache: 0, cost: 0,
        messages: 0, toolCalls: 0, tools: [], lastTokens: 0, lastText: "",
        savedAt: Date.now(), failed: false,
      }
      try {
        const res = await Server.RequestAsync(
          "GET",
          "/api/session/" + encodeURIComponent(id) + "/message",
        )
        st.failed = !res.ok
        if (res.ok) {
          const arr = Array.isArray(res.json) ? res.json : (res.json && res.json.data) || []
          for (const m of arr) {
            st.messages++
            // Форма ответа: плоское сообщение { type, tokens, cost, content: [parts] }
            const msg = (m && m.info) || m
            const type = msg ? msg.type || msg.role : null
            if (msg && (!type || type === "assistant")) {
              const t = msg.tokens || {}
              st.input += t.input || 0
              st.output += t.output || 0
              st.reasoning += t.reasoning || 0
              st.cache += ((t.cache && t.cache.read) || 0) + ((t.cache && t.cache.write) || 0)
              st.tokens = st.input + st.output + st.reasoning + st.cache
              st.lastTokens =
                (t.input || 0) + (t.output || 0) + (t.reasoning || 0) +
                ((t.cache && t.cache.read) || 0) + ((t.cache && t.cache.write) || 0)
              st.cost += msg.cost || 0
            }
            const parts = (msg && (msg.content || msg.parts)) || []
            for (const p of parts as any[]) {
              if (!p || typeof p !== "object") continue
              if (p.type === "tool") {
                st.toolCalls++
                const name = String(p.name || p.tool || "tool")
                const stt = p.state || {}
                const inp = stt.input || {}
                const title = String(
                  stt.title || inp.command || inp.filePath || inp.pattern || inp.description || name,
                )
                if (st.tools.length < 8) st.tools.push(name)
                lastTool.set(id, name)
                lastToolTitle.set(id, title)
              } else if (p.type === "text" && p.text) {
                st.lastText = truncate(String(p.text), 200)
              }
            }
          }
        }
      } catch (e) {
        st.failed = true
      }
      stats.set(id, st)
      try {
        const cur = savedStats.Get() || {}
        cur[id] = st
        savedStats.Set(cur)
      } catch (e) {
        // персист не критичен
      }
      fetching.delete(id)
      changed.Fire()
    })
  }

  // --- Лог событий (кольцевой буфер) ---
  type LogEntry = { t: number; glyph: string; color: string; text: string }
  const eventLog: LogEntry[] = []
  let showLog = false

  function logEvent(glyph: string, color: string, text: string) {
    eventLog.push({ t: Date.now(), glyph, color, text })
    if (eventLog.length > 80) eventLog.splice(0, eventLog.length - 80)
    changed.Fire()
  }

  // --- Реактивность: изменения сессий, статусов и событий сообщений ---
  // (без allServers — удалённый плагин слушает только свой сервер)
  Sessions.Changed.Connect(() => changed.Fire())
  Server.OnEvent("session.created").Connect((ev: any) => {
    try {
      const info =
        (ev && ev.data && ((ev.data.properties && ev.data.properties.info) || ev.data.info)) ||
        null
      if (info && info.parentID) {
        logEvent("🧩", "accent", "новый субагент: " + (info.title || info.id || ""))
      }
    } catch (e) {
      // события с неожиданной формой игнорируем
    }
  })
  Server.OnEvent("session.status").Connect((ev: any) => {
    try {
      const data = (ev && ev.data) || {}
      const d = (data.properties && data.properties) || data
      const sid = d.sessionID || d.sessionId
      const st = d.status
      if (sid && st) {
        const s = Sessions.List().find((x: any) => x.id === sid)
        const m = statusMeta(String(st))
        logEvent(m.short, m.color, (s ? s.title : String(sid)) + " → " + m.label)
      }
    } catch (e) {
      // события с неожиданной формой игнорируем
    }
  })
  Server.OnEvent("session.updated").Connect(() => changed.Fire())
  Server.OnEvent("message.part.updated").Connect((ev: any) => {
    try {
      const data = ev && ev.data
      const part = (data && ((data.properties && data.properties.part) || data.part)) || null
      if (!part) return
      const sid = part.sessionID || part.sessionId
      if (!sid) return
      if (part.type === "tool") {
        const st = part.state || {}
        const input = st.input || {}
        const title =
          st.title || input.command || input.filePath || input.pattern || part.tool
        if (title) {
          const name = String(part.tool || "tool")
          lastTool.set(String(sid), name)
          logEvent(toolGlyph(name), "accent", name + ": " + title)
          changed.Fire()
        }
      } else if (part.type === "text" && part.text) {
        previewLive.set(String(sid), truncate(String(part.text), 200))
        changed.Fire()
      }
    } catch (e) {
      // события с неожиданной формой игнорируем
    }
  })

  // Тик раз в 2 секунды — обновляет время работы активных агентов
  task.spawn(async () => {
    for (;;) {
      await task.wait(2)
      tick.Fire()
    }
  })

  // --- Состояние представления ---
  const expanded: Record<string, boolean> = {}
  let selectedId = ""
  let filter = "all" // all | active | errors

  // Уведомления о смене статуса
  const prevStatus = new Map<string, string>()

  function toRow(s: any, now: number) {
    const status = s.status || (s.busy ? "busy" : "idle")
    const created = s.created || now
    const elapsed = s.busy ? now - created : (s.updated || now) - created
    const st = stats.get(s.id)
    const u = s.usage
    let tokens = 0, input = 0, output = 0, reasoning = 0, cache = 0
    let cost = s.cost || 0
    let messages = s.messages
    let toolCalls = 0
    let tools: string[] = []
    let lastTokens = 0
    let lastText = ""
    if (st && !st.failed) {
      input = st.input; output = st.output; reasoning = st.reasoning
      cache = st.cache; tokens = st.tokens; cost = st.cost || cost
      messages = st.messages; toolCalls = st.toolCalls; tools = st.tools
      lastTokens = st.lastTokens; lastText = st.lastText || ""
    } else if (u) {
      input = u.input || 0; output = u.output || 0; reasoning = u.reasoning || 0
      cache = (u.cacheRead || 0) + (u.cacheWrite || 0)
      tokens = input + output + reasoning + cache
      lastTokens = tokens
    }
    const live = previewLive.get(s.id)
    return {
      id: s.id,
      parentId: s.parentId || "",
      title: truncate(s.title || s.id, 44),
      agent: s.agent || "",
      model: s.usageModelId || s.modelId || "",
      provider: s.providerId || "",
      tool: lastTool.get(s.id) || "",
      toolTitle: lastToolTitle.get(s.id) || "",
      tokens: tokens, input: input, output: output, reasoning: reasoning, cache: cache,
      lastTokens: lastTokens,
      cost: cost,
      messages: typeof messages === "number" ? messages : 0,
      toolCalls: toolCalls,
      tools: tools,
      preview: live || lastText,
      tokensPending: !!(!st && status !== "busy"),
      elapsed: elapsed,
      created: created,
      status: status,
      meta: statusMeta(status),
    }
  }

  type Row = ReturnType<typeof toRow>

  function byActivity(a: Row, b: Row): number {
    const active = (r: Row) => (r.status === "idle" ? 0 : 1)
    return active(b) - active(a) || b.elapsed - a.elapsed
  }

  function notify(row: Row) {
    const prev = prevStatus.get(row.id)
    prevStatus.set(row.id, row.status)
    if (!prev || prev === row.status) return
    if (row.status === "error") {
      try { Toast.Error("Субагент упал", row.title) } catch (e) { /* нет тостов */ }
    } else if (row.status === "idle" && prev === "busy") {
      try { Toast.Success("Субагент завершён", row.title) } catch (e) { /* нет тостов */ }
    }
  }

  // --- Строка дерева (цветной статус, ветвь, свёртывание, выбор) ---
  function agentRow(view: any, r: Row, prefix: string, hasKids: boolean, open: boolean, selected: boolean) {
    const cells: any[] = []
    if (prefix) {
      cells.push(ui.text(prefix, { size: 11, color: "text-weaker" }))
    }
    if (hasKids) {
      cells.push(
        ui.row(
          {
            w: 14,
            align: "center",
            onPress: view.Handler(() => {
              expanded[r.id] = !open
              changed.Fire()
            }),
          },
          [ui.text(open ? "▾" : "▸", { size: 10, color: "text-weak" })],
        ),
      )
    } else {
      cells.push(ui.col({ w: 14 }, []))
    }
    cells.push(ui.text(r.meta.short, { size: 10, color: r.meta.color }))
    cells.push(
      ui.text(r.title, { size: 12, weight: selected ? "semibold" : "regular", color: selected ? "text-strong" : "text-base" }),
    )
    if (r.agent) cells.push(ui.pill({ text: r.agent, tone: "accent" }))
    if (r.model) cells.push(ui.text(r.model, { size: 9, color: "text-weak" }))
    cells.push(
      ui.text(r.meta.label, { size: 9, color: r.meta.tone ? r.meta.color : "text-weaker" }),
    )
    cells.push(ui.text(fmtElapsed(r.elapsed), { size: 9, color: "text-weak" }))
    if (r.tokensPending) {
      cells.push(ui.text("…", { size: 9, color: "text-weak" }))
    } else if (r.tokens) {
      cells.push(ui.text(fmtTokens(r.tokens), { size: 9, color: "avatar-cyan" }))
    }
    if (r.cost) cells.push(ui.text(fmtMoney(r.cost), { size: 9, color: "avatar-green" }))

    const waiting = r.status === "waiting-permission" || r.status === "waiting-question"
    return ui.row(
      {
        gap: 6,
        align: "center",
        w: "full",
        pl: 4,
        pr: 6,
        py: 4,
        radius: 6,
        selected: selected,
        hover: "surface-hover",
        fill: waiting && !selected ? "status-warning-bg" : undefined,
        onPress: view.Handler(() => {
          selectedId = r.id
          changed.Fire()
        }),
      },
      cells,
    )
  }

  // --- Сводка ---
  function summaryCards(all: Row[]) {
    const active = all.filter((r) => r.status !== "idle" && r.status !== "error").length
    const errors = all.filter((r) => r.status === "error").length
    const tokens = all.reduce((n, r) => n + r.tokens, 0)
    const cost = all.reduce((n, r) => n + r.cost, 0)
    const pending = all.some((r) => r.tokensPending)
    const card = (label: string, value: string, color: string) =>
      ui.col(
        { grow: 1, pad: 8, gap: 2, fill: "surface-1", radius: 8, border: "border-weak" },
        [
          ui.row({ gap: 4, align: "center" }, [
            ui.text("●", { size: 9, color: color }),
            ui.text(label, { size: 9, color: "text-weak" }),
          ]),
          ui.text(value, { size: 16, weight: "semibold", color: color }),
        ],
      )
    return ui.row({ gap: 6, w: "full" }, [
      card("субагентов", String(all.length), "accent"),
      card("активных", String(active), active ? "status-success" : "text-weaker"),
      card("токены", pending ? "…" : fmtTokens(tokens), "avatar-cyan"),
      card("стоимость", pending ? "…" : fmtMoney(cost), "avatar-green"),
      errors ? card("ошибок", String(errors), "status-danger") : null,
    ].filter(Boolean))
  }

  // --- Фильтры и поиск ---
  function filterBar(view: any, all: Row[]) {
    const chip = (key: string, label: string, count: number) =>
      ui.pill({
        text: label + " " + count,
        tone: filter === key ? "accent" : undefined,
        pressed: filter === key,
        onPress: view.Handler(() => {
          filter = filter === key ? "all" : key
          changed.Fire()
        }),
      })
    const activeN = all.filter((r) => r.status !== "idle" && r.status !== "error").length
    const errorN = all.filter((r) => r.status === "error").length
    const q = searchEditor.Text().trim().toLowerCase()
    return ui.row({ gap: 6, w: "full", align: "center" }, [
      chip("all", "все", all.length),
      chip("active", "активные", activeN),
      chip("errors", "ошибки", errorN),
      ui.col({ grow: 1 }, []),
      ui.field({ editor: searchEditor, placeholder: "поиск…", size: "small", w: 160 }),
      q ? ui.pill({
        text: "✕",
        onPress: view.Handler(() => {
          searchEditor.SetText("")
          changed.Fire()
        }),
      }) : null,
    ].filter(Boolean))
  }

  // --- Gantt-таймлайн ---
  function gantt(all: Row[]) {
    const rows = all.filter((r) => r.created).sort((a, b) => a.created - b.created)
    if (rows.length < 2) return null
    const now = Date.now()
    const t0 = Math.min(...rows.map((r) => r.created))
    const t1 = Math.max(...rows.map((r) => (r.status === "busy" || r.status.startsWith("waiting") ? now : r.created + r.elapsed)))
    const span = Math.max(1, t1 - t0)
    const out: any[] = []
    for (const r of rows) {
      const end = r.status === "busy" || r.status.startsWith("waiting") ? now : r.created + r.elapsed
      const startPct = Math.max(0, Math.min(98, ((r.created - t0) / span) * 100))
      const widthPct = Math.max(1.5, Math.min(100 - startPct, ((end - r.created) / span) * 100))
      const track: any[] = []
      if (startPct > 0) track.push(ui.col({ w: startPct + "%", h: 12 }, []))
      track.push(
        ui.col(
          { w: widthPct + "%", h: 12, fill: agentColor(r.agent || "?"), radius: 2 },
          [],
        ),
      )
      out.push(
        ui.row({ gap: 6, w: "full", align: "center" }, [
          ui.text(truncate(r.title, 16), { size: 9, color: "text-weak", w: 108 }),
          ui.row({ grow: 1, h: 12, fill: "surface-1", radius: 4, clip: true }, track),
          ui.text(fmtElapsed(r.elapsed), { size: 9, color: "text-weak" }),
        ]),
      )
    }
    return ui.col({ w: "full", gap: 3 }, out)
  }

  // --- Плитки метрик в карточке агента ---
  function tile(label: string, value: string, color: string) {
    return ui.col({ grow: 1, pad: 6, gap: 1, fill: "surface-2", radius: 6 }, [
      ui.text(label, { size: 9, color: "text-weak" }),
      ui.text(value, { size: 13, weight: "semibold", color: color }),
    ])
  }

  // Цветная полоса разбивки токенов (in / out / think / cache)
  function tokenBar(r: Row) {
    if (r.tokensPending || !r.tokens) return null
    const parts: Array<[string, number, string]> = [
      ["in", r.input, "avatar-cyan"],
      ["out", r.output, "avatar-green"],
      ["think", r.reasoning, "avatar-purple"],
      ["cache", r.cache, "avatar-orange"],
    ]
    const shown = parts.filter((p) => p[1] > 0)
    if (!shown.length) return null
    // Ширины: округляем, хвосту отдаём остаток, чтобы сумма была ровно 100%
    const widths = shown.map((p) => Math.max(2, Math.round((p[1] / r.tokens) * 100)))
    widths[widths.length - 1] = Math.max(2, 100 - widths.slice(0, -1).reduce((a, b) => a + b, 0))
    const segs = shown.map((p, i) =>
      ui.col({ w: widths[i] + "%", h: 8, fill: p[2], radius: 2 }, []),
    )
    const legend = shown.map((p) =>
      ui.row({ gap: 3, align: "center" }, [
        ui.text("●", { size: 9, color: p[2] }),
        ui.text(p[0] + " " + fmtTokens(p[1]), { size: 9, color: "text-weak" }),
      ]),
    )
    return ui.col({ w: "full", gap: 3 }, [
      ui.row({ gap: 2, w: "full" }, segs),
      ui.row({ gap: 8, w: "full", wrap: true }, legend),
    ])
  }

  // --- Детальная карточка выбранного агента ---
  function agentCard(view: any, r: Row, titleOf: (id: string) => string) {
    const head: any[] = [
      ui.text(r.meta.short, { color: r.meta.color, size: 14 }),
      ui.text(r.title, { size: 13, weight: "semibold", color: "text-strong" }),
      ui.pill({ text: r.meta.label, tone: r.meta.tone || undefined }),
    ]
    if (r.agent) head.push(ui.pill({ text: r.agent, tone: "accent" }))

    const body: any[] = [ui.row({ gap: 8, align: "center", w: "full" }, head)]
    body.push(
      ui.text(
        (r.provider ? r.provider + "/" : "") + (r.model || "модель не определена"),
        { size: 10, color: "text-weak" },
      ),
    )
    body.push(
      ui.row({ gap: 4, w: "full" }, [
        tile("время", fmtElapsed(r.elapsed), "text-base"),
        tile("сообщений", String(r.messages), "text-base"),
        tile("инструментов", String(r.toolCalls), "accent"),
        tile("стоимость", fmtMoney(r.cost), r.cost ? "avatar-green" : "text-weak"),
      ]),
    )
    const bar = tokenBar(r)
    if (bar) body.push(bar)

    // Заполнение контекст-окна
    if (r.lastTokens && r.model) {
      let ctxLimit = 0
      try { ctxLimit = Models.Get(r.provider, r.model).contextLimit || 0 } catch (e) {
        // модели нет в каталоге
      }
      if (ctxLimit) {
        const pct = Math.min(100, Math.round((r.lastTokens / ctxLimit) * 100))
        const barColor = pct > 80 ? "status-danger" : pct > 60 ? "status-warning" : "accent"
        body.push(
          ui.col({ w: "full", gap: 2 }, [
            ui.row({ gap: 6, align: "center" }, [
              ui.text("контекст", { size: 9, color: "text-weak" }),
              ui.text(pct + "%", { size: 9, color: barColor }),
              ui.text(fmtTokens(r.lastTokens) + " / " + fmtTokens(ctxLimit), { size: 9, color: "text-weak" }),
            ]),
            ui.row({ w: "full", h: 6, fill: "surface-2", radius: 3, clip: true }, [
              ui.col({ w: Math.max(1, pct) + "%", h: 6, fill: barColor, radius: 3 }, []),
            ]),
          ]),
        )
      }
    }

    if (r.preview) {
      body.push(
        ui.text("💬 " + truncate(r.preview, 140), { size: 10, color: "text-muted" }),
      )
    }
    if (r.tool) {
      const line = r.toolTitle ? r.tool + " · " + truncate(r.toolTitle, 46) : r.tool
      body.push(ui.text(toolGlyph(r.tool) + " " + line, { size: 10, color: "text-weak" }))
    }
    if (r.tools.length) {
      body.push(
        ui.text(
          r.tools.map((t) => toolGlyph(t) + t).join("  "),
          { size: 10, color: "text-weaker" },
        ),
      )
    }
    const parentTitle = r.parentId ? titleOf(r.parentId) : ""
    if (parentTitle) {
      body.push(ui.text("родитель: " + truncate(parentTitle, 40), { size: 10, color: "text-weak" }))
    }
    const waiting = r.status === "waiting-permission" || r.status === "waiting-question"
    body.push(
      ui.row({ gap: 6, w: "full" }, [
        ui.button({
          text: "→ сессия",
          size: "small",
          onPress: view.Handler(() => Tabs.Open({ sessionId: r.id })),
        }),
        waiting
          ? ui.button({
              text: "→ разрешить",
              size: "small",
              onPress: view.Handler(() => Tabs.Open({ sessionId: r.id, focus: true })),
            })
          : null,
        r.parentId
          ? ui.button({
              text: "→ родитель",
              size: "small",
              onPress: view.Handler(() => Tabs.Open({ sessionId: r.parentId })),
            })
          : null,
      ].filter(Boolean)),
    )
    return ui.col(
      { w: "full", pad: 10, gap: 6, fill: "surface-1", radius: 8, border: "border-weak" },
      body,
    )
  }

  // --- Статистика по агентам ---
  function statsTable(all: Row[]) {
    const byAgent = new Map<string, Row[]>()
    for (const r of all) {
      const key = r.agent || "—"
      if (!byAgent.has(key)) byAgent.set(key, [])
      byAgent.get(key)!.push(r)
    }
    const rows: any[] = []
    for (const [agent, list] of [...byAgent.entries()].sort()) {
      rows.push({
        agent: agent,
        sessions: String(list.length),
        tokens: list.some((r) => r.tokensPending) ? "…" : fmtTokens(list.reduce((n, r) => n + r.tokens, 0)),
        cost: list.some((r) => r.tokensPending) ? "…" : fmtMoney(list.reduce((n, r) => n + r.cost, 0)),
        time: fmtElapsed(Math.max(...list.map((r) => r.elapsed))),
      })
    }
    if (rows.length < 2) return null
    rows.push({
      agent: "Итого",
      sessions: String(all.length),
      tokens: all.some((r) => r.tokensPending) ? "…" : fmtTokens(all.reduce((n, r) => n + r.tokens, 0)),
      cost: all.some((r) => r.tokensPending) ? "…" : fmtMoney(all.reduce((n, r) => n + r.cost, 0)),
      time: "",
    })
    return ui.table({
      columns: [
        { key: "agent", title: "Агент", width: "full", align: "start" },
        { key: "sessions", title: "Сессий", minW: 52, align: "end" },
        { key: "tokens", title: "Токены", minW: 60, align: "end" },
        { key: "cost", title: "Стоимость", minW: 60, align: "end" },
        { key: "time", title: "Время", minW: 56, align: "end" },
      ],
      rows: rows,
      rowKey: "agent",
      compact: true,
      striped: true,
    })
  }

  // --- График: токены/стоимость по агентам ---
  function agentChart(all: Row[], field: "tokens" | "cost") {
    const byAgent = new Map<string, number>()
    for (const r of all) {
      const k = r.agent || "—"
      byAgent.set(k, (byAgent.get(k) || 0) + (r as any)[field])
    }
    const entries = [...byAgent.entries()].filter((e) => e[1] > 0).sort((a, b) => b[1] - a[1])
    if (entries.length < 2) return null
    const color = field === "tokens" ? "accent" : "avatar-green"
    return ui.chart({
      kind: "bar",
      horizontal: true,
      labels: entries.map((e) => e[0]),
      series: [{
        name: field === "tokens" ? "токены" : "стоимость",
        values: entries.map((e) => e[1]),
        color: color,
      }],
      height: Math.min(220, 40 + entries.length * 30),
    })
  }

  // --- Экспорт отчёта ---
  function buildReport(all: Row[], rootId: string, titleOf: (id: string) => string): string {
    const lines: string[] = []
    lines.push("# Отчёт о субагентах")
    lines.push("_" + new Date().toLocaleString() + "_")
    lines.push("")
    for (const r of all) {
      const parent = r.parentId === rootId ? "текущая сессия" : titleOf(r.parentId)
      lines.push(
        `- **${r.title}** — ${r.agent || "—"} · ${r.provider}/${r.model} · ${r.meta.label} · ` +
        `${fmtElapsed(r.elapsed)} · ${fmtTokens(r.tokens)} ткн · ${fmtMoney(r.cost)}` +
        (parent ? ` · из: ${parent}` : ""),
      )
    }
    lines.push("")
    lines.push(
      `**Итого:** ${all.length} субагентов · ${fmtTokens(all.reduce((n, r) => n + r.tokens, 0))} ткн · ` +
      fmtMoney(all.reduce((n, r) => n + r.cost, 0)),
    )
    return lines.join("\n")
  }

  function sectionTitle(view: any, text: string, hint?: string, extra?: any) {
    return ui.row({ gap: 8, align: "center", w: "full" }, [
      ui.text("▮", { size: 11, color: "accent" }),
      ui.text(text, { weight: "semibold", size: 12, color: "text-strong" }),
      hint ? ui.text(hint, { size: 10, color: "text-weak" }) : null,
      ui.col({ grow: 1 }, []),
      extra || null,
    ].filter(Boolean))
  }

  function build(view: any, props: any) {
    const now = Date.now()
    const rootId = props.sessionId
    const q = searchEditor.Text().trim().toLowerCase()

    let all: Row[] = []
    const byId = new Map<string, any>()
    for (const s of Sessions.List()) {
      if (!s.parentId) continue
      byId.set(s.id, s)
      if (q && !String(s.title || "").toLowerCase().includes(q)) continue
      if (filter === "active" && (s.status || "idle") === "idle") continue
      if (filter === "errors" && (s.status || "idle") !== "error") continue
      const row = toRow(s, now)
      all.push(row)
    }
    // Уведомления о сменах статуса
    for (const r of all) notify(r)
    // Дозагрузка статистики для завершённых субагентов
    for (const r of all) ensureStats(r.id, r.status)

    const childrenMap = new Map<string, Row[]>()
    const detached: Row[] = []
    for (const r of all) {
      if (byId.has(r.parentId) || r.parentId === rootId) {
        if (!childrenMap.has(r.parentId)) childrenMap.set(r.parentId, [])
        childrenMap.get(r.parentId)!.push(r)
      } else {
        detached.push(r)
      }
    }

    const titleOf = (id: string) => {
      if (id === rootId) return "текущая сессия"
      const s = byId.get(id)
      return s ? s.title || id : id
    }

    // Строки дерева (ветви ├─ └─ │ как в дереве процессов)
    function branchPrefix(trail: boolean[], isLast: boolean): string {
      let s = ""
      for (const has of trail) s += has ? "│  " : "   "
      return s + (isLast ? "└─ " : "├─ ")
    }

    function renderRows(roots: Row[], selected: string, withBranches: boolean): any[] {
      const out: any[] = []
      function walk(r: Row, trail: boolean[], isLast: boolean, isRoot: boolean) {
        if (!(r.id in expanded)) expanded[r.id] = true
        const kids = (childrenMap.get(r.id) || []).sort(byActivity)
        const open = expanded[r.id] !== false
        const prefix = isRoot && !withBranches ? "" : branchPrefix(trail, isLast)
        out.push(agentRow(view, r, prefix, kids.length > 0, open, r.id === selected))
        if (kids.length && open) {
          kids.forEach((k, i) =>
            walk(k, trail.concat([!isLast]), i === kids.length - 1, false),
          )
        }
      }
      const sorted = roots.sort(byActivity)
      sorted.forEach((r, i) => walk(r, [], i === sorted.length - 1, true))
      return out
    }

    const rootKids = (childrenMap.get(rootId) || []).slice()
    if (!selectedId || !all.some((r) => r.id === selectedId)) {
      selectedId = rootKids.length ? rootKids.sort(byActivity)[0].id : ""
    }
    const selected = all.find((r) => r.id === selectedId) || null
    const detachedIds = new Set(detached.map((r) => r.id))

    const exportPill = ui.pill({
      text: "⧉ отчёт",
      onPress: view.Handler(() => {
        try {
          System.CopyText(buildReport(all, rootId, titleOf))
          Toast.Success("Отчёт скопирован", "markdown в буфере обмена")
        } catch (e) {
          Toast.Error("Не удалось скопировать", String(e))
        }
      }),
    })

    const body: any[] = []
    body.push(summaryCards(all))
    body.push(filterBar(view, all))

    // Корневой узел: текущая сессия, от которой растут ветви
    const rootSession = Sessions.List().find((s: any) => s.id === rootId)
    body.push(sectionTitle(view, "Связи субагентов", rootKids.length ? rootKids.length + " шт." : "нет дочерних", exportPill))
    body.push(
      ui.row(
        { gap: 6, align: "center", w: "full", px: 6, py: 5, fill: "accent-subtle", radius: 6 },
        [
          ui.text("●", { size: 10, color: "accent" }),
          ui.text(
            rootSession ? truncate(rootSession.title || rootId, 44) : "Текущая сессия",
            { size: 12, weight: "semibold", color: "text-strong" },
          ),
          ui.pill({ text: "текущая сессия", tone: "accent" }),
          ui.text(
            rootKids.length ? rootKids.length + " субагентов" : "без субагентов",
            { size: 10, color: "text-weak" },
          ),
        ],
      ),
    )
    const mainRows = renderRows(rootKids, selectedId, true)
    if (mainRows.length) {
      body.push(ui.col({ w: "full", gap: 1 }, mainRows))
    } else {
      body.push(
        ui.text(
          q || filter !== "all"
            ? "Под фильтр ничего не подошло."
            : "Пока нет дочерних сессий. Запустите задачу через субагента — появится здесь в реальном времени.",
          { size: 11, color: "text-weak" },
        ),
      )
    }
    if (selected && !detachedIds.has(selected.id)) {
      body.push(agentCard(view, selected, titleOf))
    }

    const timeline = gantt(all)
    if (timeline) {
      body.push(sectionTitle(view, "Таймлайн", "старт → финиш"))
      body.push(timeline)
    }

    const table = statsTable(all)
    if (table) {
      body.push(sectionTitle(view, "Статистика по агентам"))
      body.push(table)
    }

    const tokenChart = agentChart(all, "tokens")
    if (tokenChart) {
      body.push(sectionTitle(view, "Токены по агентам"))
      body.push(tokenChart)
    }
    if (all.reduce((n, r) => n + r.cost, 0) > 0) {
      const costChart = agentChart(all, "cost")
      if (costChart) {
        body.push(sectionTitle(view, "Стоимость по агентам"))
        body.push(costChart)
      }
    }

    // Лог событий
    body.push(
      sectionTitle(
        view,
        "Лог событий",
        showLog ? "последние " + Math.min(12, eventLog.length) : eventLog.length + " зап.",
        ui.pill({
          text: showLog ? "скрыть" : "показать",
          pressed: showLog,
          onPress: view.Handler(() => {
            showLog = !showLog
            changed.Fire()
          }),
        }),
      ),
    )
    if (showLog && eventLog.length) {
      const rows = eventLog.slice(-12).reverse().map((e) =>
        ui.row({ gap: 6, w: "full" }, [
          ui.text(fmtClock(e.t), { size: 9, color: "text-weaker" }),
          ui.text(e.glyph, { size: 9, color: e.color }),
          ui.text(truncate(e.text, 76), { size: 9, color: "text-weak" }),
        ]),
      )
      body.push(ui.col({ w: "full", gap: 2 }, rows))
    }

    if (detached.length) {
      body.push(sectionTitle(view, "Отсоединённые сессии", String(detached.length)))
      body.push(ui.col({ w: "full", gap: 1 }, renderRows(detached, selectedId, false)))
      if (selected && detachedIds.has(selected.id)) {
        body.push(agentCard(view, selected, titleOf))
      }
    }

    return ui.col({ w: "full", pad: 10, gap: 10 }, body)
  }

  ctx.AddPanel({
    id: "subagents",
    title: "Субагенты",
    description: "DSH-трекер: ветви, таймлайн, лог, статистика, графики, экспорт",
    order: 10,
    render: (view: any, props: any) =>
      view.Memo(
        "subagents",
        `${props.sessionId}:${changed.Version()}:${tick.Version()}:${searchEditor.Version()}`,
        () => build(view, props),
      ),
  })

  ctx.AddCommand({
    id: "panel",
    title: "Субагенты: открыть панель",
    run: () => Layout.OpenPanel("subagents"),
  })
})
