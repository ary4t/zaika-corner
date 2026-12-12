import { readServerEnv } from "./env.ts";
import { describe } from "./menu.ts";
import type { DelayNotification, Order, Store } from "./store.ts";

export const DEFAULT_DELAY_MINUTES = 25;

export function delayThresholdMinutes(root = process.cwd()): number {
  const raw = readServerEnv("ZAIKA_DELAY_MINUTES", root);
  const parsed = raw ? Number(raw) : DEFAULT_DELAY_MINUTES;
  return Number.isFinite(parsed) && parsed > 0
    ? parsed
    : DEFAULT_DELAY_MINUTES;
}

export type OverdueEntry = {
  order: Order;
  elapsedMinutes: number;
  notified: boolean;
  notification?: DelayNotification;
};

export function overdueOrders(
  store: Store,
  {
    thresholdMinutes = delayThresholdMinutes(),
    now = new Date(),
  }: {
    thresholdMinutes?: number;
    now?: Date;
  } = {},
): OverdueEntry[] {
  const nowMs = now.getTime();
  const notifications = new Map(
    store.delayNotifications().map((n) => [n.orderId, n]),
  );
  const results: OverdueEntry[] = [];

  for (const order of store.list()) {
    if (order.status !== "cooking" || !order.cookingStartedAt) continue;
    const startedMs = Date.parse(order.cookingStartedAt);
    if (!Number.isFinite(startedMs)) continue;
    const elapsedMinutes = Math.floor((nowMs - startedMs) / 60_000);
    if (elapsedMinutes < thresholdMinutes) continue;
    const notification = notifications.get(order.id);
    results.push({
      order,
      elapsedMinutes,
      notified: Boolean(notification),
      notification,
    });
  }

  return results;
}

export type DelaySender = (notification: DelayNotification) => Promise<void> | void;

export async function checkDelays(
  store: Store,
  {
    thresholdMinutes = delayThresholdMinutes(),
    now = new Date(),
    recipient = "counter",
    sendNotice,
  }: {
    thresholdMinutes?: number;
    now?: Date;
    recipient?: string;
    sendNotice?: DelaySender;
  } = {},
): Promise<{
  thresholdMinutes: number;
  overdue: OverdueEntry[];
  sent: DelayNotification[];
}> {
  const pendingToNotify = store.transaction(() => {
    const overdue = overdueOrders(store, { thresholdMinutes, now });
    const created: DelayNotification[] = [];
    const nowIso = now.toISOString();

    for (const entry of overdue) {
      if (entry.notified) continue;
      const order = entry.order;
      const msg = `${order.id} cooking for ${entry.elapsedMinutes} min (${describe(order.lines ?? [])}) — check kitchen ETA for ${order.owner.replace(/^(demo|eve|wa):/, "")}.`;
      const inserted = store.db
        .prepare(
          "INSERT OR IGNORE INTO delay_notifications(order_id, revision, recipient, message, notified_at) VALUES(?,?,?,?,?)",
        )
        .run(order.id, order.revision, recipient, msg, nowIso);
      if (inserted.changes > 0) {
        order.delayNotifiedAt = nowIso;
        store.save(order);
        created.push({
          orderId: order.id,
          revision: order.revision,
          recipient,
          message: msg,
          notifiedAt: nowIso,
        });
      }
    }
    return created;
  });

  if (sendNotice) {
    for (const notification of pendingToNotify) {
      await sendNotice(notification);
    }
  }

  return {
    thresholdMinutes,
    overdue: overdueOrders(store, { thresholdMinutes, now }),
    sent: pendingToNotify,
  };
}
