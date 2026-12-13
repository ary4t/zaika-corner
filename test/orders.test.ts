import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Worker } from "node:worker_threads";
import { customer } from "../agent/lib/orders.ts";
import { staff } from "../agent/lib/staff.ts";
import { Store } from "../agent/lib/store.ts";

async function fixture() {
  const s = new Store(":memory:");
  await s.reset();
  return s;
}
test("reject a change, then cancel with customer consent before cooking", async () => {
  const s = await fixture();
  await customer(s, "A", "1", "1 chicken seekh pickup");
  await customer(s, "A", "2", "haan");
  await customer(s, "A", "3", "cancel order");
  await staff(s, "1", "reject " + (await s.list())[0].id + " v1");
  assert.match(await customer(s, "A", "4", "status"), /rejected/);
  await customer(s, "A", "5", "cancel order");
  await staff(s, "2", "approve " + (await s.list())[0].id + " v1");
  assert.match(await customer(s, "A", "6", "status"), /Cancel ZK/);
  assert.match(await customer(s, "A", "7", "haan"), /cancelled/);
  assert.equal((await s.stock())["chicken seekh"].available, 1);
  assert.equal((await s.list()).length, 1);
});
test("bad quantities and a duplicate line cannot oversell", async () => {
  const s = await fixture();
  assert.match(await customer(s, "A", "1", "-1 roti pickup"), /positive/);
  assert.equal((await s.list()).length, 0);
  assert.match(
    await customer(s, "A", "2", "1 chicken seekh 1 chicken seekh pickup"),
    /available: 1/,
  );
  assert.equal((await s.list())[0].total, undefined);
});
const pickup = "1 chicken seekh pickup 8:45 pm GPay";
test("retry, ownership and double affirmative", async () => {
  const s = await fixture();
  await customer(s, "A", "1", pickup);
  const id = (await s.list())[0].id;
  assert.match(await customer(s, "B", "1", "status " + id), /match nahi/);
  assert.match(
    await customer(s, "B", "2", "confirm " + id + " v1"),
    /match nahi/,
  );
  const reply = await customer(s, "A", "2", "haan");
  assert.match(reply, /₹180/);
  assert.match(reply, /payment pending/);
  assert.equal(await customer(s, "A", "2", "haan"), reply);
  assert.equal(await customer(s, "A", "3", "haan"), reply);
  assert.match(await customer(s, "A", "2", "2 roti"), /conflict/);
  assert.equal((await s.list()).length, 1);
  assert.equal((await s.stock())["chicken seekh"].available, 0);
});
test("late sellout and superseded quote", async () => {
  const s = await fixture();
  await customer(s, "A", "1", pickup);
  const id = (await s.list())[0].id;
  await customer(s, "A", "2", "pickup 9:00");
  assert.match(await customer(s, "A", "3", "confirm " + id + " v1"), /Stale/);
  await staff(s, "1", "stock chicken seekh 0");
  assert.match(
    await customer(s, "A", "4", "confirm " + id + " v2"),
    /available: 0/,
  );
  assert.equal((await s.list())[0].status, "draft");
});
test("a failed order write rolls back all reserved lines", async () => {
  const s = await fixture();
  await customer(s, "A", "1", "1 chicken seekh 2 roti pickup");
  const before = await s.stock();
  s.db.exec(
    "CREATE TRIGGER fail BEFORE UPDATE ON orders BEGIN SELECT RAISE(ABORT,'forced'); END",
  );
  await assert.rejects(() => customer(s, "A", "2", "haan"), /forced/);
  assert.deepEqual(await s.stock(), before);
  s.db.exec("DROP TRIGGER fail");
  assert.match(await customer(s, "A", "2", "haan"), /confirmed/);
});
test("approval is tied to staff and an unchanged ticket", async () => {
  const s = await fixture();
  await customer(s, "A", "1", pickup);
  await customer(s, "A", "2", "haan");
  const id = (await s.list())[0].id;
  await staff(s, "1", "cooking " + id + " v1");
  await customer(s, "A", "3", "cancel order");
  const change = (await s.list())[0].id;
  await customer(s, "A", "4", "approve " + change + " v1");
  assert.equal((await s.list())[0].change?.approved, false);
  await staff(s, "2", "approve " + change + " v1");
  await customer(s, "A", "5", "status");
  await staff(s, "3", "ready " + id + " v2");
  assert.match(await customer(s, "A", "6", "haan"), /updated/);
  assert.equal((await s.list())[1].status, "ready");
  assert.equal((await s.stock())["chicken seekh"].available, 0);
});
test("two independent connections race for the last plate and replay after restart", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "zaika-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, "race.sqlite");
  const s = new Store(file);
  await s.reset();
  for (const contact of ["A", "B"]) await customer(s, contact, "1", pickup);
  await s.close();
  const workers = ["A", "B"].map(
    (owner) =>
      new Worker(new URL("./race.ts", import.meta.url), {
        workerData: { file, owner },
      }),
  );
  const results = workers.map(
    (w) =>
      new Promise<string>((resolve, reject) => {
        w.once("error", reject);
        w.once("message", resolve);
      }),
  );
  const replies = await Promise.all(results);
  assert.equal(replies.filter((r) => r.includes("confirmed")).length, 1);
  assert.equal(replies.filter((r) => r.includes("available: 0")).length, 1);
  const reopened = new Store(file);
  const confirmed = (await reopened.list()).filter(
    (o) => o.status === "confirmed",
  );
  assert.equal(confirmed.length, 1);
  assert.ok(
    replies.includes(
      await customer(reopened, confirmed[0].owner, "2", "haan"),
    ),
  );
  assert.equal((await reopened.stock())["chicken seekh"].available, 0);
  await reopened.close();
});
test("non-menu items reply unavailable and paid orders thank the customer", async () => {
  const s = await fixture();
  for (const msg of [
    "1 pizza pickup",
    "2 paneer tikka delivery",
    "1 chicken biryani and 1 cold drink pickup",
  ]) {
    const reply = await customer(s, "M1", msg, msg);
    assert.match(reply, /not available on our menu/i);
    assert.match(reply, /order something else/i);
    assert.equal((await s.list("M1")).length, 0);
  }
  assert.equal((await s.stock())["chicken biryani"].available, 20);

  await customer(s, "M2", "1", "1 chicken seekh pickup 8:45 pm GPay");
  await customer(s, "M2", "2", "haan");
  const order = (await s.list("M2"))[0];
  const paidReply = await staff(s, "p1", `paid ${order.id} v1`);
  assert.match(paidReply, /Thank you for ordering with Zaika Corner/i);
  assert.match(paidReply, /come again/i);
  const updated = (await s.list("M2"))[0];
  assert.equal(updated.paid, true);
  assert.match(updated.decision ?? "", /Thank you for ordering with us/i);
  assert.match(await staff(s, "p2", `paid ${order.id} v2`), /already recorded/i);
  await s.close();
});

