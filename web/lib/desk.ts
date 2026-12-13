import { basename, resolve } from "node:path";
import { z } from "zod";
import {
  authorizeStaffRequest,
  isAllowedRequest,
  staffAuthConfig,
} from "../../agent/lib/auth.ts";
import {
  runStaffCopilot,
  type CopilotResult,
} from "../../agent/lib/copilot.ts";
import {
  checkDelays,
  collectOverdueOrders,
  delayThresholdMinutes,
  type DelaySender,
} from "../../agent/lib/delays.ts";
import {
  aiStatus,
  ExtractionError,
  extractOrder,
} from "../../agent/lib/extract.ts";
import { type Message } from "../../agent/lib/menu.ts";
import { customer } from "../../agent/lib/orders.ts";
import { addMenuItem, staff } from "../../agent/lib/staff.ts";
import { withDemoStore, type OrderStore } from "../../agent/lib/store.ts";
import {
  processVoiceOrder,
  voiceStatus,
  type Transcriber,
} from "../../agent/lib/voice.ts";
import {
  notifyOrderPaid,
  type OutboundSender,
} from "../../agent/lib/whatsapp.ts";

const event = z.uuid();
const activeStatuses = ["confirmed", "cooking", "ready"];

export const action = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("message"),
    event,
    contact: z.string().trim().min(1).max(80),
    channel: z.enum(["WhatsApp", "Phone"]),
    text: z.string().trim().min(1).max(2000),
    mode: z.enum(["offline", "ai"]).optional(),
  }),
  z.object({
    type: z.literal("voice"),
    event,
    contact: z.string().trim().min(1).max(80),
    transcript: z.string().trim().max(2000).optional(),
    audioBase64: z.string().trim().max(4_000_000).optional(),
    mode: z.enum(["offline", "ai"]).optional(),
  }),
  z.object({
    type: z.literal("staff"),
    event,
    command: z.enum([
      "cooking",
      "ready",
      "dispatched",
      "collected",
      "paid",
      "approve",
      "reject",
      "delete",
    ]),
    id: z.string().regex(/^ZK-[A-F0-9]+$/),
    revision: z.int().positive(),
  }),
  z.object({
    type: z.literal("stock"),
    event,
    dish: z.string().trim().toLowerCase().min(1).max(60),
    available: z.int().nonnegative(),
    expected: z.int().nonnegative(),
  }),
  z.object({
    type: z.literal("menu"),
    event,
    dish: z.string().trim().min(2).max(50),
    price: z.number().positive().max(100000),
    available: z.int().nonnegative().max(100000),
  }),
  z.object({
    type: z.literal("delays"),
    event,
    thresholdMinutes: z.number().int().positive().max(240).optional(),
    recipient: z.string().trim().min(1).max(80).optional(),
  }),
  z.object({
    type: z.literal("copilot"),
    event,
    prompt: z.string().trim().min(1).max(600),
    mode: z.enum(["offline", "ai"]).optional(),
  }),
]);

export type DeskDeps = {
  extract?: typeof extractOrder;
  copilot?: typeof runStaffCopilot;
  ai?: () => { configured: boolean; model: string };
  transcriber?: Transcriber;
  sendDelayNotice?: DelaySender;
  sendOutbound?: OutboundSender;
};

export function projectRoot() {
  return basename(process.cwd()) === "web" ? resolve("..") : process.cwd();
}

function getAiInfo(root: string, deps?: DeskDeps) {
  return deps?.ai ? deps.ai() : aiStatus(root);
}

async function snapshotResponse(
  req: Request,
  store: OrderStore,
  reply: string,
  root: string,
  deps?: DeskDeps,
  copilot?: CopilotResult,
) {
  const ai = getAiInfo(root, deps);
  const thresholdMinutes = delayThresholdMinutes(root);
  const auth = staffAuthConfig(root);
  const authenticated = authorizeStaffRequest(req, root).ok;
  const snapshot = await store.transaction(async (tx) => {
    const [orders, stock, delayNotifications] = await Promise.all([
      tx.list(),
      tx.stock(),
      tx.delayNotifications(),
    ]);
    return {
      orders,
      stock,
      reply,
      delays: {
        thresholdMinutes,
        overdueIds: collectOverdueOrders(orders, delayNotifications, {
          thresholdMinutes,
        }).map((e) => e.order.id),
      },
    };
  });
  return Response.json(
    {
      ...snapshot,
      ...(copilot ? { copilot } : {}),
      ai,
      voice: voiceStatus(root),
      staffAuth: {
        required: auth.required,
        authenticated,
      },
    },
    { headers: { "Cache-Control": "no-store" } },
  );
}

function requireStaff(req: Request, root: string) {
  const auth = authorizeStaffRequest(req, root);
  if (auth.ok) return;
  return Response.json(
    { error: auth.error, staffAuth: { required: true, authenticated: false } },
    { status: auth.status, headers: { "Cache-Control": "no-store" } },
  );
}

export async function deskGet(req: Request, deps?: DeskDeps): Promise<Response> {
  const root = projectRoot();
  if (!isAllowedRequest(req, root)) return new Response(null, { status: 403 });
  const denied = requireStaff(req, root);
  if (denied) return denied;
  return withDemoStore(root, async (store) => {
    if (!Object.keys(await store.stock()).length)
      return Response.json(
        {
          error:
            "Run npm run demo:reset in the project directory to seed the menu.",
        },
        { status: 503 },
      );
    return snapshotResponse(req, store, "", root, deps);
  });
}

