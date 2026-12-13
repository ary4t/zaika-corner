import assert from "node:assert/strict";
import { customer } from "../agent/lib/orders.ts";
import { staff, queue } from "../agent/lib/staff.ts";
import { Store } from "../agent/lib/store.ts";
const store = new Store(":memory:");
await store.reset();
let seq = 0;
async function send(owner: string, text: string, channel = "WhatsApp") {
  const reply = await customer(store, owner, String(++seq), text, channel);
  console.log(channel, owner, ">", text, "\n ", reply);
  return reply;
}
async function counter(cmd: string) {
  console.log("Counter >", cmd, "\n ", await staff(store, String(++seq), cmd));
}
async function latest(owner: string) {
  return (await store.list(owner))[0];
}
console.log("Friday replay • fictional sample data • times IST");
await counter("stock mutton seekh 1");
for (const dish of ["2 roti", "1 veg biryani", "1 chicken biryani"]) {
  await send("regular", dish + " delivery Address: 12 Park Road");
  await send("regular", "haan");
  const id = (await latest("regular")).id;
  await counter("cooking " + id + " v1");
  await counter("ready " + id + " v2");
  await counter("dispatched " + id + " v3");
}
console.log("8:02 pm");
assert.match(
  await send(
    "A",
    "Bhaiya 2 chicken biryani 1 seekh 4 roti. Gomti Nagar. Jaldi bhejna",
  ),
  /Chicken ya mutton/,
);
await send("A", "Mutton seekh. Address: 12 Gomti Nagar");
await send("A", "haan");
const first = await latest("A");
assert.equal(first.status, "confirmed");
console.log("8:09 pm");
await send(
  "Sharma-1",
  "Sharma ji — 1 mutton biryani, 2 galouti, pickup 8:45",
  "Phone",
);
await send("Sharma-1", "haan", "Phone");
console.log("8:15 pm");
assert.match(
  await send("regular", "Same as last time pls. Address same."),
  /chicken biryani/,
);
assert.equal((await latest("regular")).status, "draft");
console.log("8:21 pm");
await send(
  "B",
  "Ek veg biryani, but bilkul spicy nahi, bacche ke liye hai. Aur ek chicken biryani normal. Payment GPay karunga.",
  "Transcript",
);
await send("B", "pickup 9:00 pm");
await send("B", "haan");
assert.deepEqual(
  (await latest("B")).lines?.map((l) => l.note),
  ["no spice", "normal"],
);
assert.equal((await latest("B")).payment, "GPay");
await counter("cooking " + first.id + " v" + first.revision);
console.log("8:26 pm");
await send("A", "Cancel the seekh from my order, add 2 galouti instead.");
const change = await latest("A");
assert.ok(change.change);
assert.equal((await store.list("A"))[1].status, "cooking");
await counter("approve " + change.id + " v1");
await send("A", "status");
await send("A", "haan");
assert.equal((await latest("A")).id, first.id);
assert.equal((await latest("A")).lines?.at(-1)?.dish, "galouti");
assert.equal((await store.stock())["mutton seekh"].available, 0);
console.log("8:33 pm");
await send("Sharma-2", "Sharma ji — 2 chicken biryani, delivery, Aliganj.", "Phone");
await send("Sharma-2", "Address: 32 Aliganj", "Phone");
await send("Sharma-2", "haan", "Phone");
assert.notEqual((await latest("Sharma-1")).id, (await latest("Sharma-2")).id);
assert.equal((await latest("Sharma-2")).status, "confirmed");
console.log("8:40 pm");
await counter("stock mutton seekh 0");
await counter("stock chicken seekh 6");
assert.match(await send("C", "1 mutton seekh pickup"), /chicken seekh/);
console.log("8:52 pm");
assert.match(await send("unknown", "Order kahan hai?? 50 min ho gaye."), /Order ID/);
assert.equal((await store.list("unknown")).length, 0);
console.log(await queue(store));
console.log("All eight Friday events verified.");
await store.close();
