import { test } from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { MockLanguageModelV4 } from "ai/test";
import { checkDelays } from "../agent/lib/delays.ts";
import { customer } from "../agent/lib/orders.ts";
import { staff } from "../agent/lib/staff.ts";
import { openDemo, Store, type Order } from "../agent/lib/store.ts";
import { processVoiceOrder } from "../agent/lib/voice.ts";
import { processWhatsAppWebhook } from "../agent/lib/whatsapp.ts";
import { deskGet, deskPost } from "../web/lib/desk.ts";
import { whatsappGet, whatsappPost } from "../web/lib/whatsapp.ts";
import {
  DELETE as sessionDelete,
  POST as sessionPost,
} from "../web/app/api/staff/session/route.ts";

function sign(body: string, secret: string) {
  return "sha256=" + createHmac("sha256", secret).update(body).digest("hex");
}

function setupTempDesk(t: test.TestContext) {
  const cwd = process.cwd();
  const directory = mkdtempSync(join(tmpdir(), "zaika-m89-"));
  process.chdir(directory);
  const db = openDemo();
  db.reset();
  t.after(() => {
    db.db.close();
    process.chdir(cwd);
    rmSync(directory, { recursive: true, force: true });
  });
  return { directory, db };
}

test("WhatsApp webhook verifies signatures, separates same-name senders, deduplicates deliveries, and matches outbound replies", async (t) => {
  const { db } = setupTempDesk(t);
  const secret = "wa-test-secret";
  const url = "http://127.0.0.1:3000/api/whatsapp";
  const sentOutbound: Array<{ recipient: string; body: string; orderId?: string }> =
    [];

  const sendOutbound = async (msg: {
    recipient: string;
    body: string;
    deliveryId: string;
    orderId?: string;
  }) => {
    sentOutbound.push({
      recipient: msg.recipient,
      body: msg.body,
      orderId: msg.orderId,
    });
    return { status: "sent-test" };
  };

  const badBody = JSON.stringify({
    senderId: "919800000001",
    senderName: "Sharma ji",
    deliveryId: "wamid.bad",
    text: "1 chicken seekh pickup",
  });
  const invalidSig = await whatsappPost(
    new Request(url, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-hub-signature-256": "sha256=" + "0".repeat(64),
      },
      body: badBody,
    }),
    { secret, sendOutbound },
  );
  assert.equal(invalidSig.status, 401);
  assert.equal(db.list().length, 0);

  async function deliver(payload: object) {
    const raw = JSON.stringify(payload);
    return whatsappPost(
      new Request(url, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-hub-signature-256": sign(raw, secret),
        },
        body: raw,
      }),
      { secret, sendOutbound },
    );
  }

  // Two different senders both named "Sharma ji"
  const s1Draft = await deliver({
    entry: [
      {
        changes: [
          {
            value: {
              contacts: [{ wa_id: "919800000001", profile: { name: "Sharma ji" } }],
              messages: [
                {
                  id: "wamid.s1.1",
                  from: "919800000001",
                  type: "text",
                  text: { body: "1 chicken seekh pickup 8:45 pm" },
                },
              ],
            },
          },
        ],
      },
    ],
  });
  assert.equal(s1Draft.status, 200);

  const s2Draft = await deliver({
    senderId: "919800000002",
    senderName: "Sharma ji",
    deliveryId: "wamid.s2.1",
    text: "2 chicken biryani delivery Address: 32 Aliganj",
  });
  assert.equal(s2Draft.status, 200);

  // Confirm Sharma-1 and replay duplicate delivery ID -> only one stock deduction & one outbound reply
  const confirmPayload = {
    senderId: "919800000001",
    senderName: "Sharma ji",
    deliveryId: "wamid.s1.confirm",
    text: "haan",
  };
  const firstConfirm = await deliver(confirmPayload);
  const firstJson = (await firstConfirm.json()) as {
    processed: Array<{ reply: string; outbound: { orderId?: string } }>;
  };
  assert.match(firstJson.processed[0].reply, /confirmed/);
  assert.equal(db.stock()["chicken seekh"].available, 0);

  const countBeforeReplay = sentOutbound.length;
  const replayConfirm = await deliver(confirmPayload);
  const replayJson = (await replayConfirm.json()) as {
    processed: Array<{ reply: string }>;
  };
  assert.equal(replayJson.processed[0].reply, firstJson.processed[0].reply);
  assert.equal(sentOutbound.length, countBeforeReplay);
  assert.equal(db.stock()["chicken seekh"].available, 0);

  // Confirm Sharma-2 separately and verify distinct order IDs & outbound matching
  const s2Confirm = await deliver({
    senderId: "919800000002",
    senderName: "Sharma ji",
    deliveryId: "wamid.s2.confirm",
    text: "haan",
  });
  const s2Json = (await s2Confirm.json()) as {
    processed: Array<{ reply: string; outbound: { orderId?: string; recipient: string } }>;
  };
  const s1Id = firstJson.processed[0].outbound.orderId;
  const s2Id = s2Json.processed[0].outbound.orderId;
  assert.ok(s1Id && s2Id && s1Id !== s2Id);
  assert.equal(s2Json.processed[0].outbound.recipient, "919800000002");
  assert.equal(db.outbound().length, 4);

  // Customer cannot approve their own change request
  await deliver({
    senderId: "919800000001",
    deliveryId: "wamid.s1.change",
    text: "cancel order",
  });
  const changeDraft = db.list("wa:919800000001")[0];
  await deliver({
    senderId: "919800000001",
    deliveryId: "wamid.s1.spoof-approve",
    text: `approve ${changeDraft.id} v1`,
  });
  assert.equal(db.list("wa:919800000001")[0].change?.approved, false);

  // Webhook verification challenge check
  const prevVerify = process.env.ZAIKA_WHATSAPP_VERIFY_TOKEN;
  process.env.ZAIKA_WHATSAPP_VERIFY_TOKEN = "verify-xyz";
  t.after(() => {
    if (prevVerify === undefined) delete process.env.ZAIKA_WHATSAPP_VERIFY_TOKEN;
    else process.env.ZAIKA_WHATSAPP_VERIFY_TOKEN = prevVerify;
  });
  const challenge = whatsappGet(
    new Request(
      url + "?hub.mode=subscribe&hub.verify_token=verify-xyz&hub.challenge=9911",
    ),
  );
  assert.equal(challenge.status, 200);
  assert.equal(await challenge.text(), "9911");
});

