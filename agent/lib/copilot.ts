import { createGroq } from "@ai-sdk/groq";
import { generateText, Output, type LanguageModel } from "ai";
import { z } from "zod";
import {
  collectOverdueOrders,
  delayThresholdMinutes,
  type OverdueEntry,
} from "./delays.ts";
import {
  aiModel,
  ExtractionError,
  isTimeoutError,
  resolveGroqKey,
} from "./extract.ts";
import { describe } from "./menu.ts";
import type { DelayNotification, Order, Stock } from "./store.ts";

export type CopilotProposal =
  | {
      id: string;
      label: string;
      detail: string;
      payload: {
        type: "stock";
        dish: string;
        available: number;
        expected: number;
      };
    }
  | {
      id: string;
      label: string;
      detail: string;
      payload: {
        type: "staff";
        command:
          | "cooking"
          | "ready"
          | "dispatched"
          | "collected"
          | "paid"
          | "approve"
          | "reject"
          | "delete";
        id: string;
        revision: number;
      };
    }
  | {
      id: string;
      label: string;
      detail: string;
      payload: {
        type: "delays";
        thresholdMinutes?: number;
      };
    };

export type CopilotResult = {
  answer: string;
  proposals: CopilotProposal[];
  mode: "offline" | "ai";
};

export type ShiftSummary = {
  activeCount: number;
  draftCount: number;
  reviewCount: number;
  completedCount: number;
  cancelledCount: number;
  paidPaise: number;
  unpaidPaise: number;
  unpaidIds: string[];
  lowStock: Array<{ dish: string; available: number; price: number }>;
  overdue: OverdueEntry[];
  thresholdMinutes: number;
};

const closedStatuses = new Set(["collected", "dispatched", "cancelled"]);
const activeStatuses = new Set(["confirmed", "cooking", "ready"]);

function formatRupees(paise: number): string {
  return "₹" + (paise / 100).toLocaleString("en-IN");
}

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export function summarizeShift(
  orders: Order[],
  stock: Stock,
  delayNotifications: DelayNotification[],
  thresholdMinutes: number,
): ShiftSummary {
  const activeCount = orders.filter((o) => activeStatuses.has(o.status)).length;
  const draftCount = orders.filter(
    (o) => o.status === "draft" && !o.change,
  ).length;
  const reviewCount = orders.filter(
    (o) => Boolean(o.change && !o.change.approved),
  ).length;
  const completedCount = orders.filter(
    (o) => o.status === "collected" || o.status === "dispatched",
  ).length;
  const cancelledCount = orders.filter((o) => o.status === "cancelled").length;

  let paidPaise = 0;
  let unpaidPaise = 0;
  const unpaidIds: string[] = [];
  for (const o of orders) {
    if (o.status === "draft" || o.status === "cancelled" || o.change) continue;
    if (o.total === undefined) continue;
    if (o.paid) {
      paidPaise += o.total;
    } else {
      unpaidPaise += o.total;
      unpaidIds.push(o.id);
    }
  }

  const lowStock = Object.entries(stock)
    .filter(([, s]) => s.available <= 3)
    .sort((a, b) => a[1].available - b[1].available)
    .map(([dish, s]) => ({ dish, available: s.available, price: s.price }));

  const overdue = collectOverdueOrders(orders, delayNotifications, {
    thresholdMinutes,
  });

  return {
    activeCount,
    draftCount,
    reviewCount,
    completedCount,
    cancelledCount,
    paidPaise,
    unpaidPaise,
    unpaidIds,
    lowStock,
    overdue,
    thresholdMinutes,
  };
}

