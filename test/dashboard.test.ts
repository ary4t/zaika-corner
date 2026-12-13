import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { GET, POST } from "../web/app/api/desk/route.ts";
import { openDemo, type Order, type Stock } from "../agent/lib/store.ts";
import { formatContactDisplay, rawContact } from "../web/lib/contact.ts";

test("local dashboard shares the CLI ledger and rejects stale writes", async (t) => {
  const cwd = process.cwd();
  const prevSqlite = process.env.ZAIKA_USE_SQLITE;
  process.env.ZAIKA_USE_SQLITE = "1";
  const directory = mkdtempSync(join(tmpdir(), "zaika-web-"));
  process.chdir(directory);
  const db = openDemo();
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
  assert.equal((await read()).status, 503);
  await db.reset();
  assert.equal((await read()).status, 200);
  assert.equal(
    (await GET(new Request(url, { headers: { host: "example.com" } }))).status,
    403,
  );
  assert.equal(
    (
      await POST(
        new Request(url, {
          method: "POST",
          headers,
          body: JSON.stringify({
            type: "stock",
            event: crypto.randomUUID(),
            dish: "roti",
            available: -1,
            expected: 20,
          }),
        }),
      )
    ).status,
    400,
  );
  assert.equal((await db.stock()).roti.available, 20);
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
  assert.equal((await db.list())[0].status, "confirmed");
  const stale = await write({
    type: "stock",
    dish: "roti",
    available: 10,
    expected: 20,
  });
  assert.match(stale.reply, /Stock changed/);
  assert.equal(stale.stock.roti.available, 16);
  await write({ type: "stock", dish: "roti", available: 10, expected: 16 });
  assert.equal((await db.stock()).roti.available, 10);
  await action("cooking", ticket);
  assert.match((await action("paid", ticket)).reply, /stale/);
  const proposal = (
    await send("Cancel the roti from my order, add 2 galouti instead.")
  ).orders[0];
  await action("reject", proposal);
  assert.equal((await db.list()).length, 1);
  assert.equal((await db.list())[0].status, "cooking");
  assert.match((await db.list())[0].decision ?? "", /rejected/);
  assert.equal((await db.stock()).galouti.available, 4);
  const replacement = (
    await send("Cancel the roti from my order, add 2 galouti instead.")
  ).orders[0];
  await action("approve", replacement);
  assert.equal((await db.list())[1].total, 50000);
  await send("status");
  await send("haan");
  assert.equal((await db.list()).length, 1);
  assert.equal((await db.list())[0].total, 76000);
  assert.equal((await db.stock()).roti.available, 10);
  assert.equal((await db.stock()).galouti.available, 2);
  const sample = await write({
    type: "message",
    contact: "Meera",
    channel: "Phone",
    text: "Ek veg biryani no spice aur 1 galouti, pickup 9:00 pm",
  });
  assert.equal(sample.orders[0].total, 32000);
  await write({
    type: "message",
    contact: "Meera",
    channel: "Phone",
    text: "haan",
  });
  const saved = (await db.list("demo:Meera"))[0];
  assert.equal(saved.status, "confirmed");
  assert.deepEqual(saved.lines, [
    { dish: "veg biryani", qty: 1, note: "no spice" },
    { dish: "galouti", qty: 1 },
  ]);
});

test("formatContactDisplay formats Indian mobile numbers without 91 prefix", () => {
  assert.deepEqual(formatContactDisplay("wa:918988270265"), {
    label: "89882 70265",
    raw: "918988270265",
    isPhone: true,
  });
  assert.deepEqual(formatContactDisplay("wa:916239250503"), {
    label: "62392 50503",
    raw: "916239250503",
    isPhone: true,
  });
  assert.deepEqual(formatContactDisplay("demo:+91 98765-43210"), {
    label: "98765 43210",
    raw: "+91 98765-43210",
    isPhone: true,
  });
  assert.deepEqual(formatContactDisplay("demo:09876543210"), {
    label: "98765 43210",
    raw: "09876543210",
    isPhone: true,
  });
  assert.deepEqual(formatContactDisplay("demo:9123456789"), {
    label: "91234 56789",
    raw: "9123456789",
    isPhone: true,
  });
  assert.deepEqual(formatContactDisplay("wa:14155550199"), {
    label: "+14155550199",
    raw: "14155550199",
    isPhone: true,
  });
  assert.deepEqual(formatContactDisplay("demo:Sharma-1"), {
    label: "Sharma-1",
    raw: "Sharma-1",
    isPhone: false,
  });
  assert.equal(rawContact("demo:Sharma-1"), "Sharma-1");
});