export async function deskPost(
  req: Request,
  deps?: DeskDeps,
): Promise<Response> {
  const root = projectRoot();
  if (!isAllowedRequest(req, root)) return new Response(null, { status: 403 });
  const denied = requireStaff(req, root);
  if (denied) return denied;
  const parsed = action.safeParse(await req.json().catch(() => null));
  if (!parsed.success)
    return Response.json(
      { error: "Check your input and try again." },
      { status: 400 },
    );

  const input = parsed.data;
  return withDemoStore(root, async (store) => {
    if (!Object.keys(await store.stock()).length)
      return Response.json(
        {
          error:
            "Run npm run demo:reset in the project directory to seed the menu.",
        },
        { status: 503 },
      );

    let reply = "";
    let copilot: CopilotResult | undefined;
    if (input.type === "message") {
      const actor = "demo:" + input.contact;
      let extracted: Message | undefined;
      if (input.mode === "ai") {
        const existing = await store.hasReceipt(actor, input.event);
        if (!existing) {
          const [orders, stock] = await Promise.all([
            store.list(actor),
            store.stock(),
          ]);
          const pending = orders.find((o) => o.status === "draft");
          const active = orders.find((o) => activeStatuses.includes(o.status));
          try {
            extracted = await (deps?.extract ?? extractOrder)({
              text: input.text,
              pending,
              active,
              orders,
              stock,
              menuNames: Object.keys(stock),
              root,
            });
          } catch (error) {
            if (error instanceof ExtractionError) {
              const status =
                error.kind === "unconfigured"
                  ? 400
                  : error.kind === "timeout"
                    ? 504
                    : 502;
              return Response.json({ error: error.message }, { status });
            }
            return Response.json(
              {
                error:
                  "AI extraction failed. Original draft unchanged. Retry or switch to Offline parser.",
              },
              { status: 502 },
            );
          }
        }
      }
      reply = await customer(
        store,
        actor,
        input.event,
        input.text,
        input.channel,
        extracted,
      );
    } else if (input.type === "voice") {
      const actor = "demo:" + input.contact;
      try {
        const result = await processVoiceOrder(store, {
          owner: actor,
          event: input.event,
          transcript: input.transcript,
          audioBase64: input.audioBase64,
          mode: input.mode ?? "offline",
          root,
          transcriber: deps?.transcriber,
        });
        reply = result.reply;
      } catch (error) {
        if (error instanceof ExtractionError) {
          const status =
            error.kind === "unconfigured"
              ? 400
              : error.kind === "timeout"
                ? 504
                : 502;
          return Response.json({ error: error.message }, { status });
        }
        return Response.json(
          { error: "Voice order processing failed. Retry or enter text." },
          { status: 502 },
        );
      }
    } else if (input.type === "staff") {
      reply = await staff(
        store,
        input.event,
        [input.command, input.id, "v" + input.revision].join(" "),
      );
      if (input.command === "paid" && reply.includes("Thank you for ordering")) {
        const paidOrder = (await store.list()).find((o) => o.id === input.id);
        if (paidOrder) {
          await notifyOrderPaid(store, paidOrder, {
            root,
            sendOutbound: deps?.sendOutbound,
          });
        }
      }
    } else if (input.type === "stock") {
      reply = await staff(
        store,
        input.event,
        "stock " + input.dish + " " + input.available,
        input.expected,
      );
    } else if (input.type === "menu") {
      reply = await addMenuItem(store, input.event, {
        dish: input.dish,
        pricePaise: Math.round(input.price * 100),
        available: input.available,
      });
    } else if (input.type === "delays") {
      const result = await checkDelays(store, {
        thresholdMinutes: input.thresholdMinutes ?? delayThresholdMinutes(root),
        recipient: input.recipient ?? "counter",
        sendNotice: deps?.sendDelayNotice,
      });
      reply = result.sent.length
        ? `${deps?.sendDelayNotice ? "Sent" : "Recorded"} ${result.sent.length} delay notice(s): ${result.sent.map((n) => n.orderId).join(", ")}`
        : `No new overdue cooking tickets (>= ${result.thresholdMinutes} min).`;
    } else if (input.type === "copilot") {
      const [orders, stock, delayNotifications] = await store.transaction(
        async (tx) =>
          Promise.all([tx.list(), tx.stock(), tx.delayNotifications()]),
      );
      try {
        copilot = await (deps?.copilot ?? runStaffCopilot)({
          prompt: input.prompt,
          orders,
          stock,
          delayNotifications,
          mode: input.mode ?? "offline",
          root,
        });
        reply = copilot.answer;
      } catch (error) {
        if (error instanceof ExtractionError) {
          const status =
            error.kind === "unconfigured"
              ? 400
              : error.kind === "timeout"
                ? 504
                : 502;
          return Response.json({ error: error.message }, { status });
        }
        return Response.json(
          { error: "Staff copilot failed to respond. Retry in Offline mode." },
          { status: 502 },
        );
      }
    }

    return snapshotResponse(req, store, reply, root, deps, copilot);
  });
}
