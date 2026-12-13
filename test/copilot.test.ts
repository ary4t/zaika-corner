import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MockLanguageModelV4 } from "ai/test";
import { runStaffCopilot } from "../agent/lib/copilot.ts";
import { customer } from "../agent/lib/orders.ts";
import { staff } from "../agent/lib/staff.ts";
import { openDemo, Store } from "../agent/lib/store.ts";
import { deskPost } from "../web/lib/desk.ts";

const usage = {
  inputTokens: { total: 10, noCache: 10, cacheRead: 0, cacheWrite: 0 },
  outputTokens: { total: 10, text: 10, reasoning: 0 },
};

test("offline staff copilot summarizes shift revenue, delays, and stock proposals safely without mutating state", async () => {
  const store = new Store(":memory:");
  await store.reset();

  await customer(store, "demo:A1", "e1", "1 chicken seekh pickup 8:30 pm GPay");
  await customer(store, "demo:A1", "e2", "haan");
  await customer(store, "demo:A2", "e3", "2 roti pickup 8:45 pm cash");
  await customer(store, "demo:A2", "e4", "haan");

  const orders0 = await store.list();
  const seekhOrder = orders0.find((o) =>
    o.lines?.some((l) => l.dish === "chicken seekh"),
  )!;
  const rotiOrder = orders0.find((o) =>
    o.lines?.some((l) => l.dish === "roti"),
  )!;

  await staff(store, "s1", `paid ${seekhOrder.id} v${seekhOrder.revision}`);
  await staff(store, "s2", `cooking ${rotiOrder.id} v${rotiOrder.revision}`);

  // Make rotiOrder overdue by 35 min
  const cookingOrder = (await store.list()).find((o) => o.id === rotiOrder.id)!;
  cookingOrder.cookingStartedAt = new Date(Date.now() - 35 * 60_000).toISOString();
  await store.save(cookingOrder);

  const [orders, stock, delays] = await Promise.all([
    store.list(),
    store.stock(),
    store.delayNotifications(),
  ]);

  // 1. Revenue & unpaid query
  const rev = await runStaffCopilot({
    prompt: "unpaid kitna hai?",
    orders,
    stock,
    delayNotifications: delays,
    mode: "offline",
  });
  assert.match(rev.answer, /Paid: ₹180/);
  assert.match(rev.answer, /Payment pending: ₹30/);
  assert.equal(rev.proposals.length, 1);
  assert.deepEqual(rev.proposals[0].payload, {
    type: "staff",
    command: "paid",
    id: cookingOrder.id,
    revision: cookingOrder.revision,
  });

  // 2. Stock update proposal preserves DB until executed
  const stockProp = await runStaffCopilot({
    prompt: "chicken seekh stock 12 kar do",
    orders,
    stock,
    delayNotifications: delays,
    mode: "offline",
  });
  assert.equal(stockProp.proposals.length, 1);
  assert.deepEqual(stockProp.proposals[0].payload, {
    type: "stock",
    dish: "chicken seekh",
    available: 12,
    expected: 0,
  });
  assert.equal((await store.stock())["chicken seekh"].available, 0);

  // 3. Delay alert query & order transition command
  const delayRes = await runStaffCopilot({
    prompt: "check overdue delays",
    orders,
    stock,
    delayNotifications: delays,
    mode: "offline",
  });
  assert.match(delayRes.answer, new RegExp(cookingOrder.id));
  assert.equal(delayRes.proposals[0].payload.type, "delays");

  const readyRes = await runStaffCopilot({
    prompt: `${cookingOrder.id} ready mark karo`,
    orders,
    stock,
    delayNotifications: delays,
    mode: "offline",
  });
  assert.deepEqual(readyRes.proposals[0].payload, {
    type: "staff",
    command: "ready",
    id: cookingOrder.id,
    revision: cookingOrder.revision,
  });

  await store.close();
});

