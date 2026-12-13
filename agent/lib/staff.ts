import { ticket } from "./orders.ts";
import { type Order, type OrderStore, type Status } from "./store.ts";

export function paymentThankYou(o: Order): string {
  return `Payment received for ${o.id}. Thank you for ordering with Zaika Corner — please come again!`;
}

export async function addMenuItem(
  store: OrderStore,
  event: string,
  {
    dish,
    pricePaise,
    available,
  }: { dish: string; pricePaise: number; available: number },
): Promise<string> {
  const normalized = dish.trim().toLowerCase().replace(/\s+/g, " ");
  if (
    !normalized ||
    ["seekh", "biryani", "all"].includes(normalized) ||
    !/^[a-z0-9][a-z0-9 ]{0,48}[a-z0-9]$|^[a-z]{2,30}$/.test(normalized)
  ) {
    return "Enter a valid dish name (letters/numbers, e.g. paneer tikka).";
  }
  if (!Number.isSafeInteger(pricePaise) || pricePaise < 100) {
    return "Price must be at least ₹1.";
  }
  if (!Number.isSafeInteger(available) || available < 0) {
    return "Available stock must be 0 or greater.";
  }
  return store.receive(
    "staff:Faizan",
    event,
    JSON.stringify(["menu:add", normalized, pricePaise, available]),
    async (tx) => {
      const currentStock = await tx.stock();
      if (currentStock[normalized]) {
        return `${normalized} is already on the menu. Update its stock card below.`;
      }
      await tx.addDish(normalized, available, pricePaise);
      return `Added ${normalized} (₹${pricePaise / 100}, ${available} left) to menu.`;
    },
  );
}
export async function queue(store: OrderStore): Promise<string> {
  const [orders, stock] = await Promise.all([store.list(), store.stock()]);
  const rows = orders
    .filter((o) => !["collected", "dispatched", "cancelled"].includes(o.status))
    .map((o) => {
      const label = o.change
        ? (o.change.approved ? "Awaiting customer" : "Review") +
          " " +
          o.change.target +
          " " +
          (o.change.cancel ? "CANCEL" : "REPLACE")
        : o.status === "draft"
          ? "Draft"
          : "Kitchen";
      return [label, o.owner, o.channel, ticket(o)].join(" | ");
    });
  return [
    ...rows,
    "Stock: " +
      Object.entries(stock)
        .map(([name, s]) => name + " " + s.available)
        .join(", "),
  ].join("\n");
}
export async function staff(
  store: OrderStore,
  event: string,
  command: string,
  expectedStock?: number,
): Promise<string> {
  const request =
    expectedStock === undefined
      ? command
      : JSON.stringify([command, expectedStock]);
  return store.receive("staff:Faizan", event, request, async (tx) => {
    const stockMatch = command.match(/^stock (.+) (\d+)$/);
    const currentStock = await tx.stock();
    if (
      stockMatch &&
      currentStock[stockMatch[1]] &&
      Number.isSafeInteger(Number(stockMatch[2]))
    ) {
      if (
        expectedStock !== undefined &&
        currentStock[stockMatch[1]]?.available !== expectedStock
      )
        return "Stock changed. Refresh and retry.";
      const updated = await tx.updateStock(
        stockMatch[1],
        Number(stockMatch[2]),
      );
      return updated ? command : "Menu unavailable.";
    }
    const [action, id, revision] = command.split(" ");
    const orders = await tx.list();
    const o = orders.find((row) => row.id === id);
    if (!o || revision !== "v" + o.revision)
      return "Missing or stale reference. Refresh tickets.";
    if (action === "delete") {
      if (orders.some((row) => row.change?.target === o.id))
        return "Change pending. Review before deleting.";
      if (o.status === "confirmed" && !o.change) {
        for (const line of o.lines ?? []) {
          if (currentStock[line.dish]) {
            await tx.deductStock(line.dish, -line.qty);
          }
        }
      }
      await tx.deleteOrder(o.id);
      return `Deleted ${o.id} v${o.revision}.`;
    }
    if (o.change) {
      if (action === "reject") {
        const target = orders.find((row) => row.id === o.change?.target);
        if (target) {
          target.decision = "Change rejected by cashier.";
          await tx.save(target);
        }
        await tx.deleteOrder(id);
        return "Rejected. Original ticket retained.";
      }
      const base = orders.find((row) => row.id === o.change?.target);
      if (
        action !== "approve" ||
        !base ||
        base.revision !== o.change.base ||
        o.total === undefined ||
        o.change.approved
      )
        return "Cannot approve. Refresh request.";
      o.change.approved = true;
      o.revision++;
      await tx.save(o);
      return "Approved. Awaiting customer confirmation. " + ticket(o);
    }
    if (["draft", "cancelled"].includes(o.status)) return "Ticket unavailable.";
    const next: Partial<Record<Status, string>> = {
      confirmed: "cooking",
      cooking: "ready",
      ready: o.mode === "delivery" ? "dispatched" : "collected",
    };
    if (action === "paid") {
      if (o.paid) return "Payment already recorded. " + ticket(o);
      o.paid = true;
      o.decision = "Thank you for ordering with us! Please come again.";
      o.revision++;
      await tx.save(o);
      return ticket(o) + " | " + paymentThankYou(o);
    } else if (next[o.status] === action) {
      o.status = action as Status;
      if (action === "cooking" && !o.cookingStartedAt) {
        o.cookingStartedAt = new Date().toISOString();
      }
    } else return "Invalid transition.";
    o.revision++;
    await tx.save(o);
    return ticket(o);
  });
}
