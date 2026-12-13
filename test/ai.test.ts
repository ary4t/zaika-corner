import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MockLanguageModelV4 } from "ai/test";
import {
  aiStatus,
  ExtractionError,
  extractOrder,
  resolveGroqKey,
} from "../agent/lib/extract.ts";
import { customer } from "../agent/lib/orders.ts";
import { openDemo, Store, type Order, type Stock } from "../agent/lib/store.ts";
import { buildVoicePrompt } from "../agent/lib/voice.ts";
import { deskGet, deskPost } from "../web/lib/desk.ts";

const usage = {
  inputTokens: {
    total: 10,
    noCache: 10,
    cacheRead: 0,
    cacheWrite: 0,
  },
  outputTokens: {
    total: 10,
    text: 10,
    reasoning: 0,
  },
};

function jsonResult(payload: object) {
  return {
    content: [{ type: "text" as const, text: JSON.stringify(payload) }],
    finishReason: { unified: "stop" as const, raw: "stop" },
    usage,
    warnings: [],
  };
}

test("server reads Groq key privately without exposing it", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "zaika-env-"));
  const previous = process.env.GROQ_API_KEY;
  delete process.env.GROQ_API_KEY;
  t.after(() => {
    if (previous === undefined) delete process.env.GROQ_API_KEY;
    else process.env.GROQ_API_KEY = previous;
    rmSync(dir, { recursive: true, force: true });
  });

  assert.equal(aiStatus(dir).configured, false);
  writeFileSync(join(dir, ".env.local"), 'GROQ_API_KEY="secret-test-key"\n');
  assert.equal(resolveGroqKey(dir), "secret-test-key");
  const status = aiStatus(dir);
  assert.equal(status.configured, true);
  assert.equal(JSON.stringify(status).includes("secret-test-key"), false);
});

test("AI extraction handles free-form Hinglish pickup, per-dish notes, and ambiguous edits", async () => {
  const store = new Store(":memory:");
  await store.reset();
  let calls = 0;

  const model = new MockLanguageModelV4({
    doGenerate: async ({ prompt }) => {
      calls++;
      const text = JSON.stringify(prompt);
      if (text.includes("do chicken biryani")) {
        return jsonResult({
          lines: [{ dish: "chicken biryani", qty: 2, note: "no spice" }],
          mode: "pickup",
          time: "8:45 pm",
        });
      }
      if (text.includes("chaar roti aur")) {
        return jsonResult({
          edit: { action: "add" },
          lines: [{ dish: "roti", qty: 4, note: "extra crispy" }],
        });
      }
      if (text.includes("thoda kam kar do")) {
        return jsonResult({ edit: { action: "clarify" } });
      }
      return jsonResult({});
    },
  });

  const send = async (event: string, text: string) => {
    const orders = await store.list("C1");
    const pending = orders.find((o) => o.status === "draft");
    const extracted = await extractOrder({ text, pending, model });
    return customer(store, "C1", event, text, "WhatsApp", extracted);
  };

  const first = await send(
    "1",
    "Bhaiya do chicken biryani kam mirch, pickup 8:45 pm",
  );
  assert.match(first, /₹440/);

  const second = await send("2", "chaar roti aur laga do, note: extra crispy");
  assert.match(second, /₹500/);
  assert.match(second, /2 × chicken biryani \(no spice\)/);
  assert.match(second, /4 × roti \(extra crispy\)/);

  const beforeAmbiguous = (await store.list("C1"))[0];
  assert.equal(beforeAmbiguous.total, 50000);
  assert.equal((await store.stock()).roti.available, 20);

  const ambiguous = await send("3", "thoda kam kar do");
  assert.match(ambiguous, /Kaunsi dish/);
  assert.deepEqual((await store.list("C1"))[0], beforeAmbiguous);

  const reQuoted = await send("4", "haan");
  assert.match(reQuoted, /₹500/);
  assert.match(reQuoted, /Confirm\?/);

  const confirmed = await send("5", "haan");
  assert.match(confirmed, /confirmed/);
  assert.match(confirmed, /₹500/);
  assert.equal(calls, 3);
  assert.equal((await store.stock())["chicken biryani"].available, 18);
  assert.equal((await store.stock()).roti.available, 16);
  await store.close();
});