test("staff authentication guards staff, stock, and delay actions without leaking tokens", async (t) => {
  const { db } = setupTempDesk(t);
  const prevToken = process.env.ZAIKA_STAFF_TOKEN;
  process.env.ZAIKA_STAFF_TOKEN = "faizan-secret-token";
  t.after(() => {
    if (prevToken === undefined) delete process.env.ZAIKA_STAFF_TOKEN;
    else process.env.ZAIKA_STAFF_TOKEN = prevToken;
  });

  const host = "127.0.0.1:3000";
  const origin = "http://" + host;
  const url = origin + "/api/desk";
  const baseHeaders = { host, origin, "content-type": "application/json" };

  const getRes = deskGet(new Request(url, { headers: baseHeaders }));
  const getJson = (await getRes.json()) as {
    staffAuth: { required: boolean; authenticated: boolean };
  };
  assert.equal(getRes.status, 401);
  assert.equal(getRes.headers.get("cache-control"), "no-store");
  assert.deepEqual(Object.keys(getJson).sort(), ["error", "staffAuth"]);
  assert.equal(getJson.staffAuth.required, true);
  assert.equal(getJson.staffAuth.authenticated, false);
  assert.equal(JSON.stringify(getJson).includes("faizan-secret-token"), false);

  for (const payload of [
    { type: "message", contact: "A", channel: "Phone", text: "2 roti pickup" },
    { type: "voice", contact: "A", transcript: "2 roti pickup" },
    { type: "delays" },
    { type: "staff", command: "paid", id: "ZK-1234", revision: 1 },
  ]) {
    const res = await deskPost(new Request(url, {
      method: "POST", headers: baseHeaders,
      body: JSON.stringify({ ...payload, event: crypto.randomUUID() }),
    }));
    assert.equal(res.status, 401);
    assert.equal("orders" in await res.json(), false);
  }
  assert.equal(db.list("demo:A").length, 0);

  // Unauthenticated stock update must be rejected
  const unauthStock = await deskPost(
    new Request(url, {
      method: "POST",
      headers: baseHeaders,
      body: JSON.stringify({
        type: "stock",
        event: crypto.randomUUID(),
        dish: "roti",
        available: 5,
        expected: 20,
      }),
    }),
  );
  assert.equal(unauthStock.status, 401);
  assert.equal(db.stock().roti.available, 20);

  // Wrong token login fails
  const badLogin = await sessionPost(
    new Request(origin + "/api/staff/session", {
      method: "POST",
      headers: baseHeaders,
      body: JSON.stringify({ token: "wrong" }),
    }),
  );
  assert.equal(badLogin.status, 401);

  // Valid token login sets HttpOnly cookie and grants staff access
  const goodLogin = await sessionPost(
    new Request(origin + "/api/staff/session", {
      method: "POST",
      headers: baseHeaders,
      body: JSON.stringify({ token: "faizan-secret-token" }),
    }),
  );
  assert.equal(goodLogin.status, 200);
  const cookie = goodLogin.headers.get("set-cookie")?.split(";")[0] ?? "";
  assert.match(cookie, /^zaika_staff=/);

  const unlocked = deskGet(new Request(url, { headers: { ...baseHeaders, cookie } }));
  assert.equal(unlocked.status, 200);
  assert.equal("outbound" in await unlocked.json(), false);
  const authStock = await deskPost(
    new Request(url, {
      method: "POST",
      headers: { ...baseHeaders, cookie },
      body: JSON.stringify({
        type: "stock",
        event: crypto.randomUUID(),
        dish: "roti",
        available: 5,
        expected: 20,
      }),
    }),
  );
  assert.equal(authStock.status, 200);
  assert.equal(db.stock().roti.available, 5);

  const logout = sessionDelete(
    new Request(origin + "/api/staff/session", {
      method: "DELETE",
      headers: { host, origin },
    }),
  );
  assert.match(logout.headers.get("set-cookie") ?? "", /Max-Age=0/);
});

