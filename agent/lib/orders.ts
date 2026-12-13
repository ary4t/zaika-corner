import { revise } from "./edits.ts";
import { ZodError } from "zod";
import { randomUUID } from "node:crypto";
import {
  buildTargetsPattern,
  describe,
  findUnavailableItems,
  parse,
  type Details,
  type Message,
  type Line,
} from "./menu.ts";
import { type Order, type OrderStore, type Stock, type StoreTx } from "./store.ts";

const active = ["confirmed", "cooking", "ready"];
export function ticket(o: Order) {
  return [
    o.id + " v" + o.revision,
    o.status,
    describe(o.lines ?? []),
    o.mode,
    o.time,
    o.address,
    o.total === undefined ? "" : "₹" + o.total / 100,
    o.payment,
    o.status === "cancelled"
      ? "cancelled — check settlement"
      : o.paid
        ? "paid"
        : "payment pending",
    o.decision,
    o.updated,
  ]
    .filter(Boolean)
    .join(" | ");
}
function counts(lines: Line[]) {
  const map = new Map<string, number>();
  for (const l of lines) map.set(l.dish, (map.get(l.dish) ?? 0) + l.qty);
  return map;
}
function check(o: Order, stock: Stock, original?: Order) {
  if (o.change && original?.revision !== o.change.base)
    return "Ticket changed. Discard this request and ask again.";
  if (!o.change?.cancel) {
    if (!o.lines?.length) return "Kaun si dish aur kitni plates chahiye?";
    if (o.lines.some((l) => l.dish === "seekh"))
      return (
        "Chicken ya mutton seekh?" +
        (!o.address && o.mode === "delivery"
          ? " Full address bhi bhejiye (Address: house, area)."
          : "")
      );
    if (!o.mode) return "Pickup ya delivery?";
    if (
      o.mode === "delivery" &&
      (!o.address ||
        /^(gomti nagar|aliganj|same as last time)$/i.test(o.address) ||
        o.address.split(/\s+/).length < 2)
    )
      return "Full delivery address bhejiye (Address: house, area).";
  }
  const menuNames = Object.keys(stock);
  for (const l of o.lines ?? []) {
    if (l.dish !== "seekh" && !stock[l.dish]) {
      return `${l.dish} is not available on our menu. Please order something else from the menu (send 'menu' to view available dishes).`;
    }
  }
  const before = counts(original?.lines ?? []),
    after = counts(o.lines ?? []);
  const delta = new Map<string, number>();
  let total = 0;
  for (const dish of menuNames) {
    const qty = after.get(dish) ?? 0;
    if (!Number.isSafeInteger(total + qty * stock[dish].price))
      return "Please check this quantity with the counter.";
    const difference = qty - (before.get(dish) ?? 0);
    if (difference > stock[dish].available) {
      const alternative =
        menuNames.find(
          (n) =>
            n !== dish &&
            stock[n].available > 0 &&
            n.endsWith(dish.split(" ").at(-1)!),
        ) ??
        (dish.endsWith("seekh") && stock.galouti?.available > 0
          ? "galouti"
          : undefined);
      return (
        dish +
        " available: " +
        stock[dish].available +
        "." +
        (alternative
          ? " " +
            alternative +
            " ₹" +
            stock[alternative].price / 100 +
            " chahiye? ‘replace all’ ke saath poori list aur quantity bhejiye."
          : " Counter se check kijiye.")
      );
    }
    total += qty * stock[dish].price;
    if (difference > 0 || original?.status === "confirmed")
      delta.set(dish, difference);
  }
  return { total, delta };
}
async function quote(tx: StoreTx, o: Order, original?: Order) {
  const result = check(o, await tx.stock(), original);
  const total = typeof result === "string" ? undefined : result.total;
  if (o.change && o.total !== total) o.change.approved = false;
  o.total = total;
  await tx.save(o);
  if (typeof result === "string") return result;
  const summary = o.change?.cancel ? "Cancel " + original?.id : ticket(o);
  if (o.change && !o.change.approved)
    return summary + " — Counter approval pending. Original order active hai.";
  return (
    summary + " — Confirm? Reply haan or confirm " + o.id + " v" + o.revision
  );
}
async function confirm(tx: StoreTx, o: Order, original?: Order) {
  if (
    o.change &&
    (!original ||
      original.revision !== o.change.base ||
      !active.includes(original.status))
  )
    return "Order updated. Please request a fresh change.";
  if (o.change && !o.change.approved)
    return "Counter approval pending. Original order active hai.";
  const result = check(o, await tx.stock(), original);
  if (typeof result === "string" || result.total !== o.total) {
    o.revision++;
    if (o.change) o.change.approved = false;
    return quote(tx, o, original);
  }
  for (const [dish, qty] of result.delta)
    if (qty) await tx.deductStock(dish, qty);
  if (original) {
    original.decision =
      original.paid && original.total !== o.total
        ? "Payment adjustment requires cashier review."
        : undefined;
    original.lines = o.change?.cancel ? original.lines : o.lines;
    if (o.change?.cancel) original.status = "cancelled";
    else if (original.status === "ready") original.status = "cooking";
    if (original.total !== o.total) original.paid = false;
    original.total = o.total;
    original.revision++;
    await tx.save(original);
    await tx.deleteOrder(o.id);
    return ticket(original);
  }
  o.status = "confirmed";
  await tx.save(o);
  return ticket(o);
}
function draft(owner: string, channel: string, fields: Details): Order {
  return {
    ...fields,
    id: "ZK-" + randomUUID().slice(0, 8).toUpperCase(),
    owner,
    channel,
    revision: 1,
    status: "draft",
    updated: "",
  };
}
export async function customer(
  store: OrderStore,
  owner: string,
  event: string,
  text: string,
  channel = "WhatsApp",
  extracted?: Message,
): Promise<string> {
  return store.receive(
    owner,
    event,
    JSON.stringify([channel, text]),
    async (tx) => {
      const value = text.trim().toLowerCase();
      const stock = await tx.stock();
      const menuNames = Object.keys(stock);
      if (!menuNames.length) return "Run npm run demo:reset first.";
      const intent = extracted?.intent;
      if (value === "menu" || intent === "menu")
        return menuNames
          .map(
            (d) =>
              d + " ₹" + stock[d].price / 100 + " (" + stock[d].available + ")",
          )
          .join("\n");
      const orders = await tx.list(owner);
      const pending = orders.find((o) => o.status === "draft");
      const ref = text.match(/\bZK-[a-f0-9]+\b/i)?.[0].toUpperCase();
      const selected = ref ? orders.find((o) => o.id === ref) : undefined;
      const missing =
        "Is number se order match nahi hua. Order ID bhejiye ya counter se check karwa lijiye.";
      if (ref && !selected) return missing;
      const accepted = orders.filter((o) => active.includes(o.status));
      const current =
        selected ?? (accepted.length === 1 ? accepted[0] : undefined);
      if (
        /^(haan|yes|confirm|haan confirm|confirm kar do|haan,? confirm kar do)[.!]?$/i.test(
          value,
        ) ||
        /^confirm zk-[a-f0-9]+ v\d+$/.test(value) ||
        intent === "confirm"
      ) {
        if (!pending)
          return selected
            ? ticket(selected)
            : orders[0]
              ? ticket(orders[0])
              : missing;
        const token = pending.id + " v" + pending.revision;
        if (ref && !value.endsWith(token.toLowerCase()))
          return "Stale quote. Please review the latest summary.";
        const previousReply = await tx.latestReceiptReply(owner);
        if (!ref && !String(previousReply).includes("confirm " + token)) {
          return quote(
            tx,
            pending,
            orders.find((o) => o.id === pending.change?.target),
          );
        }
        return confirm(
          tx,
          pending,
          orders.find((o) => o.id === pending.change?.target),
        );
      }
      if (/status|kahan|where|kahaan/.test(value) || intent === "status") {
        if (pending?.change && !ref)
          return quote(
            tx,
            pending,
            orders.find((o) => o.id === pending.change?.target),
          );
        if (current) return ticket(current);
        if (accepted.length > 1) return "Kaunsa order? Order ID bhejiye.";
        return pending ? ticket(pending) : missing;
      }
      if (value === "discard" && pending) {
        await tx.deleteOrder(pending.id);
        return "Draft discarded. Existing tickets unchanged.";
      }
      if (intent === "question") {
        if (extracted?.answer) return extracted.answer;
        return (
          (current ? ticket(current) + "\n" : "") +
          menuNames
            .map(
              (d) =>
                d +
                " ₹" +
                stock[d].price / 100 +
                " (" +
                stock[d].available +
                ")",
            )
            .join("\n")
        );
      }
      if (pending?.change)
        return "Change pending. Check status or discard this request first.";
      let fields: Message;
      try {
        fields = extracted ?? parse(text, menuNames);
      } catch (error) {
        if (error instanceof ZodError)
          return "Please send a positive whole quantity for each dish.";
        throw error;
      }
      const wantsCancel =
        intent === "cancel_ticket" ||
        /^(cancel|cancel order|cancel my order)( zk-[a-f0-9]+)?$/.test(value);
      const unavailable = findUnavailableItems(text, menuNames);
      if (unavailable.length > 0 && !wantsCancel) {
        return `${unavailable.join(", ")} is not available on our menu. Please order something else from the menu (send 'menu' to view available dishes).`;
      }
      if (
        intent === "cancel_ticket" ||
        intent === "replace_ticket" ||
        /cancel|replace(?! all\b)|instead/.test(value) ||
        (!pending && /hata do/.test(value))
      ) {
        if (pending) return "Please finish or discard the current draft first.";
        if (!current || !active.includes(current.status))
          return accepted.length > 1 ? "Order ID bhejiye." : missing;
        const cancel = wantsCancel;
        let lines: Line[] = [];
        if (!cancel) {
          const old = value.split(/add|instead of| ki jagah| with /)[0];
          const replaceTarget = fields.replaceTarget;
          const matches = (current.lines ?? []).filter((l) =>
            replaceTarget
              ? l.dish === replaceTarget || l.dish.endsWith(" " + replaceTarget)
              : old.includes(l.dish) ||
                (old.includes("seekh") && l.dish.endsWith("seekh")),
          );
          if (matches.length !== 1 || !fields.lines?.length)
            return "Please specify the item to replace and the new item quantity.";
          lines = [
            ...current.lines!.filter((l) => l !== matches[0]),
            ...fields.lines,
          ];
        }
        const proposal = draft(owner, channel, {
          mode: current.mode,
          address: current.address,
          payment: current.payment,
          time: current.time,
          lines,
        });
        proposal.paid = false;
        proposal.change = {
          target: current.id,
          base: current.revision,
          cancel,
          approved: false,
        };
        return quote(tx, proposal, current);
      }
      if (intent === "repeat_last" || /same as|usual|last time/.test(value)) {
        if (pending) return "Finish or discard the current draft first.";
        const last = orders.find(
          (o) => o.status !== "draft" && o.status !== "cancelled",
        );
        if (!last) return "Pichhla order nahi mila. Items aur quantity bhejiye.";
        return quote(
          tx,
          draft(owner, channel, {
            lines: last.lines,
            mode: fields.mode ?? last.mode,
            address: fields.address ?? last.address,
            time: fields.time,
            payment: fields.payment ?? last.payment,
          }),
        );
      }
      if (pending && ref && pending.id !== ref)
        return "Please finish or discard the current draft first.";
      const {
        edit,
        edits: _edits,
        intent: _intent,
        answer: _answer,
        replaceTarget: _replaceTarget,
        ...updates
      } = fields;
      const lines = pending
        ? revise(pending.lines ?? [], text, fields, menuNames)
        : fields.lines;
      if (typeof lines === "string") return lines;
      if (
        !pending &&
        (/\b(remove|hatao|delete)\b/.test(value) ||
          (edit && edit.action !== "add" && edit.action !== "replace") ||
          Boolean(_edits?.length && !lines?.length))
      )
        return "No open draft. Please check status or send a new order.";
    const mentionedTargets =
      value.match(buildTargetsPattern(menuNames)) ?? [];
    if (
      !pending &&
      ((!lines &&
        !fields.mode &&
        !fields.address &&
        mentionedTargets.length > 0) ||
        (!extracted && mentionedTargets.length > (lines?.length ?? 0)))
    )
      return "Kitni plates chahiye? Please include a quantity for each item.";
    if (!lines && !Object.values(fields).some(Boolean))
      return "Items aur quantity bhejiye, jaise 1 chicken biryani pickup. Menu ke liye menu likhiye.";
    const o = pending
      ? { ...pending, ...updates, revision: pending.revision + 1 }
      : draft(owner, channel, updates);
    if (lines) o.lines = lines;
    if (o.mode === "pickup") delete o.address;
    return quote(tx, o);
  });
}