function buildValidatedStaffProposal(
  orders: Order[],
  orderId: string,
  command:
    | "cooking"
    | "ready"
    | "dispatched"
    | "collected"
    | "paid"
    | "approve"
    | "reject"
    | "delete",
): CopilotProposal | undefined {
  const o = orders.find((row) => row.id === orderId);
  if (!o) return undefined;

  const locked = orders.some((row) => row.change?.target === o.id);
  if (command === "delete") {
    if (locked) return undefined;
    return {
      id: `staff:${o.id}:delete`,
      label: `Delete ${o.id} (v${o.revision})`,
      detail: `${o.status} · ${describe(o.lines ?? [])}`,
      payload: { type: "staff", command: "delete", id: o.id, revision: o.revision },
    };
  }

  if (o.change) {
    if (o.change.approved) return undefined;
    const base = orders.find((row) => row.id === o.change?.target);
    if (command === "approve") {
      if (!base || base.revision !== o.change.base || o.total === undefined) {
        return undefined;
      }
      return {
        id: `staff:${o.id}:approve`,
        label: `Approve change ${o.id} (v${o.revision})`,
        detail: `${o.change.cancel ? "Cancel" : "Revise"} ${o.change.target}`,
        payload: {
          type: "staff",
          command: "approve",
          id: o.id,
          revision: o.revision,
        },
      };
    }
    if (command === "reject") {
      return {
        id: `staff:${o.id}:reject`,
        label: `Reject change ${o.id} (v${o.revision})`,
        detail: `Retain ${o.change.target}`,
        payload: {
          type: "staff",
          command: "reject",
          id: o.id,
          revision: o.revision,
        },
      };
    }
    return undefined;
  }

  if (locked || o.status === "draft" || o.status === "cancelled") {
    return undefined;
  }

  if (command === "paid") {
    if (o.paid) return undefined;
    return {
      id: `staff:${o.id}:paid`,
      label: `Mark ${o.id} paid (${o.total !== undefined ? formatRupees(o.total) : "paid"})`,
      detail: `${o.payment ?? "Payment"} · ${o.status}`,
      payload: { type: "staff", command: "paid", id: o.id, revision: o.revision },
    };
  }

  const nextCommand: Record<string, "cooking" | "ready" | "dispatched" | "collected"> = {
    confirmed: "cooking",
    cooking: "ready",
    ready: o.mode === "delivery" ? "dispatched" : "collected",
  };
  if (nextCommand[o.status] !== command) return undefined;

  const verbs = {
    cooking: "Start cooking",
    ready: "Mark ready",
    dispatched: "Dispatch",
    collected: "Mark collected",
  };
  return {
    id: `staff:${o.id}:${command}`,
    label: `${verbs[command]} ${o.id} (v${o.revision})`,
    detail: `${describe(o.lines ?? [])}`,
    payload: { type: "staff", command, id: o.id, revision: o.revision },
  };
}

function buildValidatedStockProposal(
  stock: Stock,
  dish: string,
  available: number,
): CopilotProposal | undefined {
  const current = stock[dish];
  if (!current || !Number.isSafeInteger(available) || available < 0) {
    return undefined;
  }
  return {
    id: `stock:${dish}:${available}`,
    label: `Set ${dish} stock to ${available}`,
    detail: `Current: ${current.available} left`,
    payload: {
      type: "stock",
      dish,
      available,
      expected: current.available,
    },
  };
}