test("remote desk fails closed when staff credentials are missing", async (t) => {
  setupTempDesk(t);
  const previous = { ...process.env };
  t.after(() => {
    for (const key of ["ZAIKA_ALLOW_REMOTE", "ZAIKA_STAFF_TOKEN"]) {
      if (previous[key] === undefined) delete process.env[key];
      else process.env[key] = previous[key];
    }
  });
  process.env.ZAIKA_ALLOW_REMOTE = "1";
  delete process.env.ZAIKA_STAFF_TOKEN;
  const url = "https://counter.example/api/desk";
  const headers = { host: "counter.example", "content-type": "application/json" };
  const read = deskGet(new Request(url, { headers }));
  assert.equal(read.status, 503);
  assert.equal("orders" in await read.json(), false);
  const write = await deskPost(new Request(url, { method: "POST", headers, body: "{}" }));
  assert.equal(write.status, 503);
});

test("voice note workflow handles failed transcription, missing quantities, and distinct per-dish spice notes", async () => {
  const store = new Store(":memory:");
  store.reset();

  // Failed / inaudible transcription reserves no stock
  const failed = await processVoiceOrder(store, {
    owner: "V1",
    event: "1",
    audioBase64: Buffer.from("fake-audio").toString("base64"),
    transcriber: async () => {
      throw new Error("audio unreadable");
    },
  });
  assert.equal(failed.ok, false);
  assert.match(failed.reply, /Voice note samajh nahi aaya/);
  assert.equal(store.list("V1").length, 0);

  // Missing quantity for one of the dishes must ask for clarification and reserve zero stock
  const missingQty = await processVoiceOrder(store, {
    owner: "V1",
    event: "2",
    transcript: "Ek veg biryani no spice aur chicken biryani normal pickup",
  });
  assert.equal(missingQty.ok, true);
  assert.match(missingQty.reply, /Kitni plates chahiye/);
  assert.equal(store.list("V1").length, 0);
  assert.equal(store.stock()["veg biryani"].available, 20);
  assert.equal(store.stock()["chicken biryani"].available, 20);

  // Whisper can split "pickup" and use a period in a spoken time.
  await processVoiceOrder(store, {
    owner: "V2",
    event: "1",
    transcript:
      "1 chicken biryani, no spice, 1 mutton biryani, normal. This is for pick up at 8.30 pm.",
  });
  const spoken = store.list("V2")[0];
  assert.equal(spoken.mode, "pickup");
  assert.equal(spoken.time, "8:30 pm");
  assert.equal(spoken.total, 48000);
  assert.deepEqual(spoken.lines?.map((line) => line.note), ["no spice", "normal"]);

  // Clear voice transcript with two dishes and different spice instructions
  const quoted = await processVoiceOrder(store, {
    owner: "V1",
    event: "3",
    audioBase64: Buffer.from("good-audio").toString("base64"),
    transcriber: async () =>
      "Ek veg biryani bilkul teekha nahi aur ek chicken biryani normal pickup 9:00 pm",
  });
  assert.equal(quoted.ok, true);
  assert.match(quoted.reply, /₹380/);
  customer(store, "V1", "4", "haan", "Transcript");
  const saved = store.list("V1")[0];
  assert.equal(saved.status, "confirmed");
  assert.deepEqual(saved.lines, [
    { dish: "veg biryani", qty: 1, note: "no spice" },
    { dish: "chicken biryani", qty: 1, note: "normal" },
  ]);
  assert.equal(store.stock()["veg biryani"].available, 19);
  assert.equal(store.stock()["chicken biryani"].available, 19);
  store.db.close();
});

