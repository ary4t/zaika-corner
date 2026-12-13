import { defineTool } from "eve/tools";
import { z } from "zod";
import { describe } from "../lib/menu.ts";
import { openDemo } from "../lib/store.ts";

export default defineTool({
  description:
    "Read live menu prices, remaining stock, and the current customer's draft, active, and recent orders before answering questions or suggesting alternatives.",
  inputSchema: z.object({}),
  async execute(_input, ctx) {
    const store = openDemo();
    try {
      const [stock, orders] = await Promise.all([
        store.stock(),
        store.list("eve:" + ctx.session.id),
      ]);
      const menuLines = Object.entries(stock).map(
        ([dish, item]) =>
          `${dish}: ₹${item.price / 100} (${item.available > 0 ? `${item.available} left` : "sold out"})`,
      );
      const orderLines = orders.slice(0, 5).map(
        (o) =>
          `${o.id} v${o.revision} [${o.status}] ${describe(o.lines ?? [])}${
            o.total !== undefined ? ` ₹${o.total / 100}` : ""
          }`,
      );
      return JSON.stringify({
        menu: menuLines,
        orders: orderLines,
      });
    } finally {
      await store.close();
    }
  },
});