function offlineCopilot(
  prompt: string,
  summary: ShiftSummary,
  orders: Order[],
  stock: Stock,
): CopilotResult {
  const text = prompt.trim();
  const lower = text.toLowerCase();
  const proposals: CopilotProposal[] = [];

  const dishOptions = Object.keys(stock).sort((a, b) => b.length - a.length);
  if (dishOptions.length) {
    const dishMatch = lower.match(
      new RegExp(`\\b(${dishOptions.map(escapeRegex).join("|")})\\b`),
    );
    const qtyMatch = lower.match(/\b(\d+)\b/);
    const isStockCommand =
      /\b(stock|portion|portions|set|update|kar|karo|kr|kardo)\b/.test(lower);
    if (dishMatch && qtyMatch && isStockCommand) {
      const proposal = buildValidatedStockProposal(
        stock,
        dishMatch[1],
        Number(qtyMatch[1]),
      );
      if (proposal) {
        return {
          mode: "offline",
          answer: `${dishMatch[1]} abhi ${stock[dishMatch[1]].available} left hai. Confirm karne par ${qtyMatch[1]} par update ho jayega.`,
          proposals: [proposal],
        };
      }
    }
  }

  const orderIdMatch = text.match(/\b(ZK-[A-F0-9]+)\b/i);
  if (orderIdMatch) {
    const orderId = orderIdMatch[1].toUpperCase();
    const cmdMap: Array<[RegExp, Parameters<typeof buildValidatedStaffProposal>[2]]> = [
      [/\b(cooking|cook|shuru)\b/, "cooking"],
      [/\b(ready|taiyar)\b/, "ready"],
      [/\b(dispatch|dispatched|bhej)\b/, "dispatched"],
      [/\b(collect|collected|pickup)\b/, "collected"],
      [/\b(paid|pay|payment|paisa)\b/, "paid"],
      [/\b(approve|manzoor)\b/, "approve"],
      [/\b(reject|mana)\b/, "reject"],
      [/\b(delete|hata|remove)\b/, "delete"],
    ];
    for (const [pattern, cmd] of cmdMap) {
      if (pattern.test(lower)) {
        const proposal = buildValidatedStaffProposal(orders, orderId, cmd);
        if (proposal) {
          return {
            mode: "offline",
            answer: `${orderId} ke liye '${cmd}' action ready hai. Confirm & Apply click karein.`,
            proposals: [proposal],
          };
        }
      }
    }
  }

  if (/\b(overdue|delay|delays|late|alert|alerts)\b/.test(lower)) {
    const unnotified = summary.overdue.filter((e) => !e.notified);
    if (!summary.overdue.length) {
      return {
        mode: "offline",
        answer: `Koi overdue cooking ticket nahi hai (>= ${summary.thresholdMinutes} min).`,
        proposals: [
          {
            id: "delays:check",
            label: "Run delay check",
            detail: `Threshold: ${summary.thresholdMinutes} min`,
            payload: { type: "delays", thresholdMinutes: summary.thresholdMinutes },
          },
        ],
      };
    }
    proposals.push({
      id: "delays:check",
      label: `Record delay alerts (${unnotified.length} new)`,
      detail: `${summary.overdue.length} overdue cooking ticket(s)`,
      payload: { type: "delays", thresholdMinutes: summary.thresholdMinutes },
    });
    return {
      mode: "offline",
      answer:
        `${summary.overdue.length} ticket(s) >= ${summary.thresholdMinutes} min se cooking mein hain: ` +
        summary.overdue
          .map((e) => `${e.order.id} (${e.elapsedMinutes}m)`)
          .join(", ") +
        ".",
      proposals,
    };
  }

  if (/\b(unpaid|paid|payment|gpay|cash|sales|revenue|hisab|baki)\b/.test(lower)) {
    const unpaidTickets = summary.unpaidIds.length
      ? ` Pending: ${summary.unpaidIds.join(", ")}.`
      : " Koi payment pending nahi hai.";
    return {
      mode: "offline",
      answer: `Paid: ${formatRupees(summary.paidPaise)} · Payment pending: ${formatRupees(summary.unpaidPaise)} (${summary.unpaidIds.length} ticket(s)).${unpaidTickets}`,
      proposals: summary.unpaidIds
        .map((id) => buildValidatedStaffProposal(orders, id, "paid"))
        .filter((p): p is CopilotProposal => Boolean(p))
        .slice(0, 3),
    };
  }

  if (/\b(low|stock|sold out|khatam|bacha|inventory|menu)\b/.test(lower)) {
    const lowText = summary.lowStock.length
      ? summary.lowStock
          .map((item) =>
            item.available === 0
              ? `${item.dish} (Sold out)`
              : `${item.dish} (${item.available} left)`,
          )
          .join(", ")
      : "Sabhi dishes 4+ portions available hain.";
    return {
      mode: "offline",
      answer: `Low/sold-out stock: ${lowText}`,
      proposals: [],
    };
  }

  return {
    mode: "offline",
    answer:
      `Shift snapshot: ${summary.activeCount} active, ${summary.reviewCount} needs review, ` +
      `${summary.draftCount} draft, ${summary.completedCount} completed. ` +
      `Paid ${formatRupees(summary.paidPaise)} · Pending ${formatRupees(summary.unpaidPaise)}. ` +
      `Overdue: ${summary.overdue.length}. Low stock: ${
        summary.lowStock.length
          ? summary.lowStock.map((i) => `${i.dish} (${i.available})`).join(", ")
          : "none"
      }.`,
    proposals: summary.overdue.length
      ? [
          {
            id: "delays:check",
            label: "Check kitchen delays",
            detail: `${summary.overdue.length} overdue`,
            payload: { type: "delays", thresholdMinutes: summary.thresholdMinutes },
          },
        ]
      : [],
  };
}

function buildCopilotSchema(stock: Stock, orders: Order[]) {
  const dishNames = Object.keys(stock);
  const orderIds = orders.map((o) => o.id);
  const proposalSchema = z.discriminatedUnion("kind", [
    z.object({
      kind: z.literal("stock"),
      dish: dishNames.length
        ? z.enum(dishNames as [string, ...string[]])
        : z.string(),
      available: z.int().nonnegative().max(100000),
    }),
    z.object({
      kind: z.literal("staff"),
      orderId: orderIds.length
        ? z.enum(orderIds as [string, ...string[]])
        : z.string(),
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
    }),
    z.object({
      kind: z.literal("delays"),
    }),
  ]);

  return z.object({
    answer: z.string().trim().min(1).max(1000),
    proposals: z.array(proposalSchema).max(4).optional(),
  });
}

