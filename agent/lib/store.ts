import { DatabaseSync } from "node:sqlite";
import { mkdirSync } from "node:fs";
import { resolve } from "node:path";
import postgres, { type Sql } from "postgres";
import { readServerEnv } from "./env.ts";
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

export interface StoreTx {
  stock(): Promise<Stock>;
  list(owner?: string): Promise<Order[]>;
  save(order: Order): Promise<void>;
  deleteOrder(id: string): Promise<void>;
  addDish(dish: string, available: number, pricePaise: number): Promise<void>;
  updateStock(dish: string, available: number): Promise<boolean>;
  deductStock(dish: string, qty: number): Promise<void>;
  latestReceiptReply(actor: string): Promise<string | undefined>;
  recordDelayNotification(notification: DelayNotification): Promise<boolean>;
  delayNotifications(): Promise<DelayNotification[]>;
}

export interface OrderStore extends StoreTx {
  reset(): Promise<void>;
  outbound(): Promise<OutboundMessage[]>;
  findOutbound(deliveryId: string): Promise<OutboundMessage | undefined>;
  recordOutbound(
    msg: Omit<OutboundMessage, "created"> & { created?: string },
  ): Promise<OutboundMessage>;
  hasReceipt(actor: string, event: string): Promise<boolean>;
  findReceipt(actor: string, event: string): Promise<string | undefined>;
  transaction<T>(run: (tx: StoreTx) => Promise<T>): Promise<T>;
  receive(
    actor: string,
    event: string,
    request: string,
    run: (tx: StoreTx) => Promise<string>,
  ): Promise<string>;
  close(): Promise<void>;
}

function defaultSeedRows() {
  return names.map((dish) => ({
    dish,
    available:
      dish === "chicken seekh"
        ? 1
        : dish === "mutton seekh"
          ? 0
          : dish === "galouti"
            ? 4
            : 20,
    price: prices[dish],
  }));
}

function parseOrderBody(raw: unknown): Order {
  return typeof raw === "string" ? (JSON.parse(raw) as Order) : (raw as Order);
}

function isoString(value: unknown): string {
  return value instanceof Date ? value.toISOString() : String(value);
}

class SqliteTx implements StoreTx {
  db: DatabaseSync;

  constructor(db: DatabaseSync) {
    this.db = db;
  }

  async stock(): Promise<Stock> {
    return Object.fromEntries(
      this.db
        .prepare("SELECT dish, available, price FROM menu")
        .all()
        .map((row) => [
          String(row.dish),
          { available: Number(row.available), price: Number(row.price) },
        ]),
    );
  }

  async list(owner?: string): Promise<Order[]> {
    const rows =
      owner === undefined
        ? this.db.prepare("SELECT body FROM orders ORDER BY rowid DESC").all()
        : this.db
            .prepare(
              "SELECT body FROM orders WHERE owner=? ORDER BY rowid DESC",
            )
            .all(owner);
    return rows.map((row) => parseOrderBody(row.body));
  }

  async save(order: Order): Promise<void> {
    const create = !order.updated;
    order.updated = new Date().toISOString();
    if (create) {
      this.db
        .prepare("INSERT INTO orders VALUES(?,?,?)")
        .run(order.id, order.owner, JSON.stringify(order));
    } else {
      this.db
        .prepare("UPDATE orders SET body=? WHERE id=? AND owner=?")
        .run(JSON.stringify(order), order.id, order.owner);
    }
  }

  async deleteOrder(id: string): Promise<void> {
    this.db.prepare("DELETE FROM orders WHERE id=?").run(id);
    this.db.prepare("DELETE FROM delay_notifications WHERE order_id=?").run(id);
  }

  async addDish(
    dish: string,
    available: number,
    pricePaise: number,
  ): Promise<void> {
    this.db
      .prepare("INSERT INTO menu(dish, available, price) VALUES(?,?,?)")
      .run(dish, available, pricePaise);
  }

