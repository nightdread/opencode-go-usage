import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import vm from "node:vm";
import { summary } from "../server/stats.mjs";
import plugin from "../server/index.mjs";

test("manifest and server expose the same plugin", async () => {
  const pkg = JSON.parse(readFileSync("package.json"));
  const manifest = readFileSync(pkg.exports["./gui-experimental"], "utf8");
  assert.ok(manifest.includes('id = "' + plugin.id + '"'));
  assert.ok(manifest.includes('version = "' + pkg.version + '"'));
  await plugin.setup({
    rpc: {
      register: (spec, methods) => {
        assert.equal(spec.id, "openai-usage");
        assert.deepEqual(Object.keys(methods).sort(), ["go", "jev", "limits"]);
      },
    },
  });
});

test("session scope, retries, costs and missing historical scores", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "jev-"));
  t.after(() => rmSync(dir, { recursive: true }));
  const path = join(dir, "routes");
  const now = new Date();
  writeFileSync(
    path,
    [
      { kind: "usage", usd: 0.01, input: 20, output: 2 },
      { tier: "regular" },
      { session: "B" },
      { kind: "retry", id: "second" },
    ]
      .map((row) =>
        JSON.stringify({
          time: now,
          session: "A",
          kind: "auto",
          id: "first",
          sessionMeter: true,
          ...row,
        }),
      )
      .join("\n"),
  );
  const a = await summary(path, now, "A"),
    b = await summary(path, now, "B");
  assert.equal(a.chat.tasks, 1);
  assert.equal(a.chat.attempts, 2);
  assert.equal(a.chat.billing.input, 20);
  assert.equal(b.chat.billing.input, 0);
  assert.equal(a.last.model, "second");
  assert.equal(b.last.tier, "unknown");
  assert.deepEqual(a.tiers, b.tiers);
  assert.equal(a.today, b.today);
});

test("four desktop pills and no stale session data", async () => {
  const pills = [],
    mod = {},
    meter = { percent: 12 },
    quota = { status: 200, rolling: meter, weekly: meter, monthly: meter };
  const replies = {
    go: quota,
    limits: quota,
    jev: {
      today: 0,
      week: 0,
      month: 0,
      zen: 1,
      go: 0,
      openai: 0,
      input: 20,
      output: 2,
      top: [],
      last: {
        time: new Date().toISOString(),
        tier: "simple",
        model: "test",
        group: "zen",
      },
    },
  };
  const signal = { Connect() {} };
  const services = {
    Server: {
      Connected: signal,
      RpcAsync: async (_, m) => ({ ok: true, json: { output: replies[m] } }),
    },
    Servers: { Current: () => "example" },
    Sessions: { Routed: () => ({ id: "A" }), RoutedChanged: signal },
  };
  vm.runInNewContext(readFileSync("gui/init.js", "utf8"), {
    module: mod,
    require: () => ({ defineWindow: (f) => f }),
    setInterval() {},
  });
  mod.exports({
    AddComposerPill: (p) => pills.push(p),
    CreateSignal: () => ({ Fire() {} }),
    GetService: (n) => services[n],
  });
  await new Promise((resolve) => setImmediate(resolve));
  const labels = pills.map((p) => p.show({ sessionId: "A" }).label);
  assert.deepEqual(labels, [
    "Go 5ч 12% · нед 12% · мес 12%",
    "OpenAI 5ч 12% · нед 12%",
    "Jev $0.000000",
    "Ⅰ · test",
  ]);
  assert.equal(pills[3].show({ sessionId: "B" }), undefined);
});
