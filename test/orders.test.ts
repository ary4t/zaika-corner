import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Worker } from "node:worker_threads";
import { customer } from "../agent/lib/orders.ts";
import { staff } from "../agent/lib/staff.ts";
import { Store } from "../agent/lib/store.ts";

function fixture() {
  const s = new Store(":memory:");
  s.reset();
  return s;
}
test("reject a change, then cancel with customer consent before cooking", () => {
  const s = fixture();
  customer(s, "A", "1", "1 chicken seekh pickup");
  customer(s, "A", "2", "haan");
  customer(s, "A", "3", "cancel order");
  staff(s, "1", "reject " + s.list()[0].id + " v1");
  assert.match(customer(s, "A", "4", "status"), /rejected/);
  customer(s, "A", "5", "cancel order");
  staff(s, "2", "approve " + s.list()[0].id + " v1");
  assert.match(customer(s, "A", "6", "status"), /Cancel ZK/);
  assert.match(customer(s, "A", "7", "haan"), /cancelled/);
  assert.equal(s.stock()["chicken seekh"].available, 1);
  assert.equal(s.list().length, 1);
});
test("bad quantities and a duplicate line cannot oversell", () => {
  const s = fixture();
  assert.match(customer(s, "A", "1", "-1 roti pickup"), /positive/);
  assert.equal(s.list().length, 0);
  assert.match(
    customer(s, "A", "2", "1 chicken seekh 1 chicken seekh pickup"),
    /available: 1/,
  );
  assert.equal(s.list()[0].total, undefined);
});
const pickup = "1 chicken seekh pickup 8:45 pm GPay";
test("retry, ownership and double affirmative", () => {
  const s = fixture();
  customer(s, "A", "1", pickup);
  const id = s.list()[0].id;
  assert.match(customer(s, "B", "1", "status " + id), /match nahi/);
  assert.match(customer(s, "B", "2", "confirm " + id + " v1"), /match nahi/);
  const reply = customer(s, "A", "2", "haan");
  assert.match(reply, /₹180/);
  assert.match(reply, /payment pending/);
  assert.equal(customer(s, "A", "2", "haan"), reply);
  assert.equal(customer(s, "A", "3", "haan"), reply);
  assert.match(customer(s, "A", "2", "2 roti"), /conflict/);
  assert.equal(s.list().length, 1);
  assert.equal(s.stock()["chicken seekh"].available, 0);
});
test("late sellout and superseded quote", () => {
  const s = fixture();
  customer(s, "A", "1", pickup);
  const id = s.list()[0].id;
  customer(s, "A", "2", "pickup 9:00");
  assert.match(customer(s, "A", "3", "confirm " + id + " v1"), /Stale/);
  staff(s, "1", "stock chicken seekh 0");
  assert.match(customer(s, "A", "4", "confirm " + id + " v2"), /available: 0/);
  assert.equal(s.list()[0].status, "draft");
});
test("a failed order write rolls back all reserved lines", () => {
  const s = fixture();
  customer(s, "A", "1", "1 chicken seekh 2 roti pickup");
  const before = s.stock();
  s.db.exec(
    "CREATE TRIGGER fail BEFORE UPDATE ON orders BEGIN SELECT RAISE(ABORT,'forced'); END",
  );
  assert.throws(() => customer(s, "A", "2", "haan"), /forced/);
  assert.deepEqual(s.stock(), before);
  s.db.exec("DROP TRIGGER fail");
  assert.match(customer(s, "A", "2", "haan"), /confirmed/);
});
test("approval is tied to staff and an unchanged ticket", () => {
  const s = fixture();
  customer(s, "A", "1", pickup);
  customer(s, "A", "2", "haan");
  const id = s.list()[0].id;
  staff(s, "1", "cooking " + id + " v1");
  customer(s, "A", "3", "cancel order");
  const change = s.list()[0].id;
  customer(s, "A", "4", "approve " + change + " v1");
  assert.equal(s.list()[0].change?.approved, false);
  staff(s, "2", "approve " + change + " v1");
  customer(s, "A", "5", "status");
  staff(s, "3", "ready " + id + " v2");
  assert.match(customer(s, "A", "6", "haan"), /updated/);
  assert.equal(s.list()[1].status, "ready");
  assert.equal(s.stock()["chicken seekh"].available, 0);
});
test("two independent connections race for the last plate and replay after restart", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "zaika-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, "race.sqlite");
  const s = new Store(file);
  s.reset();
  for (const contact of ["A", "B"]) customer(s, contact, "1", pickup);
  s.db.close();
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
  const confirmed = reopened.list().filter((o) => o.status === "confirmed");
  assert.equal(confirmed.length, 1);
  assert.ok(
    replies.includes(customer(reopened, confirmed[0].owner, "2", "haan")),
  );
  assert.equal(reopened.stock()["chicken seekh"].available, 0);
  reopened.db.close();
});
test("non-menu items reply unavailable and paid orders thank the customer", () => {
  const s = fixture();
  for (const msg of [
    "1 pizza pickup",
    "2 paneer tikka delivery",
    "1 chicken biryani and 1 cold drink pickup",
  ]) {
    const reply = customer(s, "M1", msg, msg);
    assert.match(reply, /not available on our menu/i);
    assert.match(reply, /order something else/i);
    assert.equal(s.list("M1").length, 0);
  }
  assert.equal(s.stock()["chicken biryani"].available, 20);

  customer(s, "M2", "1", "1 chicken seekh pickup 8:45 pm GPay");
  customer(s, "M2", "2", "haan");
  const order = s.list("M2")[0];
  const paidReply = staff(s, "p1", `paid ${order.id} v1`);
  assert.match(paidReply, /Thank you for ordering with Zaika Corner/i);
  assert.match(paidReply, /come again/i);
  const updated = s.list("M2")[0];
  assert.equal(updated.paid, true);
  assert.match(updated.decision ?? "", /Thank you for ordering with us/i);
  assert.match(staff(s, "p2", `paid ${order.id} v2`), /already recorded/i);
  s.db.close();
});