  async updateStock(dish: string, available: number): Promise<boolean> {
    const result = this.db
      .prepare("UPDATE menu SET available=? WHERE dish=?")
      .run(available, dish);
    return Number(result.changes) > 0;
  }

  async deductStock(dish: string, qty: number): Promise<void> {
    this.db
      .prepare("UPDATE menu SET available=available-? WHERE dish=?")
      .run(qty, dish);
  }

  async latestReceiptReply(actor: string): Promise<string | undefined> {
    const row = this.db
      .prepare(
        "SELECT reply FROM receipts WHERE actor=? ORDER BY rowid DESC LIMIT 1",
      )
      .get(actor);
    return row ? String(row.reply) : undefined;
  }

  async recordDelayNotification(n: DelayNotification): Promise<boolean> {
    const result = this.db
      .prepare(
        "INSERT OR IGNORE INTO delay_notifications(order_id, revision, recipient, message, notified_at) VALUES(?,?,?,?,?)",
      )
      .run(n.orderId, n.revision, n.recipient, n.message, n.notifiedAt);
    return Number(result.changes) > 0;
  }

  async delayNotifications(): Promise<DelayNotification[]> {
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
}

export class Store implements OrderStore {
  db: DatabaseSync;
  private txAdapter: SqliteTx;
  private queue: Promise<void>;

  constructor(path: string) {
    this.db = new DatabaseSync(path, { timeout: 3000 });
    this.txAdapter = new SqliteTx(this.db);
    this.queue = Promise.resolve();
    this.db.exec(`
 CREATE TABLE IF NOT EXISTS menu(dish TEXT PRIMARY KEY, available INTEGER NOT NULL CHECK(available>=0),price INTEGER NOT NULL);
 CREATE TABLE IF NOT EXISTS orders(id TEXT PRIMARY KEY,owner TEXT NOT NULL,body TEXT NOT NULL);
 CREATE TABLE IF NOT EXISTS receipts(actor TEXT, event TEXT, request TEXT, reply TEXT, created TEXT DEFAULT CURRENT_TIMESTAMP,PRIMARY KEY(actor,event));
 CREATE TABLE IF NOT EXISTS outbound_messages(delivery_id TEXT PRIMARY KEY, actor TEXT NOT NULL, recipient TEXT NOT NULL, order_id TEXT, body TEXT NOT NULL, status TEXT NOT NULL, created TEXT DEFAULT CURRENT_TIMESTAMP);
 CREATE TABLE IF NOT EXISTS delay_notifications(order_id TEXT PRIMARY KEY, revision INTEGER NOT NULL, recipient TEXT NOT NULL, message TEXT NOT NULL, notified_at TEXT NOT NULL);
 `);
  }

  private enqueue<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.queue.then(fn, fn);
    this.queue = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  transaction<T>(run: (tx: StoreTx) => Promise<T>): Promise<T> {
    return this.enqueue(async () => {
      this.db.exec("BEGIN IMMEDIATE");
      try {
        const result = await run(this.txAdapter);
        this.db.exec("COMMIT");
        return result;
      } catch (error) {
        try {
          this.db.exec("ROLLBACK");
        } catch {
          // Ignore rollback failure when connection already aborted.
        }
        throw error;
      }
    });
  }

  async reset(): Promise<void> {
    await this.transaction(async () => {
      this.db.exec(
        "DELETE FROM orders; DELETE FROM receipts; DELETE FROM menu; DELETE FROM outbound_messages; DELETE FROM delay_notifications;",
      );
      const seed = this.db.prepare("INSERT INTO menu VALUES(?,?,?)");
      for (const row of defaultSeedRows()) {
        seed.run(row.dish, row.available, row.price);
      }
    });
  }

  stock(): Promise<Stock> {
    return this.txAdapter.stock();
  }

  list(owner?: string): Promise<Order[]> {
    return this.txAdapter.list(owner);
  }

  save(order: Order): Promise<void> {
    return this.txAdapter.save(order);
  }