test("delay checks persist across restarts and notify once only for overdue cooking tickets", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "zaika-delay-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, "delay.sqlite");

  let store = new Store(file);
  store.reset();

  const createTicket = (owner: string, ev: string) => {
    customer(store, owner, ev + "a", "1 roti pickup");
    customer(store, owner, ev + "b", "haan");
    return store.list(owner)[0];
  };

  const overdueTicket = createTicket("D1", "1");
  const readyTicket = createTicket("D2", "2");
  const cancelledTicket = createTicket("D3", "3");

  staff(store, "s1", `cooking ${overdueTicket.id} v1`);
  staff(store, "s2", `cooking ${readyTicket.id} v1`);
  staff(store, "s3", `ready ${readyTicket.id} v2`);
  customer(store, "D3", "3c", "cancel order");
  const cancelReq = store.list("D3")[0];
  staff(store, "s4", `approve ${cancelReq.id} v1`);
  customer(store, "D3", "3d", "haan");

  // Backdate cookingStartedAt to 35 minutes ago for overdue & ready/cancelled checks
  const thirtyFiveMinsAgo = new Date(Date.now() - 35 * 60_000).toISOString();
  for (const row of store.list()) {
    if (row.id === overdueTicket.id || row.id === readyTicket.id || row.id === cancelledTicket.id) {
      row.cookingStartedAt = thirtyFiveMinsAgo;
      store.save(row);
    }
  }

  const delivered: string[] = [];
  const firstRun = await checkDelays(store, {
    thresholdMinutes: 25,
    recipient: "imran-desk",
    sendNotice: (n) => {
      delivered.push(n.orderId);
    },
  });
  assert.deepEqual(delivered, [overdueTicket.id]);
  assert.equal(firstRun.sent.length, 1);

  // Close and reopen SQLite to verify persistence across restarts
  store.db.close();
  store = new Store(file);

  const secondRun = await checkDelays(store, {
    thresholdMinutes: 25,
    recipient: "imran-desk",
    sendNotice: (n) => {
      delivered.push(n.orderId);
    },
  });
  assert.equal(secondRun.sent.length, 0);
  assert.deepEqual(delivered, [overdueTicket.id]);
  assert.equal(store.delayNotifications().length, 1);
  assert.equal(store.delayNotifications()[0].orderId, overdueTicket.id);
  store.db.close();
});