function formatDeskContext(
  summary: ShiftSummary,
  orders: Order[],
  stock: Stock,
): string {
  const stockLines = Object.entries(stock)
    .map(
      ([dish, s]) =>
        `- ${dish}: ₹${s.price / 100} (${s.available} left)`,
    )
    .join("\n");

  const orderLines = orders.slice(0, 20).map((o) => {
    const contact = o.owner.replace(/^(demo|eve|wa):/, "");
    return `- ${o.id} v${o.revision} [${o.status}${o.change ? (o.change.approved ? " / approved change" : " / NEEDS REVIEW") : ""}] ${contact} | ${describe(o.lines ?? [])} | ${o.mode ?? "pending"} | ${
      o.total !== undefined ? formatRupees(o.total) : "no quote"
    } | ${o.paid ? "PAID" : "UNPAID"}`;
  });

  return [
    `Totals: active=${summary.activeCount}, review=${summary.reviewCount}, draft=${summary.draftCount}, completed=${summary.completedCount}, cancelled=${summary.cancelledCount}, paid=${formatRupees(summary.paidPaise)}, unpaid=${formatRupees(summary.unpaidPaise)} (${summary.unpaidIds.join(", ") || "none"})`,
    `Overdue (>= ${summary.thresholdMinutes} min): ${
      summary.overdue.length
        ? summary.overdue
            .map((e) => `${e.order.id} (${e.elapsedMinutes}m, notified=${e.notified})`)
            .join(", ")
        : "none"
    }`,
    "Stock:\n" + stockLines,
    "Recent orders:\n" + (orderLines.length ? orderLines.join("\n") : "none"),
  ].join("\n\n");
}

export async function runStaffCopilot({
  prompt,
  orders,
  stock,
  delayNotifications,
  mode = "offline",
  root = process.cwd(),
  model,
  timeoutMs = 12_000,
}: {
  prompt: string;
  orders: Order[];
  stock: Stock;
  delayNotifications: DelayNotification[];
  mode?: "offline" | "ai";
  root?: string;
  model?: LanguageModel;
  timeoutMs?: number;
}): Promise<CopilotResult> {
  const thresholdMinutes = delayThresholdMinutes(root);
  const summary = summarizeShift(
    orders,
    stock,
    delayNotifications,
    thresholdMinutes,
  );

  if (mode !== "ai") {
    return offlineCopilot(prompt, summary, orders, stock);
  }

  let languageModel = model;
  if (!languageModel) {
    const apiKey = resolveGroqKey(root);
    if (!apiKey) {
      throw new ExtractionError(
        "unconfigured",
        "Groq API key is not configured on the server.",
      );
    }
    languageModel = createGroq({ apiKey })(aiModel(root));
  }

  const system = [
    "You are the internal Zaika Corner Kitchen & Cashier Copilot helping staff in Lucknow.",
    "Answer concisely in clear Hinglish or English strictly using the provided totals, stock, and order list.",
    "Never invent order IDs, revisions, prices, or stock counts.",
    "If the staff member requests a concrete write action (updating dish stock, advancing/paying/approving/rejecting/deleting a ticket, or checking kitchen delays), return matching structured proposals so staff can click to confirm. Never claim an action was already executed — explain it is ready to confirm.",
    "Wait: keep open-ended summary questions free of unnecessary write proposals.",
  ].join("\n");

  try {
    const result = await generateText({
      model: languageModel,
      system,
      prompt: [
        formatDeskContext(summary, orders, stock),
        `Staff request: ${prompt}`,
      ].join("\n\n"),
      output: Output.object({ schema: buildCopilotSchema(stock, orders) }),
      providerOptions: { groq: { strictJsonSchema: false } },
      timeout: timeoutMs,
      maxRetries: 0,
    });

    const proposals: CopilotProposal[] = [];
    const seenIds = new Set<string>();
    for (const raw of result.output.proposals ?? []) {
      let validated: CopilotProposal | undefined;
      if (raw.kind === "stock") {
        validated = buildValidatedStockProposal(stock, raw.dish, raw.available);
      } else if (raw.kind === "staff") {
        validated = buildValidatedStaffProposal(
          orders,
          raw.orderId,
          raw.command,
        );
      } else {
        validated = {
          id: "delays:check",
          label: "Run delay check",
          detail: `Threshold: ${summary.thresholdMinutes} min`,
          payload: {
            type: "delays",
            thresholdMinutes: summary.thresholdMinutes,
          },
        };
      }
      if (validated && !seenIds.has(validated.id)) {
        seenIds.add(validated.id);
        proposals.push(validated);
      }
    }

    return {
      mode: "ai",
      answer: result.output.answer,
      proposals,
    };
  } catch (error) {
    if (error instanceof ExtractionError) throw error;
    if (isTimeoutError(error)) {
      throw new ExtractionError(
        "timeout",
        "Copilot timed out. Try Offline mode or retry.",
        { cause: error },
      );
    }
    throw new ExtractionError(
      "provider",
      "Copilot failed to respond. Try Offline mode or retry.",
      { cause: error },
    );
  }
}

export { closedStatuses };