  deleteOrder(id: string): Promise<void> {
    return this.txAdapter.deleteOrder(id);
  }

  addDish(
    dish: string,
    available: number,
    pricePaise: number,
  ): Promise<void> {
    return this.txAdapter.addDish(dish, available, pricePaise);
  }

  updateStock(dish: string, available: number): Promise<boolean> {
    return this.txAdapter.updateStock(dish, available);
  }

  deductStock(dish: string, qty: number): Promise<void> {
    return this.txAdapter.deductStock(dish, qty);
  }

  latestReceiptReply(actor: string): Promise<string | undefined> {
    return this.txAdapter.latestReceiptReply(actor);
  }

  recordDelayNotification(n: DelayNotification): Promise<boolean> {
    return this.txAdapter.recordDelayNotification(n);
  }

  delayNotifications(): Promise<DelayNotification[]> {
    return this.txAdapter.delayNotifications();
  }

  async outbound(): Promise<OutboundMessage[]> {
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

  async findOutbound(
    deliveryId: string,
  ): Promise<OutboundMessage | undefined> {
    const row = this.db
      .prepare(
        "SELECT delivery_id, actor, recipient, order_id, body, status, created FROM outbound_messages WHERE delivery_id=?",
      )
      .get(deliveryId);
    if (!row) return undefined;
    return {
      deliveryId: String(row.delivery_id),
      actor: String(row.actor),
      recipient: String(row.recipient),
      orderId: row.order_id ? String(row.order_id) : undefined,
      body: String(row.body),
      status: String(row.status),
      created: String(row.created),
    };
  }

  async recordOutbound(
    msg: Omit<OutboundMessage, "created"> & { created?: string },
  ): Promise<OutboundMessage> {
    const created = msg.created ?? new Date().toISOString();
    this.db
      .prepare(
        "INSERT OR IGNORE INTO outbound_messages(delivery_id, actor, recipient, order_id, body, status, created) VALUES(?,?,?,?,?,?,?)",
      )
      .run(
        msg.deliveryId,
        msg.actor,
        msg.recipient,
        msg.orderId ?? null,
        msg.body,
        msg.status,
        created,
      );
    return {
      deliveryId: msg.deliveryId,
      actor: msg.actor,
      recipient: msg.recipient,
      orderId: msg.orderId,
      body: msg.body,
      status: msg.status,
      created,
    };
  }

  async hasReceipt(actor: string, event: string): Promise<boolean> {
    return Boolean(
      this.db
        .prepare("SELECT 1 FROM receipts WHERE actor=? AND event=?")
        .get(actor, event),
    );
  }

  async findReceipt(actor: string, event: string): Promise<string | undefined> {
    const row = this.db
      .prepare("SELECT reply FROM receipts WHERE actor=? AND event=?")
      .get(actor, event);
    return row ? String(row.reply) : undefined;
  }

  async receive(
    actor: string,
    event: string,
    request: string,
    run: (tx: StoreTx) => Promise<string>,
  ): Promise<string> {
    try {
      return await this.transaction(async (tx) => {
        const old = this.db
          .prepare("SELECT request, reply FROM receipts WHERE actor=? AND event=?")
          .get(actor, event);
        if (old) {
          return old.request === request
            ? String(old.reply)
            : "Event ID conflict. Check the original message.";
        }
        const reply = await run(tx);
        this.db
          .prepare(
            "INSERT INTO receipts(actor,event,request,reply) VALUES(?,?,?,?)",
          )
          .run(actor, event, request, reply);
        return reply;
      });
    } catch (error) {
      if (error instanceof Error && "errcode" in error && error.errcode === 5) {
        return "Counter busy. Please retry the same message.";
      }
      throw error;
    }
  }

  async close(): Promise<void> {
    this.db.close();
  }
}

class PostgresTx implements StoreTx {
  private sql: Sql;
  private lockRows: boolean;

  constructor(sql: Sql, lockRows = false) {
    this.sql = sql;
    this.lockRows = lockRows;
  }

