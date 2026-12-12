import { createHmac, timingSafeEqual } from "node:crypto";
import { z } from "zod";
import { readServerEnv } from "./env.ts";
import { customer } from "./orders.ts";
import type { OutboundMessage, Store } from "./store.ts";

export type IncomingWhatsAppMessage = {
  senderId: string;
  senderName?: string;
  deliveryId: string;
  text: string;
};

const cloudPayload = z.object({
  entry: z.array(
    z.object({
      changes: z.array(
        z.object({
          value: z.object({
            contacts: z
              .array(
                z.object({
                  wa_id: z.string().trim().min(1),
                  profile: z.object({ name: z.string().optional() }).optional(),
                }),
              )
              .optional(),
            messages: z
              .array(
                z.object({
                  id: z.string().trim().min(1),
                  from: z.string().trim().min(1),
                  type: z.string().optional(),
                  text: z.object({ body: z.string().trim().min(1) }).optional(),
                }),
              )
              .optional(),
          }),
        }),
      ),
    }),
  ),
});

const directPayload = z.object({
  senderId: z.string().trim().min(1),
  senderName: z.string().trim().optional(),
  deliveryId: z.string().trim().min(1),
  text: z.string().trim().min(1),
});

export function verifyWebhookSignature(
  rawBody: string | Buffer,
  signatureHeader: string | null,
  secret: string,
): boolean {
  if (!secret || !signatureHeader) return false;
  const match = signatureHeader.trim().match(/^sha256=([a-f0-9]{64})$/i);
  if (!match) return false;
  const actual = Buffer.from(match[1], "hex");
  const expected = createHmac("sha256", secret).update(rawBody).digest();
  if (actual.length !== expected.length) return false;
  return timingSafeEqual(actual, expected);
}

export function extractWhatsAppMessages(
  payload: unknown,
): IncomingWhatsAppMessage[] {
  const direct = directPayload.safeParse(payload);
  if (direct.success) return [direct.data];

  const cloud = cloudPayload.safeParse(payload);
  if (!cloud.success) return [];

  const list: IncomingWhatsAppMessage[] = [];
  for (const entry of cloud.data.entry) {
    for (const change of entry.changes) {
      const contacts = new Map(
        (change.value.contacts ?? []).map((c) => [c.wa_id, c.profile?.name]),
      );
      for (const msg of change.value.messages ?? []) {
        if (!msg.text?.body) continue;
        list.push({
          senderId: msg.from,
          senderName: contacts.get(msg.from),
          deliveryId: msg.id,
          text: msg.text.body,
        });
      }
    }
  }
  return list;
}

export type OutboundSender = (message: {
  recipient: string;
  body: string;
  deliveryId: string;
  orderId?: string;
}) => Promise<{ status: string }>;

export async function dispatchWhatsAppReply(
  store: Store,
  {
    actor,
    recipient,
    deliveryId,
    orderId,
    body,
    root = process.cwd(),
    sendOutbound,
  }: {
    actor: string;
    recipient: string;
    deliveryId: string;
    orderId?: string;
    body: string;
    root?: string;
    sendOutbound?: OutboundSender;
  },
): Promise<OutboundMessage> {
  const existing = store.db
    .prepare(
      "SELECT delivery_id, actor, recipient, order_id, body, status, created FROM outbound_messages WHERE delivery_id=?",
    )
    .get(deliveryId);
  if (existing) {
    return {
      deliveryId: String(existing.delivery_id),
      actor: String(existing.actor),
      recipient: String(existing.recipient),
      orderId: existing.order_id ? String(existing.order_id) : undefined,
      body: String(existing.body),
      status: String(existing.status),
      created: String(existing.created),
    };
  }

  let status = "recorded";
  if (sendOutbound) {
    status = (await sendOutbound({ recipient, body, deliveryId, orderId }))
      .status;
  } else {
    const token = readServerEnv("ZAIKA_WHATSAPP_TOKEN", root);
    const phoneId = readServerEnv("ZAIKA_WHATSAPP_PHONE_ID", root);
    if (token && phoneId) {
      const res = await fetch(
        `https://graph.facebook.com/v21.0/${encodeURIComponent(phoneId)}/messages`,
        {
          method: "POST",
          headers: {
            Authorization: `Bearer ${token}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            messaging_product: "whatsapp",
            to: recipient,
            type: "text",
            text: { body },
          }),
          signal: AbortSignal.timeout(10_000),
        },
      );
      status = res.ok ? "sent" : `failed:${res.status}`;
    }
  }

  const created = new Date().toISOString();
  store.db
    .prepare(
      "INSERT OR IGNORE INTO outbound_messages(delivery_id, actor, recipient, order_id, body, status, created) VALUES(?,?,?,?,?,?,?)",
    )
    .run(deliveryId, actor, recipient, orderId ?? null, body, status, created);

  return { deliveryId, actor, recipient, orderId, body, status, created };
}

export async function processWhatsAppWebhook(
  store: Store,
  {
    rawBody,
    signature,
    root = process.cwd(),
    secret = readServerEnv("ZAIKA_WHATSAPP_APP_SECRET", root),
    sendOutbound,
  }: {
    rawBody: string;
    signature: string | null;
    root?: string;
    secret?: string;
    sendOutbound?: OutboundSender;
  },
): Promise<
  | { ok: false; status: 400 | 401 | 503; error: string }
  | {
      ok: true;
      processed: Array<{
        senderId: string;
        deliveryId: string;
        actor: string;
        reply: string;
        outbound: OutboundMessage;
      }>;
    }
> {
  if (!secret) {
    return {
      ok: false,
      status: 503,
      error: "ZAIKA_WHATSAPP_APP_SECRET is not configured.",
    };
  }
  if (!verifyWebhookSignature(rawBody, signature, secret)) {
    return { ok: false, status: 401, error: "Invalid webhook signature." };
  }

  let payload: unknown;
  try {
    payload = JSON.parse(rawBody);
  } catch {
    return { ok: false, status: 400, error: "Invalid JSON webhook payload." };
  }

  const messages = extractWhatsAppMessages(payload);
  if (!messages.length) {
    return { ok: true, processed: [] };
  }

  const processed: Array<{
    senderId: string;
    deliveryId: string;
    actor: string;
    reply: string;
    outbound: OutboundMessage;
  }> = [];

  for (const msg of messages) {
    // Identity is bound strictly to verified senderId, never display name.
    const actor = "wa:" + msg.senderId;
    const reply = customer(store, actor, msg.deliveryId, msg.text, "WhatsApp");
    const mentionedOrder = reply.match(/\bZK-[A-F0-9]+\b/i)?.[0]?.toUpperCase();
    const orderId = mentionedOrder ?? store.list(actor)[0]?.id;
    const outbound = await dispatchWhatsAppReply(store, {
      actor,
      recipient: msg.senderId,
      deliveryId: msg.deliveryId,
      orderId,
      body: reply,
      root,
      sendOutbound,
    });
    processed.push({
      senderId: msg.senderId,
      deliveryId: msg.deliveryId,
      actor,
      reply,
      outbound,
    });
  }

  return { ok: true, processed };
}
