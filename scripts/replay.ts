import assert from "node:assert/strict";
import { customer } from "../agent/lib/orders.ts";
import { staff, queue } from "../agent/lib/staff.ts";
import { Store } from "../agent/lib/store.ts";
const store = new Store(":memory:");
store.reset();
let seq = 0;
function send(owner: string, text: string, channel = "WhatsApp") {
  const reply = customer(store, owner, String(++seq), text, channel);
  console.log(channel, owner, ">", text, "\n ", reply);
  return reply;
}
function counter(cmd: string) {
  console.log("Counter >", cmd, "\n ", staff(store, String(++seq), cmd));
}
function latest(owner: string) {
  return store.list(owner)[0];
}
console.log("Friday replay • fictional sample data • times IST");
counter("stock mutton seekh 1");
for (const dish of ["2 roti", "1 veg biryani", "1 chicken biryani"]) {
  send("regular", dish + " delivery Address: 12 Park Road");
  send("regular", "haan");
  const id = latest("regular").id;
  counter("cooking " + id + " v1");
  counter("ready " + id + " v2");
  counter("dispatched " + id + " v3");
}
console.log("8:02 pm");
assert.match(
  send(
    "A",
    "Bhaiya 2 chicken biryani 1 seekh 4 roti. Gomti Nagar. Jaldi bhejna",
  ),
  /Chicken ya mutton/,
);
send("A", "Mutton seekh. Address: 12 Gomti Nagar");
send("A", "haan");
const first = latest("A");
assert.equal(first.status, "confirmed");
console.log("8:09 pm");
send(
  "Sharma-1",
  "Sharma ji — 1 mutton biryani, 2 galouti, pickup 8:45",
  "Phone",
);
send("Sharma-1", "haan", "Phone");
console.log("8:15 pm");
assert.match(
  send("regular", "Same as last time pls. Address same."),
  /chicken biryani/,
);
assert.equal(latest("regular").status, "draft");
console.log("8:21 pm");
send(
  "B",
  "Ek veg biryani, but bilkul spicy nahi, bacche ke liye hai. Aur ek chicken biryani normal. Payment GPay karunga.",
  "Transcript",
);
send("B", "pickup 9:00 pm");
send("B", "haan");
assert.deepEqual(
  latest("B").lines?.map((l) => l.note),
  ["no spice", "normal"],
);
assert.equal(latest("B").payment, "GPay");
counter("cooking " + first.id + " v" + first.revision);
console.log("8:26 pm");
send("A", "Cancel the seekh from my order, add 2 galouti instead.");
const change = latest("A");
assert.ok(change.change);
assert.equal(store.list("A")[1].status, "cooking");
counter("approve " + change.id + " v1");
send("A", "status");
send("A", "haan");
assert.equal(latest("A").id, first.id);
assert.equal(latest("A").lines?.at(-1)?.dish, "galouti");
assert.equal(store.stock()["mutton seekh"].available, 0);
console.log("8:33 pm");
send("Sharma-2", "Sharma ji — 2 chicken biryani, delivery, Aliganj.", "Phone");
send("Sharma-2", "Address: 32 Aliganj", "Phone");
send("Sharma-2", "haan", "Phone");
assert.notEqual(latest("Sharma-1").id, latest("Sharma-2").id);
assert.equal(latest("Sharma-2").status, "confirmed");
console.log("8:40 pm");
counter("stock mutton seekh 0");
counter("stock chicken seekh 6");
assert.match(send("C", "1 mutton seekh pickup"), /chicken seekh/);
console.log("8:52 pm");
assert.match(send("unknown", "Order kahan hai?? 50 min ho gaye."), /Order ID/);
assert.equal(store.list("unknown").length, 0);
console.log(queue(store));
console.log("All eight Friday events verified.");
store.db.close();