  async stock(): Promise<Stock> {
    const rows = this.lockRows
      ? await this.sql`
          SELECT dish, available, price
          FROM public.menu
          ORDER BY dish
          FOR UPDATE
        `
      : await this.sql`
          SELECT dish, available, price
          FROM public.menu
          ORDER BY dish
        `;
    return Object.fromEntries(
      rows.map((row) => [
        String(row.dish),
        { available: Number(row.available), price: Number(row.price) },
      ]),
    );
  }

  async list(owner?: string): Promise<Order[]> {
    const rows =
      owner === undefined
        ? await this.sql`
            SELECT body
            FROM public.orders
            ORDER BY seq DESC
          `
        : this.lockRows
          ? await this.sql`
              SELECT body
              FROM public.orders
              WHERE owner = ${owner}
              ORDER BY seq DESC
              FOR UPDATE
            `
          : await this.sql`
              SELECT body
              FROM public.orders
              WHERE owner = ${owner}
              ORDER BY seq DESC
            `;
    return rows.map((row) => parseOrderBody(row.body));
  }

  async save(order: Order): Promise<void> {
    const create = !order.updated;
    order.updated = new Date().toISOString();
    const payload = order as unknown as Parameters<Sql["json"]>[0];
    if (create) {
      await this.sql`
        INSERT INTO public.orders (id, owner, body)
        VALUES (${order.id}, ${order.owner}, ${this.sql.json(payload)})
      `;
    } else {
      await this.sql`
        UPDATE public.orders
        SET body = ${this.sql.json(payload)}
        WHERE id = ${order.id} AND owner = ${order.owner}
      `;
    }
  }

  async deleteOrder(id: string): Promise<void> {
    await this.sql`DELETE FROM public.orders WHERE id = ${id}`;
    await this.sql`DELETE FROM public.delay_notifications WHERE order_id = ${id}`;
  }

  async addDish(
    dish: string,
    available: number,
    pricePaise: number,
  ): Promise<void> {
    await this.sql`
      INSERT INTO public.menu (dish, available, price)
      VALUES (${dish}, ${available}, ${pricePaise})
    `;
  }

  async updateStock(dish: string, available: number): Promise<boolean> {
    const rows = await this.sql`
      UPDATE public.menu
      SET available = ${available}
      WHERE dish = ${dish}
      RETURNING dish
    `;
    return rows.length > 0;
  }

  async deductStock(dish: string, qty: number): Promise<void> {
    await this.sql`
      UPDATE public.menu
      SET available = available - ${qty}
      WHERE dish = ${dish}
    `;
  }

  async latestReceiptReply(actor: string): Promise<string | undefined> {
    const rows = await this.sql`
      SELECT reply
      FROM public.receipts
      WHERE actor = ${actor}
      ORDER BY seq DESC
      LIMIT 1
    `;
    return rows[0] ? String(rows[0].reply) : undefined;
  }

  async recordDelayNotification(n: DelayNotification): Promise<boolean> {
    const rows = await this.sql`
      INSERT INTO public.delay_notifications (order_id, revision, recipient, message, notified_at)
      VALUES (${n.orderId}, ${n.revision}, ${n.recipient}, ${n.message}, ${n.notifiedAt})
      ON CONFLICT (order_id) DO NOTHING
      RETURNING order_id
    `;
    return rows.length > 0;
  }

  async delayNotifications(): Promise<DelayNotification[]> {
    const rows = await this.sql`
      SELECT order_id, revision, recipient, message, notified_at
      FROM public.delay_notifications
      ORDER BY seq DESC
    `;
    return rows.map((row) => ({
      orderId: String(row.order_id),
      revision: Number(row.revision),
      recipient: String(row.recipient),
      message: String(row.message),
      notifiedAt: isoString(row.notified_at),
    }));
  }
}

function isLocalPostgresUrl(url: string) {
  return /@(127\.0\.0\.1|localhost|\[::1\])(?::\d+)?\//i.test(url);
}

export class PostgresStore implements OrderStore {
  private sql: Sql;
  private txAdapter: PostgresTx;