test("extractOrder classifies provider timeouts cleanly", async () => {
  const slowModel = new MockLanguageModelV4({
    doGenerate: ({ abortSignal }) =>
      new Promise((_, reject) => {
        const timer = setTimeout(() => reject(new Error("late")), 500);
        abortSignal?.addEventListener(
          "abort",
          () => {
            clearTimeout(timer);
            reject(abortSignal.reason ?? new DOMException("Timed out", "TimeoutError"));
          },
          { once: true },
        );
      }),
  });

  await assert.rejects(
    () =>
      extractOrder({
        text: "2 chicken biryani pickup 8:45 pm",
        model: slowModel,
        timeoutMs: 25,
      }),
    (error: unknown) =>
      error instanceof ExtractionError && error.kind === "timeout",
  );
});

test("desk API supports opt-in AI mode, preserves draft on timeout, and retries safely", async (t) => {
  const cwd = process.cwd();
  const prevSqlite = process.env.ZAIKA_USE_SQLITE;
  process.env.ZAIKA_USE_SQLITE = "1";
  const directory = mkdtempSync(join(tmpdir(), "zaika-ai-web-"));
  process.chdir(directory);
  const db = openDemo();
  await db.reset();
  t.after(async () => {
    await db.close();
    process.chdir(cwd);
    if (prevSqlite === undefined) delete process.env.ZAIKA_USE_SQLITE;
    else process.env.ZAIKA_USE_SQLITE = prevSqlite;
    rmSync(directory, { recursive: true, force: true });
  });

  const host = "127.0.0.1:3000";
  const origin = "http://" + host;
  const url = origin + "/api/desk";
  const headers = { host, origin, "content-type": "application/json" };

  const unconfigured = await deskGet(new Request(url, { headers }), {
    ai: () => ({ configured: false, model: "openai/gpt-oss-20b" }),
  });
  assert.equal(unconfigured.status, 200);
  const initialJson = (await unconfigured.json()) as {
    ai: { configured: boolean; model: string };
  };
  assert.equal(initialJson.ai.configured, false);

  const rejected = await deskPost(
    new Request(url, {
      method: "POST",
      headers,
      body: JSON.stringify({
        type: "message",
        event: crypto.randomUUID(),
        contact: "Farhan",
        channel: "WhatsApp",
        mode: "ai",
        text: "2 chicken biryani pickup 8:45 pm",
      }),
    }),
    { ai: () => ({ configured: false, model: "openai/gpt-oss-20b" }) },
  );
  assert.equal(rejected.status, 400);
  assert.equal((await db.list()).length, 0);

  let extractCalls = 0;
  let shouldTimeout = false;
  const deps = {
    ai: () => ({ configured: true, model: "openai/gpt-oss-20b" }),
    extract: async ({ text }: { text: string }) => {
      extractCalls++;
      if (shouldTimeout) {
        throw new ExtractionError(
          "timeout",
          "AI extraction timed out. Original draft unchanged. Retry or switch to Offline parser.",
        );
      }
      if (text.includes("do chicken biryani")) {
        return {
          lines: [{ dish: "chicken biryani" as const, qty: 2, note: "no spice" }],
          mode: "pickup" as const,
          time: "8:45 pm",
        };
      }
      if (text.includes("chaar extra roti")) {
        return {
          edit: { action: "add" as const },
          lines: [{ dish: "roti" as const, qty: 4, note: "extra crispy" }],
        };
      }
      return { edit: { action: "clarify" as const } };
    },
  };

  async function send(text: string, event = crypto.randomUUID()) {
    const response = await deskPost(
      new Request(url, {
        method: "POST",
        headers,
        body: JSON.stringify({
          type: "message",
          event,
          contact: "Farhan",
          channel: "WhatsApp",
          mode: "ai",
          text,
        }),
      }),
      deps,
    );
    return {
      status: response.status,
      body: (await response.json()) as {
        orders: Order[];
        stock: Stock;
        reply: string;
        error?: string;
      },
    };
  }

  const first = await send("Bhaiya do chicken biryani kam mirch pickup 8:45 pm");
  assert.equal(first.status, 200);
  assert.equal(first.body.orders[0].total, 44000);

  shouldTimeout = true;
  const retryEvent = crypto.randomUUID();
  const timedOut = await send("chaar extra roti note extra crispy", retryEvent);
  assert.equal(timedOut.status, 504);
  assert.match(timedOut.body.error ?? "", /Original draft unchanged/);
  assert.equal((await db.list())[0].revision, 1);
  assert.equal((await db.list())[0].total, 44000);

  shouldTimeout = false;
  const retried = await send("chaar extra roti note extra crispy", retryEvent);
  assert.equal(retried.status, 200);
  assert.equal(retried.body.orders[0].total, 50000);
  assert.equal(retried.body.orders[0].revision, 2);
  assert.deepEqual(retried.body.orders[0].lines, [
    { dish: "chicken biryani", qty: 2, note: "no spice" },
    { dish: "roti", qty: 4, note: "extra crispy" },
  ]);

  const callsBeforeReplay = extractCalls;
  const replayed = await send("chaar extra roti note extra crispy", retryEvent);
  assert.equal(replayed.status, 200);
  assert.equal(replayed.body.reply, retried.body.reply);
  assert.equal(extractCalls, callsBeforeReplay);
  assert.equal((await db.list())[0].total, 50000);

  const unclear = await send("make it 3");
  assert.equal(unclear.status, 200);
  assert.match(unclear.body.reply, /Kaunsi dish/);
  assert.equal((await db.list())[0].revision, 2);
  assert.equal((await db.list())[0].total, 50000);
});

