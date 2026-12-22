# jev-free-v2

Развёрнутый плагин OpenCode (серверная часть + GUI), работающий в
`~/.config/opencode/opencode.json` как `file:///home/nightdread/opencode-native/jev/v2`.

## Состав

- `index.mjs`, `groups.mjs`, `mixed.mjs`, `policy.mjs`, `retry.mjs` — серверная часть:
  роутинг моделей (jev-auto), группы провайдеров, retry/policy.
- `plugin.toml` + `init.ts` — **GUI-часть «Jev Subagents»**: живая панель субагентов
  в OpenCode Desktop (статусы, модель, время, токены, стоимость, переход в сессию).
  Токены и стоимость завершённых субагентов дозагружаются через
  `GET /api/session/{id}/message`.

## Установка GUI-части

Каталог подключается как локальный плагин; лоадер берёт `index.mjs` (server)
и `plugin.toml` (gui-experimental) из корня каталога.
