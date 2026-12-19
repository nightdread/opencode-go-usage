const plugin = require("@opencode/plugin");
module.exports = plugin.defineWindow((ctx) => {
  const Server = ctx.GetService("Server"),
    Servers = ctx.GetService("Servers"),
    Sessions = ctx.GetService("Sessions");
  const changed = ctx.CreateSignal();
  let target,
    go,
    ai,
    data,
    refreshAt = 0;
  const usage = () => go,
    limits = () => ai,
    stats = () => data;
  const when = (value) => {
    const date = new Date(Date.parse(value.resetsAt) + 10800000);
    if (!Number.isFinite(date.getTime())) return "";
    const s = date.toISOString();
    return s.slice(8, 10) + "." + s.slice(5, 7) + " " + s.slice(11, 16);
  };
  function poll() {
    const session = Sessions.Routed(),
      server = Servers.Current();
    if (!session?.id || !server) {
      if (target) {
        target = null;
        go = ai = data = undefined;
        changed.Fire();
      }
      return;
    }
    if (target?.id !== session.id || target.server !== server) {
      if (target?.server !== server) {
        go = ai = undefined;
        refreshAt = 0;
      }
      target = { id: session.id, server, busy: {} };
      data = undefined;
      changed.Fire();
    }
    const current = target;
    async function fetchStat(method, apply) {
      if (current.busy[method]) return;
      current.busy[method] = true;
      let result = null;
      try {
        const r = await Server.RpcAsync(
          "openai-usage",
          method,
          method === "jev" ? { sessionID: current.id } : {},
          { server, directory: session.directory },
        );
        if (r.ok) result = r.json?.output ?? r.json?.data?.output ?? null;
      } catch {}
      current.busy[method] = false;
      if (current === target) {
        apply(result);
        changed.Fire();
      }
    }
    if (Date.now() >= (current.nextStats || 0))
      fetchStat("jev", (v) => {
        data = v;
        current.nextStats = Date.now() + (v && !v.unavailable ? 0 : 50000);
      });
    if (Date.now() >= refreshAt || go === undefined || ai === undefined) {
      refreshAt = Date.now() + 60000;
      fetchStat("go", (v) => {
        go = v?.status === 200 ? v : null;
      });
      fetchStat("limits", (v) => {
        ai = v?.status === 200 ? v : null;
      });
    }
  }
  Sessions.RoutedChanged.Connect(poll);
  Server.Connected.Connect(poll);
  setInterval(poll, 6000);
  poll();
  function pill(spec) {
    ctx.AddComposerPill({
      id: spec.id,
      show(props) {
        if (
          !target ||
          target.id !== props.sessionId ||
          target.server !== Servers.Current()
        )
          return;
        return spec.show();
      },
    });
  }
  const METERS = [
    ["rolling", "pill.short.five", "row.five"],
    ["weekly", "pill.short.week", "row.week"],
    ["monthly", "pill.short.month", "row.month"],
  ];
  const labels = {
    "pill.title": "Использование OpenCode Go (5-часовое окно / неделя / месяц)",
    "pill.short.five": "5ч",
    "pill.short.week": "нед",
    "pill.short.month": "мес",
    "row.five": "5-часовое окно",
    "row.week": "Недельный лимит",
    "row.month": "Месячный лимит",
    "row.reset": "сброс",
    "pill.nodata": "Go: нет данных",
  };
  const t = (k) => labels[k];
  const tone = (u) => {
    const peak = Math.max(...METERS.map(([key]) => u?.[key]?.percent ?? 0));
    return peak > 85 ? "danger" : peak > 65 ? "warning" : "success";
  };

  pill({
    id: "usage",
    show: () => {
      const u = usage();
      if (!u) return;
      return {
        label:
          "Go " +
          METERS.map(
            ([meter, short]) => `${t(short)} ${u[meter]?.percent ?? "?"}%`,
          ).join(" · "),
        tone: tone(u),
        title: t("pill.title"),
        rows: METERS.map(([key, , row]) => ({
          id: key,
          label: t(row) + ": " + (u[key]?.percent ?? "?") + "%",
          tone: u[key]?.status === "rate-limited" ? "danger" : "success",
          // 5-часовое окно сбрасывается сегодня — достаточно времени; неделя и месяц — всегда с датой.
          detail: u[key]?.resetsAt
            ? t("row.reset") + " " + when(u[key], key !== "rolling")
            : "",
          icon: u[key]?.status === "rate-limited" ? "circle-x" : "circle-check",
        })),
      };
    },
  });
  pill({
    id: "openai",
    show: () => {
      if (!limits()) return;
      const u = limits() ?? {};
      const title = "OpenAI · OpenCode";
      const windows = METERS.slice(0, 2);
      if (!u.rolling && !u.weekly) return;
      return {
        label:
          "OpenAI " +
          windows
            .map(([k, key]) => t(key) + " " + (u[k]?.percent ?? "—") + "%")
            .join(" · "),
        tone: tone(u),
        title,
        rows: windows.map(([k, , row]) => ({
          id: k,
          label: t(row) + ": " + (u[k]?.percent ?? "—") + "%",
          tone: tone({ [k]: u[k] }),
          detail: u[k]?.resetsAt
            ? t("row.reset") + " " + when(u[k], k !== "rolling")
            : "",
          icon: (u[k]?.percent ?? 0) >= 100 ? "circle-x" : "circle-check",
        })),
      };
    },
  });
  const usd = (n) => "$" + n.toFixed(6);
  pill({
    id: "jev",
    order: 2,
    show: () => {
      const s = stats();
      if (s === undefined) return;
      if (!s || s.unavailable) return;
      const total = s.zen + (s.goFree ?? 0) + s.go + s.openai;
      const share = (key, label) => {
        const n = s[key] ?? 0;
        const retries = s.switched?.[key] ?? 0;
        return {
          id: key,
          label,
          detail:
            n +
            " · " +
            (total ? Math.round((n * 100) / total) : 0) +
            "%" +
            (retries ? " · повторов " + retries : ""),
        };
      };
      const row = (id, label, detail) => ({
        id,
        label,
        detail: String(detail),
      });
      const t = s.tiers;
      const graded = t ? t.simple + t.regular + t.complex : 0;
      const breakdown = (key, label) =>
        row(
          key,
          label,
          t[key] +
            (graded ? " · " + Math.round((t[key] * 100) / graded) + "%" : ""),
        );
      return {
        label: "Jev " + usd(s.today),
        title: "Jev · расходы с " + (s.since ?? "—") + " · Минск",
        tone: s.missing ? "warning" : "success",
        rows: [
          row("today", "Сегодня", usd(s.today)),
          row("week", "За 7 дней", usd(s.week)),
          row("month", "С начала месяца", usd(s.month)),
          row("calls", "TypeSafe сегодня", s.calls + " запр."),
          row(
            "tokens",
            "Токены · вход / выход",
            s.input.toLocaleString("ru") +
              " / " +
              s.output.toLocaleString("ru"),
          ),
          row("routes", "Выборы сегодня", total),
          ...(t
            ? [
                row("graded", "С оценкой сегодня", graded),
                breakdown("simple", "Простые"),
                breakdown("regular", "Средние"),
                breakdown("complex", "Сложные"),
                row("unknown", "Без оценки", t.unknown),
              ]
            : []),
          share("zen", "Zen Free"),
          share("goFree", "Go Free"),
          share("go", "Go · подписка"),
          share("openai", "OpenAI"),
          row("fallback", "Без решения Jev", s.fallback),
          row("retries", "Смена при ошибке", s.retries),
          ...s.top.map(([name, count], i) =>
            row("top" + i, name, count + " ×"),
          ),
          ...(s.missing
            ? [row("missing", "Без данных о токенах", s.missing)]
            : []),
        ],
      };
    },
  });
  pill({
    id: "jev-last",
    order: 3,
    show: () => {
      const data = stats();
      if (!data) return;
      const last = data.last;
      if (!last) return;
      const tier = {
        simple: "Простая",
        regular: "Средняя",
        complex: "Сложная",
        unknown: "Без оценки",
      }[last.tier];
      const shortTier = {
        simple: "Ⅰ",
        regular: "Ⅱ",
        complex: "Ⅲ",
        unknown: "",
      }[last.tier];
      const shortModel = last.model
        .replace(/-free$/i, "")
        .replace(/^nemotron-([0-9.]+)-lightning$/i, "Nemotron")
        .replace(/^gpt-([0-9.]+)-sol-ultrafast$/i, "GPT $1")
        .replace(/^qwen([0-9.]+)-flash$/i, "Qwen $1");
      const providers = {
        zen: "Zen Free",
        goFree: "Go Free",
        go: "Go",
        openai: "OpenAI",
      };
      const provider = providers[last.group];
      const chat = data.chat;
      const share = (count, total) =>
        count + " · " + Math.round((count * 100) / total) + "%";
      const bill = chat?.billing;
      const fmt = (n) => n.toLocaleString("ru-RU");
      const costRows = bill?.calls
        ? [
            {
              id: "chat-usd",
              label: "Расходы Jev ≈",
              detail: "$" + bill.usd.toFixed(8),
            },
            {
              id: "chat-total",
              label: "Токены Jev",
              detail: fmt(bill.input + bill.output),
            },
            {
              id: "chat-io",
              label: "Вход / выход",
              detail: fmt(bill.input) + " / " + fmt(bill.output),
            },
            ...(bill.partial
              ? [
                  {
                    id: "chat-partial",
                    label: "Учёт Jev",
                    detail: "Частичные данные",
                    tone: "warning",
                  },
                ]
              : []),
          ]
        : [
            {
              id: "chat-empty",
              label: "Расходы и токены Jev",
              detail: "Нет данных",
            },
          ];
      const usage = chat?.tokens;
      const names = { opencode: "Zen", "opencode-go": "Go", openai: "OpenAI" };
      const tokenRows = usage?.models?.length
        ? [
            {
              id: "models-total",
              label: "Токены моделей с кэшем",
              detail: fmt(usage.total),
            },
            ...usage.models.map((m, i) => ({
              id: "tokens-" + i,
              label: m.id,
              detail: [names[m.provider] ?? m.provider, fmt(m.total)]
                .filter(Boolean)
                .join(" · "),
            })),
            ...(usage.missing
              ? [
                  {
                    id: "tokens-missing",
                    label: "Ответов без данных",
                    detail: String(usage.missing),
                    tone: "warning",
                  },
                ]
              : []),
          ]
        : [
            {
              id: "models-total",
              label: "Токены моделей",
              detail: "Нет данных",
            },
          ];
      const sessionRows = chat?.tasks
        ? [
            ...tokenRows,
            ...costRows,
            {
              id: "tasks",
              label: "Задач за сессию",
              detail: String(chat.tasks),
            },
            ...Object.entries({
              simple: "Простые",
              regular: "Средние",
              complex: "Сложные",
              unknown: "Без оценки",
            })
              .filter(([key]) => key !== "unknown" || chat.tiers.unknown)
              .map(([key, label]) => ({
                id: "chat-" + key,
                label,
                detail: share(chat.tiers[key], chat.tasks),
              })),
            {
              id: "attempts",
              label: "Попыток по моделям",
              detail: String(chat.attempts),
            },
            ...chat.models.map((m, i) => ({
              id: "chat-model-" + i,
              label: m.id,
              detail:
                providers[m.group] + " · " + share(m.count, chat.attempts),
            })),
          ]
        : [];
      const time = when({ resetsAt: last.time });
      return {
        label: [
          shortTier,
          shortModel.length > 10
            ? shortModel.split("-")[0].slice(0, 10)
            : shortModel,
        ]
          .filter(Boolean)
          .join(" · "),
        title: "Jev · последний запрос в этом чате",
        rows: [
          { id: "time", label: "Минск", detail: time },
          { id: "tier", label: "Сложность", detail: tier },
          ...(last.retries
            ? [
                { id: "initial", label: "Первый выбор", detail: last.initial },
                {
                  id: "changes",
                  label: "Переключений",
                  detail: String(last.retries),
                },
              ]
            : []),
          { id: "model", label: provider, detail: last.model },
          ...sessionRows,
        ],
      };
    },
  });
});
