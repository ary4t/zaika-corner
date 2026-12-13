import { test } from "node:test";
import assert from "node:assert/strict";
import { checkDelays } from "../agent/lib/delays.ts";
import { customer } from "../agent/lib/orders.ts";
import { staff } from "../agent/lib/staff.ts";
import { PostgresStore } from "../agent/lib/store.ts";
import { processWhatsAppWebhook } from "../agent/lib/whatsapp.ts";
import { createHmac } from "node:crypto";

const pgUrl = process.env.TEST_DATABASE_URL?.trim();

test(
  "PostgresStore handles concurrent last-plate race, WhatsApp dedup, and delay persistence",
  { skip: !pgUrl },
  async () => {
    const store = new PostgresStore(pgUrl!);
    try {
      await store.reset();

      // Two customers compete concurrently for the last chicken seekh (available = 1).
      await customer(store, "pg:A", "1", "1 chicken seekh pickup 8:45 pm");
      await customer(store, "pg:B", "1", "1 chicken seekh pickup 8:45 pm");
      const replies = await Promise.all([
        customer(store, "pg:A", "2", "haan"),
        customer(store, "pg:B", "2", "haan"),
      ]);
      assert.equal(replies.filter((r) => r.includes("confirmed")).length, 1);
      assert.equal(replies.filter((r) => r.includes("available: 0")).length, 1);
      assert.equal((await store.stock())["chicken seekh"].available, 0);

      // WhatsApp webhook signature & duplicate delivery check on Postgres
      const secret = "pg-wa-secret";
      const payload = JSON.stringify({
        senderId: "919800009999",
        deliveryId: "wamid.pg.1",
        text: "2 roti pickup 9:00 pm",
      });
      const sig =
        "sha256=" + createHmac("sha256", secret).update(payload).digest("hex");
      let outboundCount = 0;
      const sendOutbound = async () => {
        outboundCount++;
        return { status: "sent-test" };
      };
      const first = await processWhatsAppWebhook(store, {
        rawBody: payload,
        signature: sig,
        secret,
        sendOutbound,
      });
      const replay = await processWhatsAppWebhook(store, {
        rawBody: payload,
        signature: sig,
        secret,
        sendOutbound,
      });
      assert.equal(first.ok && replay.ok, true);
      assert.equal(outboundCount, 1);

      // Delay notification deduplication
      const confirmed = (await store.list()).find(
        (o) => o.status === "confirmed",
      )!;
      await staff(store, "pg-s1", `cooking ${confirmed.id} v1`);
      const fresh = (await store.list()).find((o) => o.id === confirmed.id)!;
      fresh.cookingStartedAt = new Date(Date.now() - 35 * 60_000).toISOString();
      await store.save(fresh);

      const d1 = await checkDelays(store, { thresholdMinutes: 25 });
      const d2 = await checkDelays(store, { thresholdMinutes: 25 });
      assert.equal(d1.sent.length, 1);
      assert.equal(d2.sent.length, 0);

      // Leave seeded menu ready after test
      await store.reset();
    } finally {
      await store.close();
    }
  },
);