test("staff delete restores confirmed stock, preserves cooked stock, and blocks locked orders", async () => {
  const s = await fixture();

  // Draft deletion leaves stock untouched
  await customer(s, "D1", "1", "2 roti pickup");
  const draftOrder = (await s.list("D1"))[0];
  assert.match(await staff(s, "del-draft", `delete ${draftOrder.id} v1`), /Deleted/);
  assert.equal((await s.list("D1")).length, 0);
  assert.equal((await s.stock()).roti.available, 20);

  // Confirmed deletion restores reserved stock; stale revision fails
  await customer(s, "D2", "1", "1 chicken seekh pickup");
  await customer(s, "D2", "2", "haan");
  const confirmed = (await s.list("D2"))[0];
  assert.equal((await s.stock())["chicken seekh"].available, 0);
  assert.match(
    await staff(s, "del-stale", `delete ${confirmed.id} v2`),
    /stale/,
  );
  assert.match(
    await staff(s, "del-conf", `delete ${confirmed.id} v1`),
    /Deleted/,
  );
  assert.equal((await s.list("D2")).length, 0);
  assert.equal((await s.stock())["chicken seekh"].available, 1);

  // Cooking order cannot be deleted while a change proposal is pending, and deleting cooking does not restore stock
  await customer(s, "D3", "1", "1 chicken seekh pickup");
  await customer(s, "D3", "2", "haan");
  const cooking = (await s.list("D3"))[0];
  await staff(s, "cook-1", `cooking ${cooking.id} v1`);
  await customer(s, "D3", "3", "cancel order");
  const proposal = (await s.list("D3"))[0];
  assert.match(
    await staff(s, "del-locked", `delete ${cooking.id} v2`),
    /Change pending/,
  );
  await staff(s, "del-prop", `delete ${proposal.id} v1`);
  assert.match(
    await staff(s, "del-cook", `delete ${cooking.id} v2`),
    /Deleted/,
  );
  assert.equal((await s.list("D3")).length, 0);
  assert.equal((await s.stock())["chicken seekh"].available, 0);
  await s.close();
});
