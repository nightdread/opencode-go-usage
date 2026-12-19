import { group } from "./groups.mjs";
import { createReadStream } from "node:fs";
import { createInterface } from "node:readline";
const date = new Intl.DateTimeFormat("sv-SE", { timeZone: "Europe/Minsk" });
export async function summary(
  path = process.env.JEV_ROUTE_LOG,
  now = new Date(),
  sessionID,
) {
  const today = date.format(now),
    week = date.format(new Date(+now - 6 * 86400000)),
    month = today.slice(0, 7);
  const s = {
    today: 0,
    week: 0,
    month: 0,
    calls: 0,
    input: 0,
    output: 0,
    goFree: 0,
    switched: { zen: 0, goFree: 0, go: 0, openai: 0 },
    zen: 0,
    go: 0,
    openai: 0,
    retries: 0,
    fallback: 0,
    missing: 0,
  };
  const models = new Map();
  const chat = {
    tasks: 0,
    tiers: { simple: 0, regular: 0, complex: 0, unknown: 0 },
    attempts: 0,
  };
  const billing = (chat.billing = {
    input: 0,
    output: 0,
    usd: 0,
    calls: 0,
    partial: false,
  });
  const attempts = new Map();
  function countModel(r) {
    const pool = group(r),
      key = pool + "/" + r.id;
    if (!attempts.has(key))
      attempts.set(key, { group: pool, id: r.id, count: 0 });
    attempts.get(key).count++;
    chat.attempts++;
  }
  s.tiers = { simple: 0, regular: 0, complex: 0, unknown: 0 };

  for await (const line of createInterface({ input: createReadStream(path) })) {
    let r;
    try {
      r = JSON.parse(line);
    } catch {
      continue;
    }
    if (
      !["usage", "auto", "primary", "retry"].includes(r.kind) ||
      !Number.isFinite(Date.parse(r.time))
    )
      continue;
    const day = date.format(new Date(r.time));
    if (day > today) continue;
    if (r.kind === "usage") {
      if (sessionID && r.session === sessionID) {
        if ([r.input, r.output, r.usd].every(Number.isFinite)) {
          billing.calls++;
          billing.input += r.input;
          billing.output += r.output;
          billing.usd += r.usd;
        } else billing.partial = true;
      }
      s.since ??= day;
      if (Number.isFinite(r.usd)) {
        if (day >= week) s.week += r.usd;
        if (day.startsWith(month)) s.month += r.usd;
        if (day === today) {
          s.today += r.usd;
          s.calls++;
          s.input += r.input;
          s.output += r.output;
        }
      } else if (day === today) s.missing++;
      continue;
    }
    const tier = ["simple", "regular", "complex"].includes(r.tier)
      ? r.tier
      : "unknown";
    if (r.kind === "retry") {
      if (s.last && sessionID === r.session && r.id && group(r)) {
        s.last.model = r.id;
        s.last.group = group(r);
        s.last.retries++;
        countModel(r);
      }
    } else if (group(r) && r.id) {
      if (sessionID && sessionID === r.session) {
        if (!r.sessionMeter) billing.partial = true;
        chat.tasks++;
        chat.tiers[tier]++;
        countModel(r);
        s.last = {
          tier,
          time: r.time,
          initial: r.id,
          model: r.id,
          group: group(r),
          retries: 0,
        };
      }
      if (day === today) s.tiers[tier]++;
    }
    if (day !== today) continue;
    if (r.kind === "retry") {
      s.retries++;
      if (group(r)) s.switched[group(r)]++;
      continue;
    }
    if (r.reason !== "jev") s.fallback++;
    const key = group(r);
    if (!key || !r.id) continue;
    s[key]++;
    models.set(r.id, (models.get(r.id) ?? 0) + 1);
  }
  s.top = [...models].sort((a, b) => b[1] - a[1]).slice(0, 3);
  if (s.last)
    s.chat = {
      ...chat,
      models: [...attempts.values()].sort((a, b) => b.count - a.count),
    };
  return s;
}
