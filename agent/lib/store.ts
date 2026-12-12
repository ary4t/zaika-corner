import { DatabaseSync } from "node:sqlite";
import { mkdirSync } from "node:fs";
import { resolve } from "node:path";
import { names, prices, type Details } from "./menu.ts";

export type Status =
  | "draft"
  | "confirmed"
  | "cooking"
  | "ready"
  | "collected"
  | "dispatched"
  | "cancelled";
export type Order = Details & {
  id: string;
  owner: string;
  channel: string;
  revision: number;
  status: Status;
  updated: string;
  cookingStartedAt?: string;
  delayNotifiedAt?: string;
  decision?: string;
  total?: number;
  paid?: boolean;
  change?: { target: string; base: number; cancel: boolean; approved: boolean };
};
export type OutboundMessage = {
  deliveryId: string;
  actor: string;
  recipient: string;
  orderId?: string;
  body: string;
  status: string;
  created: string;
};
export type DelayNotification = {
  orderId: string;
  revision: number;
  recipient: string;
  message: string;
  notifiedAt: string;
};
export type Stock = Record<string, { available: number; price: number }>;
export function openDemo(root = process.cwd()) {
  mkdirSync(resolve(root, "data"), { recursive: true });
  return new Store(
    resolve(
      root,
      process.env.ZAIKA_EVAL === "1" ? "data/eval.sqlite" : "data/demo.sqlite",
    ),
  );
}
export class Store {
  db: DatabaseSync;
  constructor(path: string) {
    this.db = new DatabaseSync(path, { timeout: 3000 });
    this.db.exec(`
 CREATE TABLE IF NOT EXISTS menu(dish TEXT PRIMARY KEY, available INTEGER NOT NULL CHECK(available>=0),price INTEGER NOT NULL);
 CREATE TABLE IF NOT EXISTS orders(id TEXT PRIMARY KEY,owner TEXT NOT NULL,body TEXT NOT NULL);
 CREATE TABLE IF NOT EXISTS receipts(actor TEXT, event TEXT, request TEXT, reply TEXT, created TEXT DEFAULT CURRENT_TIMESTAMP,PRIMARY KEY(actor,event));
 CREATE TABLE IF NOT EXISTS outbound_messages(delivery_id TEXT PRIMARY KEY, actor TEXT NOT NULL, recipient TEXT NOT NULL, order_id TEXT, body TEXT NOT NULL, status TEXT NOT NULL, created TEXT DEFAULT CURRENT_TIMESTAMP);
 CREATE TABLE IF NOT EXISTS delay_notifications(order_id TEXT PRIMARY KEY, revision INTEGER NOT NULL, recipient TEXT NOT NULL, message TEXT NOT NULL, notified_at TEXT NOT NULL);
 `);
  }
  transaction<T>(run: () => T): T {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const result = run();
      this.db.exec("COMMIT");
      return result;
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }
  reset() {
    this.transaction(() => {
      this.db.exec(
        "DELETE FROM orders; DELETE FROM receipts; DELETE FROM menu; DELETE FROM outbound_messages; DELETE FROM delay_notifications;",
      );
      const seed = this.db.prepare("INSERT INTO menu VALUES(?,?,?)");
      for (const dish of names)
        seed.run(
          dish,
          dish === "chicken seekh"
            ? 1
            : dish === "mutton seekh"
              ? 0
              : dish === "galouti"
                ? 4
                : 20,
          prices[dish],
        );
    });
  }
  stock(): Stock {
    return Object.fromEntries(
      this.db
        .prepare("SELECT * FROM menu")
        .all()
        .map((row) => [
          row.dish,
          { available: Number(row.available), price: Number(row.price) },
        ]),
    );
  }
  list(owner?: string): Order[] {
    const rows =
      owner === undefined
        ? this.db.prepare("SELECT body FROM orders ORDER BY rowid DESC").all()
        : this.db
            .prepare(
              "SELECT body FROM orders WHERE owner=? ORDER BY rowid DESC",
            )
            .all(owner);
    return rows.map((row) => JSON.parse(String(row.body)));
  }
  outbound(): OutboundMessage[] {
    return this.db
      .prepare(
        "SELECT delivery_id, actor, recipient, order_id, body, status, created FROM outbound_messages ORDER BY rowid DESC",
      )
      .all()
      .map((row) => ({
        deliveryId: String(row.delivery_id),
        actor: String(row.actor),
        recipient: String(row.recipient),
        orderId: row.order_id ? String(row.order_id) : undefined,
        body: String(row.body),
        status: String(row.status),
        created: String(row.created),
      }));
  }
  delayNotifications(): DelayNotification[] {
    return this.db
      .prepare(
        "SELECT order_id, revision, recipient, message, notified_at FROM delay_notifications ORDER BY rowid DESC",
      )
      .all()
      .map((row) => ({
        orderId: String(row.order_id),
        revision: Number(row.revision),
        recipient: String(row.recipient),
        message: String(row.message),
        notifiedAt: String(row.notified_at),
      }));
  }
  save(order: Order) {
    const create = !order.updated;
    order.updated = new Date().toISOString();
    if (create)
      this.db
        .prepare("INSERT INTO orders VALUES(?,?,?)")
        .run(order.id, order.owner, JSON.stringify(order));
    else
      this.db
        .prepare("UPDATE orders SET body=? WHERE id=? AND owner=?")
        .run(JSON.stringify(order), order.id, order.owner);
  }
  receive(actor: string, event: string, request: string, run: () => string) {
    try {
      return this.transaction(() => {
        const old = this.db
          .prepare("SELECT * FROM receipts WHERE actor=? AND event=?")
          .get(actor, event);
        if (old)
          return old.request === request
            ? String(old.reply)
            : "Event ID conflict. Check the original message.";
        const reply = run();
        this.db
          .prepare(
            "INSERT INTO receipts(actor,event,request,reply) VALUES(?,?,?,?)",
          )
          .run(actor, event, request, reply);
        return reply;
      });
    } catch (error) {
      if (error instanceof Error && "errcode" in error && error.errcode === 5)
        return "Counter busy. Please retry the same message.";
      throw error;
    }
  }
}
