import { randomUUID } from "node:crypto";
import { checkDelays, delayThresholdMinutes } from "../agent/lib/delays.ts";
import { customer } from "../agent/lib/orders.ts";
import { queue, staff } from "../agent/lib/staff.ts";
import { openDemo } from "../agent/lib/store.ts";
import { processVoiceOrder } from "../agent/lib/voice.ts";
import { notifyOrderPaid } from "../agent/lib/whatsapp.ts";

const [action, contact, ...rest] = process.argv.slice(2);
const store = openDemo();
const event = process.env.ZAIKA_EVENT ?? randomUUID();

try {
  console.log("Zaika Corner • Sample data");
  if (action === "reset") {
    await store.reset();
    console.log(await queue(store));
  } else if (action === "tickets") {
    console.log(await queue(store));
  } else if (action === "staff" && contact === "delays") {
    const minutes = rest[0] ? Number(rest[0]) : delayThresholdMinutes();
    const result = await checkDelays(store, { thresholdMinutes: minutes });
    console.log(
      result.sent.length
        ? result.sent.map((n) => n.message).join("\n")
        : `No new overdue cooking tickets (>= ${result.thresholdMinutes} min).`,
    );
  } else if (action === "staff" && contact) {
    const reply = await staff(store, event, [contact, ...rest].join(" "));
    if (contact === "paid" && reply.includes("Thank you for ordering")) {
      const paidOrder = (await store.list()).find((o) => o.id === rest[0]);
      if (paidOrder) {
        await notifyOrderPaid(store, paidOrder);
      }
    }
    console.log(reply);
  } else if (action === "voice" && contact && rest.length) {
    const result = await processVoiceOrder(store, {
      owner: "demo:" + contact,
      event,
      transcript: rest.join(" "),
    });
    console.log(result.reply);
  } else if (["chat", "phone"].includes(action) && contact && rest.length) {
    console.log(
      await customer(
        store,
        "demo:" + contact,
        event,
        rest.join(" "),
        action === "phone" ? "Phone" : "WhatsApp",
      ),
    );
  } else {
    console.error(
      "Use chat CONTACT MESSAGE | phone CONTACT NOTE | voice CONTACT TRANSCRIPT | staff COMMAND | staff delays [MIN] | tickets | reset",
    );
    process.exitCode = 1;
  }
} finally {
  await store.close();
}