test("AI staff copilot binds live expected values and drops invalid transition proposals", async () => {
  const store = new Store(":memory:");
  await store.reset();
  await customer(store, "demo:D1", "e1", "1 roti pickup");
  const draftOrder = (await store.list())[0];
  const [orders, stock, delays] = await Promise.all([
    store.list(),
    store.stock(),
    store.delayNotifications(),
  ]);

  const model = new MockLanguageModelV4({
    doGenerate: async () => ({
      content: [
        {
          type: "text" as const,
          text: JSON.stringify({
            answer: "Roti stock 30 par update karne ke liye confirm karein.",
            proposals: [
              // Invalid transition: cannot advance a draft to cooking
              { kind: "staff", orderId: draftOrder.id, command: "cooking" },
              // Valid stock update: server attaches live expected=20
              { kind: "stock", dish: "roti", available: 30 },
            ],
          }),
        },
      ],
      finishReason: { unified: "stop" as const, raw: "stop" },
      usage,
      warnings: [],
    }),
  });

  const result = await runStaffCopilot({
    prompt: "roti 30 karo",
    orders,
    stock,
    delayNotifications: delays,
    mode: "ai",
    model,
  });

  assert.equal(result.mode, "ai");
  assert.equal(result.proposals.length, 1);
  assert.deepEqual(result.proposals[0].payload, {
    type: "stock",
    dish: "roti",
    available: 30,
    expected: 20,
  });

  await store.close();
});

test("deskPost copilot obeys staff auth and confirmed proposals apply atomically", async (t) => {
  const cwd = process.cwd();
  const prevSqlite = process.env.ZAIKA_USE_SQLITE;
  const prevToken = process.env.ZAIKA_STAFF_TOKEN;
  const prevRemote = process.env.ZAIKA_ALLOW_REMOTE;
  process.env.ZAIKA_USE_SQLITE = "1";
  const dir = mkdtempSync(join(tmpdir(), "zaika-copilot-"));
  process.chdir(dir);
  const db = openDemo();
  await db.reset();

  t.after(async () => {
    await db.close();
    process.chdir(cwd);
    if (prevSqlite === undefined) delete process.env.ZAIKA_USE_SQLITE;
    else process.env.ZAIKA_USE_SQLITE = prevSqlite;
    if (prevToken === undefined) delete process.env.ZAIKA_STAFF_TOKEN;
    else process.env.ZAIKA_STAFF_TOKEN = prevToken;
    if (prevRemote === undefined) delete process.env.ZAIKA_ALLOW_REMOTE;
    else process.env.ZAIKA_ALLOW_REMOTE = prevRemote;
    rmSync(dir, { recursive: true, force: true });
  });

  const host = "127.0.0.1:3000";
  const url = "http://" + host + "/api/desk";

  // Protected when staff token is configured
  process.env.ZAIKA_STAFF_TOKEN = "copilot-secret";
  const unauth = await deskPost(
    new Request(url, {
      method: "POST",
      headers: { host, origin: "http://" + host, "content-type": "application/json" },
      body: JSON.stringify({
        type: "copilot",
        event: crypto.randomUUID(),
        prompt: "shift summary",
      }),
    }),
  );
  assert.equal(unauth.status, 401);

  const authHeaders = {
    host,
    origin: "http://" + host,
    "content-type": "application/json",
    authorization: "Bearer copilot-secret",
  };
  const ask = await deskPost(
    new Request(url, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({
        type: "copilot",
        event: crypto.randomUUID(),
        prompt: "chicken seekh stock 9 kar do",
        mode: "offline",
      }),
    }),
  );
  assert.equal(ask.status, 200);
  const askJson = (await ask.json()) as {
    copilot: { proposals: Array<{ payload: Record<string, unknown> }> };
  };
  assert.equal(askJson.copilot.proposals.length, 1);
  assert.equal((await db.stock())["chicken seekh"].available, 1);

  const apply = await deskPost(
    new Request(url, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({
        ...askJson.copilot.proposals[0].payload,
        event: crypto.randomUUID(),
      }),
    }),
  );
  assert.equal(apply.status, 200);
  assert.equal((await db.stock())["chicken seekh"].available, 9);
});