test("dashboard markup and styles include keyboard dialog focus return and accessibility controls", () => {
  const root = resolve(process.cwd());
  const page = readFileSync(join(root, "web/app/page.tsx"), "utf8");
  const css = readFileSync(join(root, "web/app/globals.css"), "utf8");

  assert.match(page, /aria-labelledby="desk-dialog-title"/);
  assert.match(page, /onClose=\{\(\) => opener\.current\?\.focus\(\)\}/);
  assert.match(page, /aria-live="polite"/);
  assert.match(page, /aria-label="Close"/);
  assert.match(page, /aria-label="Refresh"/);
  assert.match(css, /min-height:\s*44px/);
  assert.match(css, /prefers-reduced-motion:\s*reduce/);
});

test("WhatsApp webhook handles voice notes and AI-extracted Hinglish messages", async () => {
  const store = new Store(":memory:");
  store.reset();
  const secret = "wa-voice-secret";
  const outbound: Array<{ recipient: string; body: string }> = [];

  const languageModel = new MockLanguageModelV4({
    doGenerate: async () => ({
      content: [
        {
          type: "text" as const,
          text: JSON.stringify({
            lines: [
              { dish: "veg biryani", qty: 1, note: "no spice" },
              { dish: "chicken biryani", qty: 1, note: "normal" },
            ],
            mode: "pickup",
            time: "9:00 pm",
          }),
        },
      ],
      finishReason: { unified: "stop" as const, raw: "stop" },
      usage: {
        inputTokens: { total: 5, noCache: 5, cacheRead: 0, cacheWrite: 0 },
        outputTokens: { total: 5, text: 5, reasoning: 0 },
      },
      warnings: [],
    }),
  });

  const audioBody = JSON.stringify({
    entry: [
      {
        changes: [
          {
            value: {
              messages: [
                {
                  id: "wamid.voice.1",
                  from: "919811111111",
                  type: "audio",
                  audio: { id: "media-voice-1", mime_type: "audio/ogg" },
                },
              ],
            },
          },
        ],
      },
    ],
  });

  // Failed media download replies cleanly without reserving stock
  const failedVoice = await processWhatsAppWebhook(store, {
    rawBody: audioBody,
    signature: sign(audioBody, secret),
    secret,
    downloadMedia: async () => {
      throw new Error("media 404");
    },
    sendOutbound: async (m) => {
      outbound.push({ recipient: m.recipient, body: m.body });
      return { status: "sent-test" };
    },
  });
  assert.equal(failedVoice.ok, true);
  if (failedVoice.ok) {
    assert.match(failedVoice.processed[0].reply, /Voice note samajh nahi aaya/);
  }
  assert.equal(store.list("wa:919811111111").length, 0);

  // Successful audio download + transcription + AI extraction
  const voiceBody = JSON.stringify({
    entry: [
      {
        changes: [
          {
            value: {
              messages: [
                {
                  id: "wamid.voice.2",
                  from: "919811111111",
                  type: "audio",
                  audio: { id: "media-voice-2", mime_type: "audio/ogg" },
                },
              ],
            },
          },
        ],
      },
    ],
  });
  const okVoice = await processWhatsAppWebhook(store, {
    rawBody: voiceBody,
    signature: sign(voiceBody, secret),
    secret,
    downloadMedia: async () => Uint8Array.from([1, 2, 3]),
    transcriber: async () =>
      "Bhaiya ek veg biryani bina mirch aur ek chicken biryani normal pickup 9 baje",
    languageModel,
    sendOutbound: async (m) => {
      outbound.push({ recipient: m.recipient, body: m.body });
      return { status: "sent-test" };
    },
  });
  assert.equal(okVoice.ok, true);
  if (okVoice.ok) {
    assert.match(okVoice.processed[0].reply, /₹380/);
    assert.match(okVoice.processed[0].reply, /no spice/);
  }

  // Confirm over WhatsApp and verify saved notes and stock
  const confirmBody = JSON.stringify({
    senderId: "919811111111",
    deliveryId: "wamid.voice.confirm",
    text: "haan",
  });
  const confirmed = await processWhatsAppWebhook(store, {
    rawBody: confirmBody,
    signature: sign(confirmBody, secret),
    secret,
    languageModel,
    sendOutbound: async (m) => {
      outbound.push({ recipient: m.recipient, body: m.body });
      return { status: "sent-test" };
    },
  });
  assert.equal(confirmed.ok, true);
  const saved = store.list("wa:919811111111")[0];
  assert.equal(saved.status, "confirmed");
  assert.deepEqual(saved.lines, [
    { dish: "veg biryani", qty: 1, note: "no spice" },
    { dish: "chicken biryani", qty: 1, note: "normal" },
  ]);
  assert.equal(store.stock()["veg biryani"].available, 19);
  assert.equal(store.stock()["chicken biryani"].available, 19);
  store.db.close();
});

