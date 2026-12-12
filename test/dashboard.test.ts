import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { GET, POST } from "../web/app/api/desk/route.ts";
import { openDemo, type Order, type Stock } from "../agent/lib/store.ts";

test("local dashboard shares the CLI ledger and rejects stale writes", async (t) => {
  const cwd = process.cwd();
  const directory = mkdtempSync(join(tmpdir(), "zaika-web-"));
  process.chdir(directory);
  const db = openDemo();
  t.after(() => {
    db.db.close();
    process.chdir(cwd);
    rmSync(directory, { recursive: true, force: true });
  });
  db.reset();
  const host = "127.0.0.1:3000";
  const origin = "http://" + host;
  const url = origin + "/api/desk";
  const headers = { host, origin, "content-type": "application/json" };
  const read = () => GET(new Request(url, { headers }));
  async function write(payload: object, event = crypto.randomUUID()) {
    const response = await POST(
      new Request(url, {
        method: "POST",
        headers,
        body: JSON.stringify({ ...payload, event }),
      }),
    );
    assert.equal(response.status, 200);
    return (await response.json()) as {
      orders: Order[];
      reply: string;
      stock: Stock;
    };
  }
  const send = (text: string, event?: ReturnType<typeof crypto.randomUUID>) =>
    write(
      { type: "message", contact: "Sharma-1", channel: "Phone", text },
      event,
    );
  const action = (command: string, o: Order) =>
    write({ type: "staff", command, id: o.id, revision: o.revision });
  assert.equal(read().status, 200);
  assert.equal(
    (
      await POST(
        new Request(url, {
          method: "POST",
          headers: { ...headers, origin: "https://example.com" },
        }),
      )
    ).status,
    403,
  );
  await send("2 chicken biryani pickup 8:45 pm");
  const event = crypto.randomUUID();
  const draft = (await send("add 4 roti", event)).orders[0];
  assert.equal(draft.total, 50000);
  assert.deepEqual((await send("add 4 roti", event)).orders[0], draft);
  const ticket = (await send("confirm " + draft.id + " v" + draft.revision))
    .orders[0];
  assert.equal(db.list()[0].status, "confirmed");
  const stale = await write({
    type: "stock",
    dish: "roti",
    available: 10,
    expected: 20,
  });
  assert.match(stale.reply, /Stock changed/);
  assert.equal(stale.stock.roti.available, 16);
  await write({ type: "stock", dish: "roti", available: 10, expected: 16 });
  assert.equal(db.stock().roti.available, 10);
  await action("cooking", ticket);
  assert.match((await action("paid", ticket)).reply, /stale/);
  const proposal = (
    await send("Cancel the roti from my order, add 2 galouti instead.")
  ).orders[0];
  await action("approve", proposal);
  assert.equal(db.list()[1].total, 50000);
  await send("status");
  await send("haan");
  assert.equal(db.list().length, 1);
  assert.equal(db.list()[0].total, 76000);
  assert.equal(db.stock().roti.available, 10);
  assert.equal(db.stock().galouti.available, 2);
});
