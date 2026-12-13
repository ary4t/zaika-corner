import { defineDynamic, defineInstructions } from "eve/instructions";
import { describe } from "../lib/menu.ts";
import { openDemo } from "../lib/store.ts";

export default defineDynamic(async (ctx) => {
  const turnKey = ctx.turn?.id ?? null;
  const snapshot = await ctx.memo(
    ["zaika-context", ctx.session.id, turnKey],
    async () => {
      const store = openDemo();
      try {
        const [stock, orders] = await Promise.all([
          store.stock(),
          store.list("eve:" + ctx.session.id),
        ]);
        const menuText = Object.entries(stock)
          .map(
            ([dish, info]) =>
              `- ${dish}: ₹${info.price / 100} (${info.available > 0 ? `${info.available} left` : "sold out"})`,
          )
          .join("\n");
        const orderText = orders
          .slice(0, 3)
          .map(
            (o) =>
              `${o.id} v${o.revision} [${o.status}] ${describe(o.lines ?? [])}${
                o.total !== undefined ? ` ₹${o.total / 100}` : ""
              }`,
          )
          .join("\n");
        return [
          "Live Zaika Corner context:",
          menuText ? "Menu & stock:\n" + menuText : "Menu unavailable.",
          orderText
            ? "Customer tickets:\n" + orderText
            : "Customer tickets: none",
        ].join("\n");
      } finally {
        await store.close();
      }
    },
  );

  return snapshot
    ? defineInstructions({ content: snapshot, role: "user" })
    : null;
});
