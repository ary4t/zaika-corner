import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { createGroq } from "@ai-sdk/groq";
import { generateText, Output, type LanguageModel } from "ai";
import { readServerEnv } from "./env.ts";
import {
  describe,
  message,
  messageSchemaForMenu,
  names,
  type Message,
} from "./menu.ts";
import type { Order, Stock } from "./store.ts";

const DEFAULT_MODEL = "openai/gpt-oss-20b";
const DEFAULT_TIMEOUT_MS = 12_000;
const FALLBACK_INSTRUCTIONS =
  "Extract only explicitly requested items, quantities, fulfilment details, per-dish notes, and draft edit operations. Never invent prices, stock, availability, or confirmation.";

export class ExtractionError extends Error {
  readonly kind: "unconfigured" | "timeout" | "provider";
  constructor(
    kind: "unconfigured" | "timeout" | "provider",
    detail: string,
    options?: ErrorOptions,
  ) {
    super(detail, options);
    this.name = "ExtractionError";
    this.kind = kind;
  }
}

export function resolveGroqKey(root = process.cwd()): string | undefined {
  return readServerEnv("GROQ_API_KEY", root);
}

export function aiModel(root = process.cwd()): string {
  return readServerEnv("ZAIKA_AI_MODEL", root) || DEFAULT_MODEL;
}

export function aiStatus(root = process.cwd()) {
  return {
    configured: Boolean(resolveGroqKey(root)),
    model: aiModel(root),
  };
}

export function shouldSkipExtraction(text: string): boolean {
  const value = text.trim().toLowerCase();
  if (!value) return true;
  if (["menu", "discard", "status"].includes(value)) return true;
  if (
    /^(haan|yes|confirm|haan confirm|confirm kar do|haan,? confirm kar do)[.!]?$/i.test(
      value,
    )
  )
    return true;
  return /^confirm zk-[a-f0-9]+ v\d+$/i.test(value);
}

function loadInstructions(root: string): string {
  const path = resolve(root, "agent/instructions.md");
  if (!existsSync(path)) return FALLBACK_INSTRUCTIONS;
  return readFileSync(path, "utf8").trim() || FALLBACK_INSTRUCTIONS;
}

function sanitizeExtracted(raw: Message): Message | undefined {
  const cleaned: Record<string, unknown> = {};
  if (raw.intent && raw.intent !== "order") cleaned.intent = raw.intent;
  if (raw.answer !== undefined) cleaned.answer = raw.answer;
  if (raw.replaceTarget !== undefined) cleaned.replaceTarget = raw.replaceTarget;
  if (raw.lines && raw.lines.length > 0) cleaned.lines = raw.lines;
  if (raw.mode !== undefined) cleaned.mode = raw.mode;
  if (raw.address !== undefined) cleaned.address = raw.address;
  if (raw.time !== undefined) cleaned.time = raw.time;
  if (raw.payment !== undefined) cleaned.payment = raw.payment;
  if (raw.edit !== undefined) cleaned.edit = raw.edit;
  if (raw.edits && raw.edits.length > 0) cleaned.edits = raw.edits;
  if (!Object.keys(cleaned).length) return undefined;
  return message.parse(cleaned);
}

export function isTimeoutError(error: unknown): boolean {
  const seen = new Set<unknown>();
  let current: unknown = error;
  while (current && !seen.has(current)) {
    seen.add(current);
    if (current instanceof Error) {
      if (current.name === "TimeoutError" || current.name === "AbortError")
        return true;
      if (/timeout|timed out|aborted/i.test(current.message)) return true;
      current = current.cause;
    } else {
      break;
    }
  }
  return false;
}

function formatContext({
  pending,
  active,
  lastOrder,
  stock,
}: {
  pending?: Order;
  active?: Order;
  lastOrder?: Order;
  stock?: Stock;
}): string {
  const parts: string[] = [];
  if (stock && Object.keys(stock).length) {
    parts.push(
      "Menu & live stock:\n" +
        Object.entries(stock)
          .map(
            ([dish, info]) =>
              `- ${dish}: ₹${info.price / 100} (${info.available > 0 ? `${info.available} left` : "sold out"})`,
          )
          .join("\n"),
    );
  }
  if (pending) {
    parts.push(
      `Open draft (${pending.id} v${pending.revision}): items=${
        pending.lines?.length ? describe(pending.lines) : "none"
      }${pending.mode ? `, mode=${pending.mode}` : ""}${
        pending.time ? `, time=${pending.time}` : ""
      }${pending.address ? `, address=${pending.address}` : ""}${
        pending.payment ? `, payment=${pending.payment}` : ""
      }`,
    );
  } else {
    parts.push("Open draft: none");
  }
  if (active) {
    parts.push(
      `Active ticket (${active.id} v${active.revision}, ${active.status}): items=${
        active.lines?.length ? describe(active.lines) : "none"
      }${active.total !== undefined ? `, total=₹${active.total / 100}` : ""}${
        active.paid ? ", paid" : ", payment pending"
      }${active.delayNotifiedAt ? ", delay noticed" : ""}`,
    );
  }
  if (lastOrder && lastOrder.id !== pending?.id && lastOrder.id !== active?.id) {
    parts.push(
      `Last completed order (${lastOrder.id}, ${lastOrder.status}): items=${
        lastOrder.lines?.length ? describe(lastOrder.lines) : "none"
      }${lastOrder.mode ? `, mode=${lastOrder.mode}` : ""}${
        lastOrder.address ? `, address=${lastOrder.address}` : ""
      }`,
    );
  }
  return parts.join("\n");
}

