# OpenCode Go Usage

Desktop usage pills for OpenCode Go, OpenAI and Jev. Version 0.2.0 targets the Psychoscript interface in OpenCode Desktop 2.6.4 (contract 1.15). For the older Electron GUI, keep version 0.1.1.

## Setup

Install the package on the OpenCode server:

```sh
opencode plugin add @nightdread/opencode-go-usage
```

Set the relevant environment variables for the server process, then restart it.

- **Go** — supply `OPENCODE_GO_API_KEY` through the server environment or use the saved credential option below.
- **Saved Go and OpenAI credentials** — set `USAGE_OPENCODE_BIN` to the absolute path of a trusted OpenCode CLI. The plugin runs `api credential.list` against the loopback server on port 4096 (override with `USAGE_OPENCODE_PORT`). The CLI must already have access. OpenAI requires an active ChatGPT OAuth login. No Codex installation is required.
- **Jev** — set `JEV_ROUTE_LOG` to the absolute path of a compatible JSONL routing log. This package displays routing statistics and does not install a router. For per-model totals the optional Python 3 helper at `/usr/bin/python3` reads the OpenCode 2.x session_message table in read-only mode under XDG_DATA_HOME or ~/.local/share.

Use only on a trusted single-user server. The server reads credentials locally and sends the relevant credential to the Go or ChatGPT usage endpoint. The desktop receives usage summaries over the openai-usage RPC. Anyone with access to that RPC can request session statistics. Never commit keys or logs.

## Desktop

Enable **Jev Usage** and review the server-rpc permission. If the server already provides the compatible openai-usage RPC, install only the GUI. Extract jev-usage-0.2.0.zip into ~/.config/opencode/plugins/ so that jev-usage/plugin.toml and jev-usage/init.js sit together. Restart Desktop and open a session on the configured server. Avoid installing duplicate copies.

The Go and OpenAI pills refresh about once a minute. Jev refreshes about every six seconds. Only available data is shown. Labels are in Russian and time is displayed in Minsk time.

- Jev shows daily, seven-day and monthly routing estimates, provider groups, retries and difficulty.
- The session pill shows the last routed model and difficulty (Ⅰ simple, Ⅱ regular, Ⅲ complex). Its menu separates router tokens from model totals including reasoning and cache reads/writes. A retry counts as an attempt, not a new task.
- The log reader accepts usage rows with input, output and usd, auto/primary rows with id, providerID and tier, and retry rows with the replacement model. Include ISO time and session on every row. Set sessionMeter to true on metered routes. Missing scores remain unknown.

Run `npm test` with Node.js 24 or newer. No GUI compilation is needed.

---

## Jev Subagents — живой трекер субагентов (0.1.0)

Каталог [`jev-free-v2/`](jev-free-v2/) содержит развёрнутый роутинг-плагин
`jev-free-v2` и его новую GUI-часть **Jev Subagents**: панель в OpenCode Desktop
со статусами дочерних сессий-субагентов (агент, модель, время работы, токены,
стоимость, последний инструмент), кнопкой перехода в сессию и секцией
«Другие сессии». Токены/стоимость завершённых субагентов дозагружаются с сервера
автоматически. Включается в Settings → Extensions → Plugins.
