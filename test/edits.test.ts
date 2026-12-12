import { test } from "node:test";
import assert from "node:assert/strict";
import { customer } from "../agent/lib/orders.ts";
import { message } from "../agent/lib/menu.ts";
import { Store } from "../agent/lib/store.ts";

function conversation() {
  const store = new Store(":memory:");
  store.reset();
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
  return { store, send, order: () => store.list()[0] };
}
test("a replayed addition preserves the order and stock until confirmation", () => {
  const { send, store, order } = conversation();
  send("2 chicken biryani pickup 8:45 pm GPay");
  const first = order();
  const reply = send("add 4 roti");
  assert.match(reply, /₹500/);
  assert.equal(customer(store, "C1", "2", "add 4 roti"), reply);
  assert.equal(order().revision, 2);
  assert.equal(store.stock().roti.available, 20);
  assert.match(send("confirm " + first.id + " v1"), /Stale/);
  assert.match(send("confirm " + first.id + " v2"), /confirmed/);
  assert.equal(order().id, first.id);
  assert.equal(order().time, first.time);
  assert.equal(order().payment, "GPay");
  assert.equal(store.stock().roti.available, 16);
  assert.equal(store.stock()["chicken biryani"].available, 18);
});
test("Hinglish edits keep other dishes, delivery and spice instructions", () => {
  const { send, order } = conversation();
  send("1 veg biryani 1 chicken biryani delivery Address: 32 Aliganj");
  send("veg biryani spicy nahi");
  send("veg biryani teen kar do");
  send("chaar roti add kar do");
  send("ek aur roti");
  send("2 roti hata do");
  assert.deepEqual(order().lines, [
    { dish: "veg biryani", qty: 3, note: "no spice" },
    { dish: "chicken biryani", qty: 1 },
    { dish: "roti", qty: 3 },
  ]);
  send("chicken biryani hata do");
  assert.equal(order().lines?.length, 2);
  assert.equal(order().address, "32 Aliganj");
  assert.equal(order().total, 52500);
});
test("unclear edits cannot erase an item or implicitly confirm the old quote", () => {
  const { send, order } = conversation();
  send("1 chicken biryani 1 veg biryani pickup");
  const first = order();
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
    assert.doesNotMatch(send(request), /Confirm\?/);
    assert.deepEqual(order(), first);
  }
  assert.match(send("haan"), /Confirm\?/);
  assert.equal(order().status, "draft");
  send("replace all 2 roti");
  assert.equal(order().total, 3000);
  assert.match(send("remove roti"), /discard/);
  assert.equal(order().lines?.length, 1);
});
test("typed edits and a repeat order keep the previous ticket intact", () => {
  const { send, store, order } = conversation();
  send("2 roti pickup");
  send("haan");
  const original = order();
  send("same as last time");
  send("double it please", {
    edit: { action: "set", target: "roti", quantity: 4 },
  });
  send("wrap separately", {
    edit: { action: "note", target: "roti", note: "separate packs" },
  });
  send("plus two", {
    edit: { action: "add" },
    lines: [{ dish: "roti", qty: 2 }],
  });
  assert.deepEqual(order().lines, [
    { dish: "roti", qty: 4, note: "separate packs" },
    { dish: "roti", qty: 2 },
  ]);
  assert.match(send("remove roti"), /Kaunsi/);
  assert.deepEqual(store.list()[1], original);
  assert.equal(store.stock().roti.available, 18);
});
