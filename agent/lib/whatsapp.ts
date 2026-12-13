import { createHmac, timingSafeEqual } from "node:crypto";
import type { LanguageModel, TranscriptionModel } from "ai";
import { z } from "zod";
import { readServerEnv } from "./env.ts";
import { extractOrder, resolveGroqKey } from "./extract.ts";
import type { Message } from "./menu.ts";
import { customer } from "./orders.ts";
import { paymentThankYou } from "./staff.ts";
import type { Order, OutboundMessage, Store } from "./store.ts";
import { processVoiceOrder, type Transcriber } from "./voice.ts";

export type IncomingWhatsAppMessage = {
  senderId: string;
  senderName?: string;
  deliveryId: string;
  text?: string;
  audioId?: string;
  audioBase64?: string;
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
                  audio: z
                    .object({
                      id: z.string().trim().min(1),
                      mime_type: z.string().optional(),
                    })
                    .optional(),
                }),
              )
              .optional(),
          }),
        }),
      ),
    }),
  ),
});

const directPayload = z
  .object({
    senderId: z.string().trim().min(1),
    senderName: z.string().trim().optional(),
    deliveryId: z.string().trim().min(1),
    text: z.string().trim().min(1).optional(),
    audioId: z.string().trim().min(1).optional(),
    audioBase64: z.string().trim().min(1).optional(),
  })
  .refine((d) => Boolean(d.text || d.audioId || d.audioBase64), {
    message: "Message must include text or audio.",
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
        if (!msg.text?.body && !msg.audio?.id) continue;
        list.push({
          senderId: msg.from,
          senderName: contacts.get(msg.from),
          deliveryId: msg.id,
          text: msg.text?.body,
          audioId: msg.audio?.id,
        });
      }
    }
  }
  return list;
}

export type MediaDownloader = (mediaId: string) => Promise<Uint8Array>;

export async function downloadWhatsAppMedia(
  mediaId: string,
  root = process.cwd(),
): Promise<Uint8Array> {
  const token = readServerEnv("ZAIKA_WHATSAPP_TOKEN", root);
  if (!token) {
    throw new Error("ZAIKA_WHATSAPP_TOKEN is not configured for audio download.");
  }
  const metaRes = await fetch(
    `https://graph.facebook.com/v21.0/${encodeURIComponent(mediaId)}`,
    {
      headers: { Authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(10_000),
    },
  );
  if (!metaRes.ok) {
    throw new Error(`WhatsApp media lookup failed (${metaRes.status}).`);
  }
  const meta = (await metaRes.json()) as { url?: string };
  if (!meta.url) {
    throw new Error("WhatsApp media lookup returned no URL.");
  }
  const binRes = await fetch(meta.url, {
    headers: { Authorization: `Bearer ${token}` },
    signal: AbortSignal.timeout(15_000),
  });
  if (!binRes.ok) {
    throw new Error(`WhatsApp media download failed (${binRes.status}).`);
  }
  return new Uint8Array(await binRes.arrayBuffer());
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
  const textBody = body.slice(0, 4096);
  if (sendOutbound) {
    status = (
      await sendOutbound({ recipient, body: textBody, deliveryId, orderId })
    ).status;
  } else {
    const token = readServerEnv("ZAIKA_WHATSAPP_TOKEN", root);
    const phoneId = readServerEnv("ZAIKA_WHATSAPP_PHONE_ID", root);
    if (token && phoneId) {
      try {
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
              text: { body: textBody },
            }),
            signal: AbortSignal.timeout(10_000),
          },
        );
        status = res.ok ? "sent" : `failed:${res.status}`;
      } catch {
        status = "failed:network";
      }
    }
  }

  const created = new Date().toISOString();
  store.db
    .prepare(
      "INSERT OR IGNORE INTO outbound_messages(delivery_id, actor, recipient, order_id, body, status, created) VALUES(?,?,?,?,?,?,?)",
    )
    .run(
      deliveryId,
      actor,
      recipient,
      orderId ?? null,
      textBody,
      status,
      created,
    );

  return {
    deliveryId,
    actor,
    recipient,
    orderId,
    body: textBody,
    status,
    created,
  };
}

export async function notifyOrderPaid(
  store: Store,
  order: Order,
  {
    root = process.cwd(),
    sendOutbound,
  }: { root?: string; sendOutbound?: OutboundSender } = {},
): Promise<OutboundMessage> {
  const isWhatsApp = order.owner.startsWith("wa:");
  return dispatchWhatsAppReply(store, {
    actor: order.owner,
    recipient: isWhatsApp ? order.owner.slice(3) : order.owner,
    deliveryId: `paid:${order.id}:v${order.revision}`,
    orderId: order.id,
    body: paymentThankYou(order),
    root,
    sendOutbound: isWhatsApp
      ? sendOutbound
      : (sendOutbound ?? (async () => ({ status: "recorded" }))),
  });
}

const activeStatuses = ["confirmed", "cooking", "ready"];

export async function processWhatsAppWebhook(
  store: Store,
  {
    rawBody,
    signature,
    root = process.cwd(),
    secret = readServerEnv("ZAIKA_WHATSAPP_APP_SECRET", root),
    sendOutbound,
    downloadMedia,
    languageModel,
    transcriptionModel,
    transcriber,
  }: {
    rawBody: string;
    signature: string | null;
    root?: string;
    secret?: string;
    sendOutbound?: OutboundSender;
    downloadMedia?: MediaDownloader;
    languageModel?: LanguageModel;
    transcriptionModel?: TranscriptionModel;
    transcriber?: Transcriber;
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

  const useAi = Boolean(languageModel || resolveGroqKey(root));

  for (const msg of messages) {
    // Identity is bound strictly to verified senderId, never display name.
    const actor = "wa:" + msg.senderId;
    const existingReceipt = store.db
      .prepare("SELECT reply FROM receipts WHERE actor=? AND event=?")
      .get(actor, msg.deliveryId);

    let reply: string;
    if (msg.audioId || msg.audioBase64) {
      if (existingReceipt) {
        reply = String(existingReceipt.reply);
      } else {
        let audioBase64 = msg.audioBase64;
        if (!audioBase64 && msg.audioId) {
          try {
            const bytes = downloadMedia
              ? await downloadMedia(msg.audioId)
              : await downloadWhatsAppMedia(msg.audioId, root);
            audioBase64 = Buffer.from(bytes).toString("base64");
          } catch {
            audioBase64 = undefined;
          }
        }
        const voiceResult = await processVoiceOrder(store, {
          owner: actor,
          event: msg.deliveryId,
          audioBase64,
          mode: useAi ? "ai" : "offline",
          root,
          languageModel,
          transcriptionModel,
          transcriber,
        });
        reply = voiceResult.reply;
      }
    } else {
      const text = msg.text!;
      let extracted: Message | undefined;
      if (useAi && !existingReceipt) {
        const orders = store.list(actor);
        const pending = orders.find((o) => o.status === "draft");
        const active = orders.find((o) => activeStatuses.includes(o.status));
        try {
          extracted = await extractOrder({
            text,
            pending,
            active,
            menuNames: Object.keys(store.stock()),
            root,
            model: languageModel,
          });
        } catch {
          // Fall back to deterministic parser so a transient LLM error does not drop a live webhook.
          extracted = undefined;
        }
      }
      reply = customer(store, actor, msg.deliveryId, text, "WhatsApp", extracted);
    }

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