export type ExtractOptions = {
  text: string;
  pending?: Order;
  active?: Order;
  lastOrder?: Order;
  orders?: Order[];
  stock?: Stock;
  menuNames?: string[];
  isVoice?: boolean;
  root?: string;
  model?: LanguageModel;
  timeoutMs?: number;
};

export async function extractOrder({
  text,
  pending,
  active,
  lastOrder,
  orders,
  stock,
  menuNames = names,
  isVoice = false,
  root = process.cwd(),
  model,
  timeoutMs = DEFAULT_TIMEOUT_MS,
}: ExtractOptions): Promise<Message | undefined> {
  if (shouldSkipExtraction(text)) return undefined;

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

  const resolvedPending =
    pending ?? orders?.find((o) => o.status === "draft");
  const resolvedActive =
    active ??
    orders?.find((o) => ["confirmed", "cooking", "ready"].includes(o.status));
  const resolvedLast =
    lastOrder ??
    orders?.find((o) => o.status !== "draft" && o.status !== "cancelled");

  const stockNames = stock ? Object.keys(stock) : [];
  const activeMenu = stockNames.length
    ? stockNames
    : menuNames.length
      ? menuNames
      : names;
  const instructions = loadInstructions(root);
  const system = [
    instructions,
    "",
    `Menu dishes: ${activeMenu.join(", ")}. Use "seekh" only when chicken/mutton is omitted.`,
    "Return a JSON object matching the schema with ONLY explicitly stated fields or intent from the latest customer message.",
    "Intents:",
    '- For customer questions (prices, availability, veg options, order status/bill questions without modifying items), set intent="question" and write a concise, accurate "answer" strictly grounded in the provided menu/stock and ticket context. Never invent prices, stock, ETAs, or approvals.',
    '- For full menu requests ("menu bhejo", "kya kya hai"), set intent="menu".',
    '- For status requests ("mera order kahan tak pahuncha", "ready hua kya"), set intent="status".',
    '- For explicit confirmations ("theek hai laga do", "done kar do"), set intent="confirm".',
    '- For repeating the previous order ("wahi purana wala", "same as last time"), set intent="repeat_last".',
    '- For cancelling an active confirmed/cooking/ready ticket, set intent="cancel_ticket".',
    '- For replacing a dish on an active ticket (only when no open draft exists), set intent="replace_ticket", replaceTarget="<dish>", and lines=[replacement items].',
    "Edits on an open draft:",
    '- For a single edit, use "edit" (plus "lines" for add/replace).',
    '- For compound requests changing multiple things at once (e.g. "ek roti hatao aur 2 coke add karo" or "biryani no spice aur 1 roti add karo"), use "edits" as an ordered array of operations.',
    'Keep per-dish notes (e.g. "no spice", "extra crispy", "normal") attached to the exact dish they belong to.',
    ...(isVoice
      ? [
          "Input came from speech-to-text transcription; map phonetic Hinglish spellings (e.g. galoti->galouti, seek->seekh, biriyani->biryani, g pay->GPay) only to exact dishes on the active menu.",
        ]
      : []),
  ].join("\n");

  const prompt = [
    formatContext({
      pending: resolvedPending,
      active: resolvedActive,
      lastOrder: resolvedLast,
      stock,
    }),
    `Customer message: ${text}`,
  ].join("\n\n");

  try {
    const result = await generateText({
      model: languageModel,
      system,
      prompt,
      output: Output.object({ schema: messageSchemaForMenu(activeMenu) }),
      providerOptions: { groq: { strictJsonSchema: false } },
      timeout: timeoutMs,
      maxRetries: 0,
    });
    return sanitizeExtracted(result.output);
  } catch (error) {
    if (error instanceof ExtractionError) throw error;
    if (isTimeoutError(error)) {
      throw new ExtractionError(
        "timeout",
        "AI extraction timed out. Original draft unchanged. Retry or switch to Offline parser.",
        { cause: error },
      );
    }
    throw new ExtractionError(
      "provider",
      "AI extraction failed. Original draft unchanged. Retry or switch to Offline parser.",
      { cause: error },
    );
  }
}
