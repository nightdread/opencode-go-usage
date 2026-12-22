// Jev Subagents — GUI-часть плагина jev-free-v2 (OpenCode Desktop)
// Панель «Субагенты»: живой статус дочерних сессий (субагентов) текущей сессии.
import plugin from "@opencode/plugin"
import ui from "@opencode/ui"

const DOT = "●"

function fmtTokens(n: number): string {
  if (!n) return "0"
  if (n >= 1000000) return (n / 1000000).toFixed(1) + "M"
  if (n >= 1000) return (n / 1000).toFixed(n >= 10000 ? 0 : 1) + "k"
  return String(n)
}

function fmtElapsed(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000))
  if (s < 60) return s + "с"
  const m = Math.floor(s / 60)
  if (m < 60) return m + "м" + (s % 60 ? " " + (s % 60) + "с" : "")
  const h = Math.floor(m / 60)
  return h + "ч" + (m % 60 ? " " + (m % 60) + "м" : "")
}

function statusMeta(status: string): { color: string; label: string } {
  switch (status) {
    case "busy":
      return { color: "status-success", label: "работает" }
    case "waiting-permission":
      return { color: "status-warning", label: "ждёт разрешения" }
    case "waiting-question":
      return { color: "status-warning", label: "ждёт ответа" }
    case "error":
      return { color: "status-danger", label: "ошибка" }
    default:
      return { color: "text-weak", label: "завершён" }
  }
}

