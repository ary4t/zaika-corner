import { randomUUID } from "node:crypto";
import { customer } from "../agent/lib/orders.ts";
import { queue, staff } from "../agent/lib/staff.ts";
import { openDemo } from "../agent/lib/store.ts";
const [action, contact, ...rest] = process.argv.slice(2);
const store = openDemo();
const event = process.env.ZAIKA_EVENT ?? randomUUID();
try {
  console.log("Zaika Corner • Sample data");
  if (action === "reset") {
    store.reset();
    console.log(queue(store));
  } else if (action === "tickets") console.log(queue(store));
  else if (action === "staff" && contact)
    console.log(staff(store, event, [contact, ...rest].join(" ")));
  else if (["chat", "phone"].includes(action) && contact && rest.length)
    console.log(
      customer(
        store,
        "demo:" + contact,
        event,
        rest.join(" "),
        action === "phone" ? "Phone" : "WhatsApp",
      ),
    );
  else {
    console.error(
      "Use chat CONTACT MESSAGE | phone CONTACT NOTE | staff COMMAND | tickets | reset",
    );
    process.exitCode = 1;
  }
} finally {
  store.db.close();
}
