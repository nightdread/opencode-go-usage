// Jev Subagents — GUI-часть плагина jev-free-v2 (OpenCode Desktop)
// DSH-стиль: сводка, цветное дерево связей, карточка агента, статистика и графики.
import plugin from "@opencode/plugin"
import ui from "@opencode/ui"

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

  const changed = ctx.CreateSignal()
  const tick = ctx.CreateSignal()

  // Последний запущенный инструмент каждого субагента (из потока событий сервера)
  const lastTool = new Map<string, string>()

  // Статистика дочерних сессий, дозагружаемая с сервера после завершения агента:
  // Desktop считает usage только прочитанных сессий, поэтому для «завершённых»
  // сами запрашиваем GET /api/session/{id}/message и суммируем токены/стоимость.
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
    failed: boolean
  }
  const stats = new Map<string, Stats>()
  const fetching = new Set<string>()

  function ensureStats(id: string, status: string) {
    if (status === "busy" || stats.has(id) || fetching.has(id)) return
    fetching.add(id)
    task.spawn(async () => {
      const st: Stats = {
        tokens: 0, input: 0, output: 0, reasoning: 0, cache: 0, cost: 0,
        messages: 0, toolCalls: 0, tools: [], failed: false,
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
            const info = m && (m.info || m)
            if (info && (!info.role || info.role === "assistant")) {
              const t = info.tokens || {}
              st.input += t.input || 0
              st.output += t.output || 0
              st.reasoning += t.reasoning || 0
              st.cache += ((t.cache && t.cache.read) || 0) + ((t.cache && t.cache.write) || 0)
              st.tokens = st.input + st.output + st.reasoning + st.cache
              st.cost += info.cost || 0
            }
            const parts = (m && (m.parts || (m.info && m.info.parts))) || []
            for (const p of parts as any[]) {
              if (!p || p.type !== "tool") continue
              st.toolCalls++
              const name = p.tool || p.name || "tool"
              if (st.tools.length < 8) st.tools.push(String(name))
              lastTool.set(id, String(name))
            }
          }
        }
      } catch (e) {
        st.failed = true
      }
      stats.set(id, st)
      fetching.delete(id)
      changed.Fire()
    })
  }

  // Реактивность: изменения сессий, статусов и событий сообщений
  // (без allServers — удалённый плагин слушает только свой сервер)
  Sessions.Changed.Connect(() => changed.Fire())
  Server.OnEvent("session.updated").Connect(() => changed.Fire())
  Server.OnEvent("session.status").Connect(() => changed.Fire())
  Server.OnEvent("message.part.updated").Connect((ev: any) => {
    try {
      const data = ev && ev.data
      const part = (data && ((data.properties && data.properties.part) || data.part)) || null
      if (!part || part.type !== "tool") return
      const sid = part.sessionID || part.sessionId
      const st = part.state || {}
      const input = st.input || {}
      const title = st.title || input.command || input.filePath || input.pattern || part.tool
      if (sid && title) {
        lastTool.set(String(sid), String(title))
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
    if (st && !st.failed) {
      input = st.input; output = st.output; reasoning = st.reasoning
      cache = st.cache; tokens = st.tokens; cost = st.cost || cost
      messages = st.messages; toolCalls = st.toolCalls; tools = st.tools
    } else if (u) {
      input = u.input || 0; output = u.output || 0; reasoning = u.reasoning || 0
      cache = (u.cacheRead || 0) + (u.cacheWrite || 0)
      tokens = input + output + reasoning + cache
    }
    return {
      id: s.id,
      parentId: s.parentId || "",
      title: truncate(s.title || s.id, 44),
      agent: s.agent || "",
      model: s.usageModelId || s.modelId || "",
      provider: s.providerId || "",
      tool: lastTool.get(s.id) || "",
      tokens: tokens, input: input, output: output, reasoning: reasoning, cache: cache,
      cost: cost,
      messages: typeof messages === "number" ? messages : 0,
      toolCalls: toolCalls,
      tools: tools,
      tokensPending: !!(!st && status !== "busy"),
      elapsed: elapsed,
      status: status,
      meta: statusMeta(status),
    }
  }

  type Row = ReturnType<typeof toRow>

  function byActivity(a: Row, b: Row): number {
    const active = (r: Row) => (r.status === "idle" ? 0 : 1)
    return active(b) - active(a) || b.elapsed - a.elapsed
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
    const segs = shown.map((p) =>
      ui.col(
        { w: Math.max(2, Math.round((p[1] / r.tokens) * 100)) + "%", h: 8, fill: p[2], radius: 2 },
        [],
      ),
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
    if (r.tool) {
      body.push(ui.text("🔧 " + truncate(r.tool, 60), { size: 10, color: "text-weak" }))
    }
    if (r.tools.length) {
      body.push(ui.text("инструменты: " + r.tools.join(", "), { size: 10, color: "text-weaker" }))
    }
    const parentTitle = r.parentId ? titleOf(r.parentId) : ""
    if (parentTitle) {
      body.push(ui.text("родитель: " + truncate(parentTitle, 40), { size: 10, color: "text-weak" }))
    }
    body.push(
      ui.row({ gap: 6, w: "full" }, [
        ui.button({
          text: "→ сессия",
          size: "small",
          onPress: view.Handler(() => Tabs.Open({ sessionId: r.id })),
        }),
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

  function sectionTitle(text: string, hint?: string) {
    return ui.row({ gap: 8, align: "center", w: "full" }, [
      ui.text("▮", { size: 11, color: "accent" }),
      ui.text(text, { weight: "semibold", size: 12, color: "text-strong" }),
      hint ? ui.text(hint, { size: 10, color: "text-weak" }) : null,
    ].filter(Boolean))
  }

  function build(view: any, props: any) {
    const now = Date.now()
    const rootId = props.sessionId
    const all: Row[] = []
    const byId = new Map<string, any>()
    for (const s of Sessions.List()) {
      if (!s.parentId) continue
      const row = toRow(s, now)
      all.push(row)
      byId.set(s.id, s)
    }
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

    const body: any[] = []
    body.push(summaryCards(all))

    // Корневой узел: текущая сессия, от которой растут ветви
    const rootSession = Sessions.List().find((s: any) => s.id === rootId)
    body.push(sectionTitle("Связи субагентов", rootKids.length ? rootKids.length + " шт." : "нет дочерних"))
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
          "Пока нет дочерних сессий. Запустите задачу через субагента — появится здесь в реальном времени.",
          { size: 11, color: "text-weak" },
        ),
      )
    }
    if (selected && !detachedIds.has(selected.id)) {
      body.push(agentCard(view, selected, titleOf))
    }

    const table = statsTable(all)
    if (table) {
      body.push(sectionTitle("Статистика по агентам"))
      body.push(table)
    }

    const tokenChart = agentChart(all, "tokens")
    if (tokenChart) {
      body.push(sectionTitle("Токены по агентам"))
      body.push(tokenChart)
    }
    if (all.reduce((n, r) => n + r.cost, 0) > 0) {
      const costChart = agentChart(all, "cost")
      if (costChart) {
        body.push(sectionTitle("Стоимость по агентам"))
        body.push(costChart)
      }
    }

    if (detached.length) {
      body.push(sectionTitle("Отсоединённые сессии", String(detached.length)))
      body.push(ui.col({ w: "full", gap: 1 }, renderRows(detached, selectedId, false)))
      if (selected && detached.some((r) => r.id === selected.id)) {
        body.push(agentCard(view, selected, titleOf))
      }
    }

    return ui.col({ w: "full", pad: 10, gap: 10 }, body)
  }

  ctx.AddPanel({
    id: "subagents",
    title: "Субагенты",
    description: "DSH-трекер: дерево связей, карточки агентов, статистика и графики",
    order: 10,
    render: (view: any, props: any) =>
      view.Memo(
        "subagents",
        `${props.sessionId}:${changed.Version()}:${tick.Version()}`,
        () => build(view, props),
      ),
  })

  ctx.AddCommand({
    id: "panel",
    title: "Субагенты: открыть панель",
    run: () => Layout.OpenPanel("subagents"),
  })
})