function truncate(text: string, max: number): string {
  const t = text.replace(/\s+/g, " ").trim()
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
  const stats = new Map<string, { tokens: number; cost: number; failed: boolean }>()
  const fetching = new Set<string>()

  function ensureStats(id: string, status: string) {
    if (status === "busy" || stats.has(id) || fetching.has(id)) return
    fetching.add(id)
    task.spawn(async () => {
      try {
        const res = await Server.RequestAsync("GET", "/api/session/" + encodeURIComponent(id) + "/message")
        let tokens = 0
        let cost = 0
        let failed = !res.ok
        if (res.ok) {
          const arr = Array.isArray(res.json) ? res.json : (res.json && res.json.data) || []
          for (const m of arr) {
            const info = m && (m.info || m)
            if (!info || (info.role && info.role !== "assistant")) continue
            const t = info.tokens || {}
            tokens +=
              (t.input || 0) + (t.output || 0) + (t.reasoning || 0) +
              ((t.cache && t.cache.read) || 0) + ((t.cache && t.cache.write) || 0)
            cost += info.cost || 0
          }
        }
        stats.set(id, { tokens: tokens, cost: cost, failed: failed })
        changed.Fire()
      } catch (e) {
        stats.set(id, { tokens: 0, cost: 0, failed: true })
      } finally {
        fetching.delete(id)
      }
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

  function toRow(s: any, now: number) {
    const status = s.status || (s.busy ? "busy" : "idle")
    const created = s.created || now
    const elapsed = s.busy ? now - created : (s.updated || now) - created
    const st = stats.get(s.id)
    const u = s.usage
    const tokens = st && !st.failed
      ? st.tokens
      : u ? (u.input || 0) + (u.output || 0) + (u.reasoning || 0) : 0
    const cost = st ? st.cost : s.cost || 0
    return {
      id: s.id,
      title: truncate(s.title || s.id, 46),
      agent: s.agent || "",
      model: s.usageModelId || s.modelId || "",
      tool: lastTool.get(s.id) || "",
      tokens: tokens,
      cost: cost,
      tokensPending: !!(!st && status !== "busy"),
      elapsed: elapsed,
      status: status,
      meta: statusMeta(status),
    }
  }

  function byActivity(a: any, b: any): number {
    const active = (r: any) => (r.status === "idle" ? 0 : 1)
    return active(b) - active(a) || b.elapsed - a.elapsed
  }

  function rowNode(view: any, r: any) {
    const info: any[] = []
    if (r.agent) info.push(ui.text(r.agent, { size: 10, color: "accent" }))
    if (r.model) info.push(ui.text(r.model, { size: 10, color: "text-weak" }))
    info.push(ui.text(fmtElapsed(r.elapsed), { size: 10, color: "text-weak" }))
    info.push(
      ui.text(
        r.tokensPending ? "ткн: …" : r.tokens ? fmtTokens(r.tokens) + " ткн" : "0 ткн",
        { size: 10, color: r.tokensPending ? "text-weak" : "text" },
      ),
    )
    if (r.cost) info.push(ui.text("$" + r.cost.toFixed(4), { size: 10, color: "text-weak" }))

    const lines: any[] = [
      ui.row({ gap: 6, align: "center", w: "full" }, [
        ui.text(DOT, { color: r.meta.color, size: 12 }),
        ui.text(r.title, { size: 12, weight: "semibold" }),
      ]),
      ui.row({ gap: 10, align: "center", w: "full" }, info),
      ui.text(r.meta.label, { size: 10, color: r.meta.color }),
    ]
    if (r.tool) {
      lines.push(ui.text("🔧 " + truncate(r.tool, 60), { size: 10, color: "text-weak" }))
    }

    return ui.col(
      { w: "full", pad: 8, gap: 3, fill: "surface-1", radius: 8 },
      [
        ui.col({ w: "full", gap: 3 }, lines),
        ui.row({ gap: 6, align: "center", w: "full" }, [
          ui.text(r.id, { size: 9, color: "text-weak" }),
          ui.button({
            text: "→ сессия",
            size: "small",
            onPress: view.Handler(() => Tabs.Open({ sessionId: r.id })),
          }),
        ]),
      ],
    )
  }

  function build(view: any, parentId: string) {
    const now = Date.now()
    const kids: any[] = []
    const others: any[] = []
    for (const s of Sessions.List()) {
      if (!s.parentId) continue
      const row = toRow(s, now)
      if (s.parentId === parentId) kids.push(row)
      else others.push(row)
    }
    kids.sort(byActivity)
    others.sort(byActivity)

    // Дозагрузка статистики для завершённых субагентов
    for (const r of kids.concat(others)) ensureStats(r.id, r.status)

    const active = kids.filter((r) => r.status !== "idle").length
    const children: any[] = []

    children.push(
      ui.row({ gap: 8, align: "center", w: "full" }, [
        ui.text("Субагенты", { weight: "semibold", size: 13 }),
        ui.text(
          active ? `${active} активных` : "нет активных",
          { size: 11, color: active ? "status-success" : "text-weak" },
        ),
      ]),
    )

    if (!kids.length && !others.length) {
      children.push(
        ui.text(
          "Пока нет дочерних сессий. Запустите задачу через субагента — она появится здесь в реальном времени.",
          { size: 11, color: "text-weak" },
        ),
      )
      return ui.col({ w: "full", pad: 10, gap: 8 }, children)
    }

    for (const r of kids) children.push(rowNode(view, r))

    if (others.length) {
      children.push(
        ui.button({
          text: (showOthers ? "▾ " : "▸ ") + `Другие сессии (${others.length})`,
          size: "small",
          onPress: view.Handler(() => {
            showOthers = !showOthers
            changed.Fire()
          }),
        }),
      )
      if (showOthers) {
        for (const r of others) children.push(rowNode(view, r))
      }
    }

    return ui.col({ w: "full", pad: 10, gap: 8 }, children)
  }

  ctx.AddPanel({
    id: "subagents",
    title: "Субагенты",
    description: "Живой статус дочерних сессий-субагентов",
    order: 10,
    render: (view: any, props: any) =>
      view.Memo(
        "subagents",
        `${props.sessionId}:${changed.Version()}:${tick.Version()}`,
        () => build(view, props.sessionId),
      ),
  })

  ctx.AddCommand({
    id: "panel",
    title: "Субагенты: открыть панель",
    run: () => Layout.OpenPanel("subagents"),
  })
})
