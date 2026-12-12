import { names } from "./menu.ts";
import { ticket } from "./orders.ts";
import { type Store, type Status } from "./store.ts";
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
      names.some((n) => n === stock[1]) &&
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
    if (action === "paid") o.paid = true;
    else if (next[o.status] === action) {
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