test("marking a WhatsApp order paid sends a thank-you message and non-menu WhatsApp orders are rejected", async (t) => {
  const { db } = setupTempDesk(t);
  const secret = "wa-paid-secret";
  const sentOutbound: Array<{ recipient: string; body: string; orderId?: string }> =
    [];

  // Out-of-menu WhatsApp order creates no draft
  const offMenuBody = JSON.stringify({
    senderId: "919822222222",
    deliveryId: "wamid.offmenu.1",
    text: "1 pizza pickup",
  });
  const offMenu = await processWhatsAppWebhook(db, {
    rawBody: offMenuBody,
    signature: sign(offMenuBody, secret),
    secret,
    sendOutbound: async (m) => {
      sentOutbound.push({ recipient: m.recipient, body: m.body, orderId: m.orderId });
      return { status: "sent-test" };
    },
  });
  assert.equal(offMenu.ok, true);
  assert.match(sentOutbound[0].body, /not available on our menu/i);
  assert.match(sentOutbound[0].body, /order something else/i);
  assert.equal(db.list("wa:919822222222").length, 0);

  // Confirm a valid WhatsApp order, then mark it paid via deskPost
  for (const [id, text] of [
    ["wamid.valid.1", "1 chicken seekh pickup 8:45 pm GPay"],
    ["wamid.valid.2", "haan"],
  ]) {
    const raw = JSON.stringify({
      senderId: "919822222222",
      deliveryId: id,
      text,
    });
    await processWhatsAppWebhook(db, {
      rawBody: raw,
      signature: sign(raw, secret),
      secret,
      sendOutbound: async (m) => {
        sentOutbound.push({ recipient: m.recipient, body: m.body, orderId: m.orderId });
        return { status: "sent-test" };
      },
    });
  }
  const order = db.list("wa:919822222222")[0];
  assert.equal(order.status, "confirmed");

  const host = "127.0.0.1:3000";
  const origin = "http://" + host;
  const paidRes = await deskPost(
    new Request(origin + "/api/desk", {
      method: "POST",
      headers: { host, origin, "content-type": "application/json" },
      body: JSON.stringify({
        type: "staff",
        event: crypto.randomUUID(),
        command: "paid",
        id: order.id,
        revision: order.revision,
      }),
    }),
    {
      sendOutbound: async (m) => {
        sentOutbound.push({ recipient: m.recipient, body: m.body, orderId: m.orderId });
        return { status: "sent-test" };
      },
    },
  );
  assert.equal(paidRes.status, 200);
  const lastMsg = sentOutbound.at(-1)!;
  assert.equal(lastMsg.recipient, "919822222222");
  assert.equal(lastMsg.orderId, order.id);
  assert.match(lastMsg.body, /Thank you for ordering with Zaika Corner/i);
  assert.match(lastMsg.body, /come again/i);
});

