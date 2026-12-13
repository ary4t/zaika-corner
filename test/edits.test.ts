import { test } from "node:test";
import assert from "node:assert/strict";
import { customer } from "../agent/lib/orders.ts";
import { message } from "../agent/lib/menu.ts";
import { Store } from "../agent/lib/store.ts";

async function conversation() {
  const store = new Store(":memory:");
  await store.reset();
  let turn = 0;
  function send(text: string, fields?: unknown) {
    return customer(
      store,
      "C1",
      String(++turn),
      text,
      "WhatsApp",
      fields ? message.parse(fields) : undefined,
    );
  }
  return { store, send, order: async () => (await store.list())[0] };
}
test("a replayed addition preserves the order and stock until confirmation", async () => {
  const { send, store, order } = await conversation();
  await send("2 chicken biryani pickup 8:45 pm GPay");
  const first = await order();
  const reply = await send("add 4 roti");
  assert.match(reply, /₹500/);
  assert.equal(await customer(store, "C1", "2", "add 4 roti"), reply);
  assert.equal((await order()).revision, 2);
  assert.equal((await store.stock()).roti.available, 20);
  assert.match(await send("confirm " + first.id + " v1"), /Stale/);
  assert.match(await send("confirm " + first.id + " v2"), /confirmed/);
  assert.equal((await order()).id, first.id);
  assert.equal((await order()).time, first.time);
  assert.equal((await order()).payment, "GPay");
  assert.equal((await store.stock()).roti.available, 16);
  assert.equal((await store.stock())["chicken biryani"].available, 18);
});
test("Hinglish edits keep other dishes, delivery and spice instructions", async () => {
  const { send, order } = await conversation();
  await send("1 veg biryani 1 chicken biryani delivery Address: 32 Aliganj");
  await send("veg biryani spicy nahi");
  await send("veg biryani teen kar do");
  await send("chaar roti add kar do");
  await send("ek aur roti");
  await send("2 roti hata do");
  assert.deepEqual((await order()).lines, [
    { dish: "veg biryani", qty: 3, note: "no spice" },
    { dish: "chicken biryani", qty: 1 },
    { dish: "roti", qty: 3 },
  ]);
  await send("chicken biryani hata do");
  assert.equal((await order()).lines?.length, 2);
  assert.equal((await order()).address, "32 Aliganj");
  assert.equal((await order()).total, 52500);
});
test("unclear edits cannot erase an item or implicitly confirm the old quote", async () => {
  const { send, order } = await conversation();
  await send("1 chicken biryani 1 veg biryani pickup");
  const first = await order();
  for (const request of [
    "biryani 3 kar do",
    "remove 2 veg biryani",
    "make it 3",
    "remove paneer",
    "add 2 roti and 1 paneer",
    "replace all 1 veg biryani and 2 naan",
    "2 roti",
    "remove veg biryani and add 2 roti",
    "set veg biryani to 0",
  ]) {
    assert.doesNotMatch(await send(request), /Confirm\?/);
    assert.deepEqual(await order(), first);
  }
  assert.match(await send("haan"), /Confirm\?/);
  assert.equal((await order()).status, "draft");
  await send("replace all 2 roti");
  assert.equal((await order()).total, 3000);
  assert.match(await send("remove roti"), /discard/);
  assert.equal((await order()).lines?.length, 1);
});
test("typed edits and a repeat order keep the previous ticket intact", async () => {
  const { send, store, order } = await conversation();
  await send("2 roti pickup");
  await send("haan");
  const original = await order();
  await send("same as last time");
  await send("double it please", {
    edit: { action: "set", target: "roti", quantity: 4 },
  });
  await send("wrap separately", {
    edit: { action: "note", target: "roti", note: "separate packs" },
  });
  await send("plus two", {
    edit: { action: "add" },
    lines: [{ dish: "roti", qty: 2 }],
  });
  assert.deepEqual((await order()).lines, [
    { dish: "roti", qty: 4, note: "separate packs" },
    { dish: "roti", qty: 2 },
  ]);
  assert.match(await send("remove roti"), /Kaunsi/);
  assert.deepEqual((await store.list())[1], original);
  assert.equal((await store.stock()).roti.available, 18);
});

test("atomic compound edits apply multi-step AI updates and roll back on invalid steps", async () => {
  const { send, order } = await conversation();
  await send("2 chicken biryani, 4 roti pickup 8:30 pm");
  const initial = await order();
  assert.equal(initial.total, 50000);

  // Compound AI batch: -1 roti, set biryani note, add 1 galouti
  const batchReply = await send("1 roti kam karo, biryani kam mirch, aur 1 galouti add karo", {
    edits: [
      { action: "remove", target: "roti", quantity: 1 },
      { action: "note", target: "chicken biryani", note: "less spicy" },
      { action: "add", lines: [{ dish: "galouti", qty: 1 }] },
    ],
  });
  assert.match(batchReply, /₹645/);
  const updated = await order();
  assert.equal(updated.revision, 2);
  assert.deepEqual(updated.lines, [
    { dish: "chicken biryani", qty: 2, note: "less spicy" },
    { dish: "roti", qty: 3 },
    { dish: "galouti", qty: 1 },
  ]);

  // Partial invalid batch (step 2 removes more roti than exist) leaves draft intact at v2
  const invalidReply = await send("galouti 2 karo aur 10 roti hatao", {
    edits: [
      { action: "set", target: "galouti", quantity: 2 },
      { action: "remove", target: "roti", quantity: 10 },
    ],
  });
  assert.match(invalidReply, /Draft mein sirf 3 roti hai/);
  assert.deepEqual(await order(), updated);
});