  constructor(url: string) {
    // Disable named prepared statements for Supavisor transaction pooling compatibility.
    this.sql = postgres(url, {
      prepare: false,
      max: 5,
      idle_timeout: 20,
      connect_timeout: 15,
      ssl: isLocalPostgresUrl(url) ? false : "require",
    });
    this.txAdapter = new PostgresTx(this.sql, false);
  }

  async transaction<T>(run: (tx: StoreTx) => Promise<T>): Promise<T> {
    return (await this.sql.begin(async (txSql) => {
      const tx = new PostgresTx(txSql as unknown as Sql, true);
      return run(tx);
    })) as T;
  }

  async reset(): Promise<void> {
    await this.sql.begin(async (txSql) => {
      const q = txSql as unknown as Sql;
      await q`DELETE FROM public.orders`;
      await q`DELETE FROM public.receipts`;
      await q`DELETE FROM public.menu`;
      await q`DELETE FROM public.outbound_messages`;
      await q`DELETE FROM public.delay_notifications`;
      for (const row of defaultSeedRows()) {
        await q`
          INSERT INTO public.menu (dish, available, price)
          VALUES (${row.dish}, ${row.available}, ${row.price})
        `;
      }
    });
  }

  stock(): Promise<Stock> {
    return this.txAdapter.stock();
  }

  list(owner?: string): Promise<Order[]> {
    return this.txAdapter.list(owner);
  }

  save(order: Order): Promise<void> {
    return this.txAdapter.save(order);
  }

  deleteOrder(id: string): Promise<void> {
    return this.txAdapter.deleteOrder(id);
  }

  addDish(
    dish: string,
    available: number,
    pricePaise: number,
  ): Promise<void> {
    return this.txAdapter.addDish(dish, available, pricePaise);
  }

  updateStock(dish: string, available: number): Promise<boolean> {
    return this.txAdapter.updateStock(dish, available);
  }

  deductStock(dish: string, qty: number): Promise<void> {
    return this.txAdapter.deductStock(dish, qty);
  }

  latestReceiptReply(actor: string): Promise<string | undefined> {
    return this.txAdapter.latestReceiptReply(actor);
  }

  recordDelayNotification(n: DelayNotification): Promise<boolean> {
    return this.txAdapter.recordDelayNotification(n);
  }

  delayNotifications(): Promise<DelayNotification[]> {
    return this.txAdapter.delayNotifications();
  }

  async outbound(): Promise<OutboundMessage[]> {
    const rows = await this.sql`
      SELECT delivery_id, actor, recipient, order_id, body, status, created
      FROM public.outbound_messages
      ORDER BY seq DESC
    `;
    return rows.map((row) => ({
      deliveryId: String(row.delivery_id),
      actor: String(row.actor),
      recipient: String(row.recipient),
      orderId: row.order_id ? String(row.order_id) : undefined,
      body: String(row.body),
      status: String(row.status),
      created: isoString(row.created),
    }));
  }

  async findOutbound(
    deliveryId: string,
  ): Promise<OutboundMessage | undefined> {
    const rows = await this.sql`
      SELECT delivery_id, actor, recipient, order_id, body, status, created
      FROM public.outbound_messages
      WHERE delivery_id = ${deliveryId}
    `;
    const row = rows[0];
    if (!row) return undefined;
    return {
      deliveryId: String(row.delivery_id),
      actor: String(row.actor),
      recipient: String(row.recipient),
      orderId: row.order_id ? String(row.order_id) : undefined,
      body: String(row.body),
      status: String(row.status),
      created: isoString(row.created),
    };
  }

