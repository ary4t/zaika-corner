import { defineTool } from "eve/tools";
import { message as orderMessage } from "../lib/menu.ts";
import { customer } from "../lib/orders.ts";
import { openDemo } from "../lib/store.ts";
export default defineTool({
  description:
    "Handle the current customer's message. Only pass explicit order details. Use {} for status, menu and confirmation.",
  inputSchema: orderMessage,
  async execute(fields, ctx) {
    const message = ctx.messages.findLast((m) => m.role === "user");
    const text =
      typeof message?.content === "string"
        ? message.content
        : message?.content
            .filter((p) => p.type === "text")
            .map((p) => p.text)
            .join(" ");
    if (!text) return "Please send your order as text.";
    const store = openDemo();
    try {
      return await customer(
        store,
        "eve:" + ctx.session.id,
        ctx.session.turn.id,
        text,
        "eve",
        Object.keys(fields).length ? fields : undefined,
      );
    } finally {
      await store.close();
    }
  },
});