test("dashboard can add a new dish to the menu and customers can order and edit it", async (t) => {
  const { db } = setupTempDesk(t);
  const host = "127.0.0.1:3000";
  const origin = "http://" + host;
  const headers = { host, origin, "content-type": "application/json" };

  async function post(payload: object) {
    const res = await deskPost(
      new Request(origin + "/api/desk", {
        method: "POST",
        headers,
        body: JSON.stringify({ ...payload, event: crypto.randomUUID() }),
      }),
    );
    return {
      status: res.status,
      body: (await res.json()) as {
        reply: string;
        orders: Order[];
        stock: Record<string, { available: number; price: number }>;
      },
    };
  }

  // Before adding: ordering paneer tikka is rejected
  const before = await post({
    type: "message",
    contact: "Neha",
    channel: "WhatsApp",
    text: "2 paneer tikka pickup",
  });
  assert.equal(before.status, 200);
  assert.match(before.body.reply, /not available on our menu/i);
  assert.equal(db.list("demo:Neha").length, 0);

  // Add paneer tikka from the web Stock/Menu endpoint
  const added = await post({
    type: "menu",
    dish: "Paneer Tikka",
    price: 240,
    available: 5,
  });
  assert.equal(added.status, 200);
  assert.match(added.body.reply, /Added paneer tikka/i);
  assert.deepEqual(added.body.stock["paneer tikka"], {
    available: 5,
    price: 24000,
  });

  // Duplicate dish is rejected cleanly
  const dup = await post({
    type: "menu",
    dish: "paneer tikka",
    price: 250,
    available: 3,
  });
  assert.match(dup.body.reply, /already on the menu/i);

  // Update stock for the newly added dish
  const stockUp = await post({
    type: "stock",
    dish: "paneer tikka",
    available: 8,
    expected: 5,
  });
  assert.equal(stockUp.body.stock["paneer tikka"].available, 8);

  // Customer orders, edits, and confirms the new dish
  const quoted = await post({
    type: "message",
    contact: "Neha",
    channel: "WhatsApp",
    text: "2 paneer tikka pickup 8:45 pm",
  });
  assert.match(quoted.body.reply, /₹480/);

  const edited = await post({
    type: "message",
    contact: "Neha",
    channel: "WhatsApp",
    text: "add 1 roti",
  });
  assert.match(edited.body.reply, /₹495/);

  const confirmed = await post({
    type: "message",
    contact: "Neha",
    channel: "WhatsApp",
    text: "haan",
  });
  assert.match(confirmed.body.reply, /confirmed/);
  assert.equal(confirmed.body.stock["paneer tikka"].available, 6);
  assert.equal(confirmed.body.stock.roti.available, 19);
});

test("dashboard can add a new dish to the menu and customers can order and edit it", async (t) => {
  const { db } = setupTempDesk(t);
  const host = "127.0.0.1:3000";
  const origin = "http://" + host;
  const headers = { host, origin, "content-type": "application/json" };

  async function post(payload: object) {
    const res = await deskPost(
      new Request(origin + "/api/desk", {
        method: "POST",
        headers,
        body: JSON.stringify({ ...payload, event: crypto.randomUUID() }),
      }),
    );
    return {
      status: res.status,
      body: (await res.json()) as {
        reply: string;
        orders: Order[];
        stock: Record<string, { available: number; price: number }>;
      },
    };
  }

  // Before adding: ordering paneer tikka is rejected
  const before = await post({
    type: "message",
    contact: "Neha",
    channel: "WhatsApp",
    text: "2 paneer tikka pickup",
  });
  assert.equal(before.status, 200);
  assert.match(before.body.reply, /not available on our menu/i);
  assert.equal(db.list("demo:Neha").length, 0);

  // Add paneer tikka from the web Stock/Menu endpoint
  const added = await post({
    type: "menu",
    dish: "Paneer Tikka",
    price: 240,
    available: 5,
  });
  assert.equal(added.status, 200);
  assert.match(added.body.reply, /Added paneer tikka/i);
  assert.deepEqual(added.body.stock["paneer tikka"], {
    available: 5,
    price: 24000,
  });

  // Duplicate dish is rejected cleanly
  const dup = await post({
    type: "menu",
    dish: "paneer tikka",
    price: 250,
    available: 3,
  });
  assert.match(dup.body.reply, /already on the menu/i);

  // Update stock for the newly added dish
  const stockUp = await post({
    type: "stock",
    dish: "paneer tikka",
    available: 8,
    expected: 5,
  });
  assert.equal(stockUp.body.stock["paneer tikka"].available, 8);

  // Customer orders, edits, and confirms the new dish
  const quoted = await post({
    type: "message",
    contact: "Neha",
    channel: "WhatsApp",
    text: "2 paneer tikka pickup 8:45 pm",
  });
  assert.match(quoted.body.reply, /₹480/);

  const edited = await post({
    type: "message",
    contact: "Neha",
    channel: "WhatsApp",
    text: "add 1 roti",
  });
  assert.match(edited.body.reply, /₹495/);

  const confirmed = await post({
    type: "message",
    contact: "Neha",
    channel: "WhatsApp",
    text: "haan",
  });
  assert.match(confirmed.body.reply, /confirmed/);
  assert.equal(confirmed.body.stock["paneer tikka"].available, 6);
  assert.equal(confirmed.body.stock.roti.available, 19);
});

