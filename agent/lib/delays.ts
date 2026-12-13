import { readServerEnv } from "./env.ts";
import { describe } from "./menu.ts";
import type {
  DelayNotification,
  Order,
  OrderStore,
  StoreTx,
} from "./store.ts";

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

export function collectOverdueOrders(
  orders: Order[],
  delayNotifications: DelayNotification[],
  {
    thresholdMinutes = delayThresholdMinutes(),
    now = new Date(),
  }: {
    thresholdMinutes?: number;
    now?: Date;
  } = {},
): OverdueEntry[] {
  const nowMs = now.getTime();
  const notifications = new Map(delayNotifications.map((n) => [n.orderId, n]));
  const results: OverdueEntry[] = [];

  for (const order of orders) {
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

export async function overdueOrders(
  store: StoreTx,
  {
    thresholdMinutes = delayThresholdMinutes(),
    now = new Date(),
  }: {
    thresholdMinutes?: number;
    now?: Date;
  } = {},
): Promise<OverdueEntry[]> {
  const [orders, delayNotifications] = await Promise.all([
    store.list(),
    store.delayNotifications(),
  ]);
  return collectOverdueOrders(orders, delayNotifications, {
    thresholdMinutes,
    now,
  });
}

export type DelaySender = (notification: DelayNotification) => Promise<void> | void;

export async function checkDelays(
  store: OrderStore,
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
  const pendingToNotify = await store.transaction(async (tx) => {
    const overdue = await overdueOrders(tx, { thresholdMinutes, now });
    const created: DelayNotification[] = [];
    const nowIso = now.toISOString();

    for (const entry of overdue) {
      if (entry.notified) continue;
      const order = entry.order;
      const msg = `${order.id} cooking for ${entry.elapsedMinutes} min (${describe(order.lines ?? [])}) — check kitchen ETA for ${order.owner.replace(/^(demo|eve|wa):/, "")}.`;
      const notification: DelayNotification = {
        orderId: order.id,
        revision: order.revision,
        recipient,
        message: msg,
        notifiedAt: nowIso,
      };
      const inserted = await tx.recordDelayNotification(notification);
      if (inserted) {
        order.delayNotifiedAt = nowIso;
        await tx.save(order);
        created.push(notification);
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
    overdue: await overdueOrders(store, { thresholdMinutes, now }),
    sent: pendingToNotify,
  };
}
