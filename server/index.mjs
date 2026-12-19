import { summary } from "./stats.mjs";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";
import { isAbsolute } from "node:path";
const quota = {
  id: "openai-usage",
  methods: {
    go: {
      input: { type: "object" },
      output: { type: "object", additionalProperties: true },
    },
    jev: {
      input: { type: "object", properties: { sessionID: { type: "string" } } },
      output: { type: "object", additionalProperties: true },
    },
    limits: {
      input: { type: "object" },
      output: { type: "object", additionalProperties: true },
    },
  },
  events: {},
};
let cache,
  expires = 0,
  goCache,
  goExpires = 0;
async function credential(go) {
  if (go && process.env.OPENCODE_GO_API_KEY)
    return { key: process.env.OPENCODE_GO_API_KEY };
  const cli = process.env.USAGE_OPENCODE_BIN;
  if (!cli || !isAbsolute(cli)) return;
  const port = Number(process.env.USAGE_OPENCODE_PORT || 4096);
  if (!Number.isInteger(port) || port < 1 || port > 65535) return;
  const { stdout } = await promisify(execFile)(
    cli,
    ["--server", "http://127.0.0.1:" + port, "api", "credential.list"],
    { cwd: process.env.HOME, timeout: 8000 },
  );
  const data = JSON.parse(stdout);
  const item = (data.data ?? data).find(
    (x) => x.integrationID === (go ? "opencode-go" : "openai") && x.active,
  );
  return typeof item?.value === "string" ? JSON.parse(item.value) : item?.value;
}
async function read(go = false) {
  const a = await credential(go);
  if (go) {
    if (!a?.key) return { status: 401 };
    const res = await fetch("https://opencode.ai/inference/go/v1/usage", {
      headers: { Authorization: "Bearer " + a.key },
      redirect: "error",
      signal: AbortSignal.timeout(10000),
    });
    if (!res.ok) return { status: res.status };
    const { usage } = await res.json(),
      out = { status: 200 };
    for (const key of ["rolling", "weekly", "monthly"]) {
      const w = usage?.[key];
      if (Number.isFinite(w?.percent))
        out[key] = {
          percent: w.percent,
          resetsAt: w.resetsAt,
          status: w.status,
        };
    }
    return out;
  }
  if (!a?.access || a.methodID === "chatgpt-token-sharing")
    return { status: 401 };
  const headers = { Authorization: "Bearer " + a.access };
  if (a.metadata?.accountID)
    headers["ChatGPT-Account-Id"] = a.metadata.accountID;
  const r = await fetch("https://chatgpt.com/backend-api/wham/usage", {
    headers,
    redirect: "error",
    signal: AbortSignal.timeout(10000),
  });
  if (!r.ok) return { status: r.status };
  const rate = (await r.json()).rate_limit;
  const result = { status: 200 };
  for (const w of [rate?.primary_window, rate?.secondary_window]) {
    const key =
      w?.limit_window_seconds === 18000
        ? "rolling"
        : w?.limit_window_seconds === 604800
          ? "weekly"
          : null;
    if (key && Number.isFinite(w.used_percent))
      result[key] = {
        percent: w.used_percent,
        resetsAt: new Date(w.reset_at * 1000).toISOString(),
      };
  }
  return result;
}
async function sessionStats(input) {
  const id = input?.sessionID;
  if (!process.env.JEV_ROUTE_LOG) return { unavailable: true };
  const stats = await summary(undefined, undefined, id);
  if (stats.chat && /^ses_[a-zA-Z0-9_-]+$/.test(id)) {
    try {
      const { stdout } = await promisify(execFile)(
        "/usr/bin/python3",
        [fileURLToPath(new URL("./model_tokens.py", import.meta.url)), id],
        { timeout: 3000 },
      );
      stats.chat.tokens = JSON.parse(stdout);
    } catch {
      stats.chat.tokens = null;
    }
  }
  return stats;
}
export default {
  id: "jev-usage",
  async setup(ctx) {
    await ctx.rpc.register(quota, {
      jev: sessionStats,
      go: async () => {
        if (!goCache || Date.now() > goExpires) {
          goExpires = Date.now() + 50000;
          goCache = read(true).catch(() => ({ status: 503 }));
        }
        return goCache;
      },
      limits: async () => {
        if (!cache || Date.now() > expires) {
          expires = Date.now() + 50000;
          cache = read().catch(() => ({ status: 503 }));
        }
        return cache;
      },
    });
  },
};