test("AI concierge sees live stock and past orders for Q&A, repeat_last, and active ticket swaps", async () => {
  const store = new Store(":memory:");
  await store.reset();
  let capturedPrompt = "";

  const model = new MockLanguageModelV4({
    doGenerate: async ({ prompt }) => {
      const fullPrompt = JSON.stringify(prompt);
      capturedPrompt = fullPrompt;
      const userPrompt = JSON.stringify(prompt.filter((m) => m.role === "user"));
      if (userPrompt.includes("veg mein kya")) {
        return jsonResult({
          intent: "question",
          answer: "Aaj veg mein veg biryani ₹160 (20 left) aur roti ₹15 (20 left) available hai.",
        });
      }
      if (userPrompt.includes("wahi purana wala")) {
        return jsonResult({ intent: "repeat_last", time: "9:30 pm" });
      }
      if (userPrompt.includes("galouti ke badle")) {
        return jsonResult({
          intent: "replace_ticket",
          replaceTarget: "galouti",
          lines: [{ dish: "chicken seekh", qty: 1 }],
        });
      }
      return jsonResult({});
    },
  });

  // Seed a completed historical order
  await customer(store, "C9", "e1", "1 galouti pickup 8:00 pm GPay");
  await customer(store, "C9", "e2", "haan");
  const stock = await store.stock();

  // 1. Live stock + Q&A without touching stock or orders
  const qReply = await customer(
    store,
    "C9",
    "e3",
    "aaj veg mein kya available hai?",
    "WhatsApp",
    await extractOrder({
      text: "aaj veg mein kya available hai?",
      orders: await store.list("C9"),
      stock,
      model,
    }),
  );
  assert.match(qReply, /veg biryani ₹160 \(20 left\)/);
  assert.match(capturedPrompt, /Menu & live stock:/);
  assert.match(capturedPrompt, /Active ticket \(ZK-/);
  assert.equal((await store.list("C9")).length, 1);

  // 2. Replace active ticket dish using AI replaceTarget without brittle split regex
  const swapReply = await customer(
    store,
    "C9",
    "e4",
    "galouti ke badle 1 chicken seekh kar do",
    "WhatsApp",
    await extractOrder({
      text: "galouti ke badle 1 chicken seekh kar do",
      orders: await store.list("C9"),
      stock,
      model,
    }),
  );
  assert.match(swapReply, /chicken seekh/);
  assert.match(swapReply, /Counter approval pending/);
  await customer(store, "C9", "e5", "discard");

  // 3. Collect ticket, then test repeat_last with Hinglish phrasing
  const confirmed = (await store.list("C9"))[0];
  confirmed.status = "collected";
  await store.save(confirmed);

  const repeatReply = await customer(
    store,
    "C9",
    "e6",
    "bhai wahi purana wala 9:30 pm ke liye laga do",
    "WhatsApp",
    await extractOrder({
      text: "bhai wahi purana wala 9:30 pm ke liye laga do",
      orders: await store.list("C9"),
      stock: await store.stock(),
      isVoice: true,
      model,
    }),
  );
  assert.match(repeatReply, /1 × galouti/);
  assert.match(repeatReply, /9:30 pm/);
  assert.match(capturedPrompt, /Last completed order/);
  assert.match(capturedPrompt, /speech-to-text/);
  assert.match(buildVoicePrompt(["paneer tikka", "roti"]), /paneer tikka, roti/);

  await store.close();
});
