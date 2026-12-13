import { ticket } from "./orders.ts";
import { type Order, type Store, type Status } from "./store.ts";

export function paymentThankYou(o: Order): string {
  return `Payment received for ${o.id}. Thank you for ordering with Zaika Corner — please come again!`;
}

export function addMenuItem(
  store: Store,
  event: string,
  {
    dish,
    pricePaise,
    available,
  }: { dish: string; pricePaise: number; available: number },
): string {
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
    () => {
      if (store.stock()[normalized]) {
        return `${normalized} is already on the menu. Update its stock card below.`;
      }
      store.db
        .prepare("INSERT INTO menu(dish, available, price) VALUES(?,?,?)")
        .run(normalized, available, pricePaise);
      return `Added ${normalized} (₹${pricePaise / 100}, ${available} left) to menu.`;
    },
  );
}
export function queue(store: Store) {
  const orders = store.list();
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
      Object.entries(store.stock())
        .map(([name, s]) => name + " " + s.available)
        .join(", "),
  ].join("\n");
}
export function staff(
  store: Store,
  event: string,
  command: string,
  expectedStock?: number,
) {
  const request =
    expectedStock === undefined
      ? command
      : JSON.stringify([command, expectedStock]);
  return store.receive("staff:Faizan", event, request, () => {
    const stock = command.match(/^stock (.+) (\d+)$/);
    if (
      stock &&
      store.stock()[stock[1]] &&
      Number.isSafeInteger(Number(stock[2]))
    ) {
      if (
        expectedStock !== undefined &&
        store.stock()[stock[1]]?.available !== expectedStock
      )
        return "Stock changed. Refresh and retry.";
      const result = store.db
        .prepare("UPDATE menu SET available=? WHERE dish=?")
        .run(Number(stock[2]), stock[1]);
      return result.changes ? command : "Menu unavailable.";
    }
    const [action, id, revision] = command.split(" ");
    const orders = store.list();
    const o = orders.find((row) => row.id === id);
    if (!o || revision !== "v" + o.revision)
      return "Missing or stale reference. Refresh tickets.";
    if (o.change) {
      if (action === "reject") {
        const target = orders.find((row) => row.id === o.change?.target);
        if (target) {
          target.decision = "Change rejected by cashier.";
          store.save(target);
        }
        store.db.prepare("DELETE FROM orders WHERE id=?").run(id);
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
      store.save(o);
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
      store.save(o);
      return ticket(o) + " | " + paymentThankYou(o);
    } else if (next[o.status] === action) {
      o.status = action as Status;
      if (action === "cooking" && !o.cookingStartedAt) {
        o.cookingStartedAt = new Date().toISOString();
      }
    } else return "Invalid transition.";
    o.revision++;
    store.save(o);
    return ticket(o);
  });
}