test("dashboard can add a new dish to the menu and customers can order and edit it", async (t) => {
  const { db } = setupTempDesk(t);
  const host = "127.0.0.1:3000";
  const origin = "http://" + host;
  const headers = { host, origin, "content-type": "application/json" };

  async function post(payload: object) {
    const res = await deskPost(
      new Request(origin + "/api/desk", {
        method: "POST",
        headers,
        body: JSON.stringify({ ...payload, event: crypto.randomUUID() }),
      }),
    );
    return {
      status: res.status,
      body: (await res.json()) as {
        reply: string;
        orders: Order[];
        stock: Record<string, { available: number; price: number }>;
      },
    };
  }

  // Before adding: ordering paneer tikka is rejected
  const before = await post({
    type: "message",
    contact: "Neha",
    channel: "WhatsApp",
    text: "2 paneer tikka pickup",
  });
  assert.equal(before.status, 200);
  assert.match(before.body.reply, /not available on our menu/i);
  assert.equal(db.list("demo:Neha").length, 0);

  // Add paneer tikka from the web Stock/Menu endpoint
  const added = await post({
    type: "menu",
    dish: "Paneer Tikka",
    price: 240,
    available: 5,
  });
  assert.equal(added.status, 200);
  assert.match(added.body.reply, /Added paneer tikka/i);
  assert.deepEqual(added.body.stock["paneer tikka"], {
    available: 5,
    price: 24000,
  });

  // Duplicate dish is rejected cleanly
  const dup = await post({
    type: "menu",
    dish: "paneer tikka",
    price: 250,
    available: 3,
  });
  assert.match(dup.body.reply, /already on the menu/i);

  // Update stock for the newly added dish
  const stockUp = await post({
    type: "stock",
    dish: "paneer tikka",
    available: 8,
    expected: 5,
  });
  assert.equal(stockUp.body.stock["paneer tikka"].available, 8);

  // Customer orders, edits, and confirms the new dish
  const quoted = await post({
    type: "message",
    contact: "Neha",
    channel: "WhatsApp",
    text: "2 paneer tikka pickup 8:45 pm",
  });
  assert.match(quoted.body.reply, /₹480/);

  const edited = await post({
    type: "message",
    contact: "Neha",
    channel: "WhatsApp",
    text: "add 1 roti",
  });
  assert.match(edited.body.reply, /₹495/);

  const confirmed = await post({
    type: "message",
    contact: "Neha",
    channel: "WhatsApp",
    text: "haan",
  });
  assert.match(confirmed.body.reply, /confirmed/);
  assert.equal(confirmed.body.stock["paneer tikka"].available, 6);
  assert.equal(confirmed.body.stock.roti.available, 19);
});