  async recordOutbound(
    msg: Omit<OutboundMessage, "created"> & { created?: string },
  ): Promise<OutboundMessage> {
    const created = msg.created ?? new Date().toISOString();
    await this.sql`
      INSERT INTO public.outbound_messages (delivery_id, actor, recipient, order_id, body, status, created)
      VALUES (${msg.deliveryId}, ${msg.actor}, ${msg.recipient}, ${msg.orderId ?? null}, ${msg.body}, ${msg.status}, ${created})
      ON CONFLICT (delivery_id) DO NOTHING
    `;
    return {
      deliveryId: msg.deliveryId,
      actor: msg.actor,
      recipient: msg.recipient,
      orderId: msg.orderId,
      body: msg.body,
      status: msg.status,
      created,
    };
  }

  async hasReceipt(actor: string, event: string): Promise<boolean> {
    const rows = await this.sql`
      SELECT 1
      FROM public.receipts
      WHERE actor = ${actor} AND event = ${event}
    `;
    return rows.length > 0;
  }

  async findReceipt(actor: string, event: string): Promise<string | undefined> {
    const rows = await this.sql`
      SELECT reply
      FROM public.receipts
      WHERE actor = ${actor} AND event = ${event}
    `;
    return rows[0] ? String(rows[0].reply) : undefined;
  }

  async receive(
    actor: string,
    event: string,
    request: string,
    run: (tx: StoreTx) => Promise<string>,
  ): Promise<string> {
    try {
      return (await this.sql.begin(async (txSql) => {
        const q = txSql as unknown as Sql;
        await q`SELECT pg_advisory_xact_lock(hashtext(${actor}))`;
        const existing = await q`
          SELECT request, reply
          FROM public.receipts
          WHERE actor = ${actor} AND event = ${event}
        `;
        if (existing[0]) {
          return existing[0].request === request
            ? String(existing[0].reply)
            : "Event ID conflict. Check the original message.";
        }
        const tx = new PostgresTx(q, true);
        const reply = await run(tx);
        await q`
          INSERT INTO public.receipts (actor, event, request, reply)
          VALUES (${actor}, ${event}, ${request}, ${reply})
        `;
        return reply;
      })) as string;
    } catch (error) {
      const code =
        error && typeof error === "object" && "code" in error
          ? String((error as { code?: unknown }).code)
          : undefined;
      if (code === "40001" || code === "40P01" || code === "55P03") {
        return "Counter busy. Please retry the same message.";
      }
      throw error;
    }
  }

  async close(): Promise<void> {
    await this.sql.end({ timeout: 5 });
  }
}

function resolvePostgresUrl(root: string): string | undefined {
  if (process.env.ZAIKA_EVAL === "1" || process.env.ZAIKA_USE_SQLITE === "1") {
    return undefined;
  }
  return (
    readServerEnv("DATABASE_URL", root) ?? readServerEnv("POSTGRES_URL", root)
  );
}

const globalPools = globalThis as typeof globalThis & {
  __zaikaPgStores?: Map<string, PostgresStore>;
};

export function openDemo(root = process.cwd()): OrderStore {
  const pgUrl = resolvePostgresUrl(root);
  if (pgUrl) {
    return new PostgresStore(pgUrl);
  }
  mkdirSync(resolve(root, "data"), { recursive: true });
  return new Store(
    resolve(
      root,
      process.env.ZAIKA_EVAL === "1" ? "data/eval.sqlite" : "data/demo.sqlite",
    ),
  );
}

export async function withDemoStore<T>(
  root: string,
  run: (store: OrderStore) => Promise<T>,
): Promise<T> {
  const pgUrl = resolvePostgresUrl(root);
  if (pgUrl) {
    if (!globalPools.__zaikaPgStores) {
      globalPools.__zaikaPgStores = new Map();
    }
    let store = globalPools.__zaikaPgStores.get(pgUrl);
    if (!store) {
      store = new PostgresStore(pgUrl);
      globalPools.__zaikaPgStores.set(pgUrl, store);
    }
    return run(store);
  }
  const store = openDemo(root);
  try {
    return await run(store);
  } finally {
    await store.close();
  }
}
