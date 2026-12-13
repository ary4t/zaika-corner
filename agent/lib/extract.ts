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
import type { Order } from "./store.ts";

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
  if (raw.lines && raw.lines.length > 0) cleaned.lines = raw.lines;
  if (raw.mode !== undefined) cleaned.mode = raw.mode;
  if (raw.address !== undefined) cleaned.address = raw.address;
  if (raw.time !== undefined) cleaned.time = raw.time;
  if (raw.payment !== undefined) cleaned.payment = raw.payment;
  if (raw.edit !== undefined) cleaned.edit = raw.edit;
  if (!Object.keys(cleaned).length) return undefined;
  return message.parse(cleaned);
}

function isTimeoutError(error: unknown): boolean {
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

function formatContext(pending?: Order, active?: Order): string {
  const parts: string[] = [];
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
      }`,
    );
  }
  return parts.join("\n");
}

export type ExtractOptions = {
  text: string;
  pending?: Order;
  active?: Order;
  menuNames?: string[];
  root?: string;
  model?: LanguageModel;
  timeoutMs?: number;
};

export async function extractOrder({
  text,
  pending,
  active,
  menuNames = names,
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

  const activeMenu = menuNames.length ? menuNames : names;
  const instructions = loadInstructions(root);
  const system = [
    instructions,
    "",
    `Menu dishes: ${activeMenu.join(", ")}. Use "seekh" only when chicken/mutton is omitted.`,
    "Return a JSON object matching the schema with ONLY explicitly stated fields from the latest customer message.",
    "For confirmations (haan, yes, confirm), status checks, menu requests, or messages with no explicit order/edit fields, return {}.",
    "When an open draft exists and the customer adds items, set edit.action=\"add\" and put ONLY the newly added items in lines.",
    "Keep per-dish notes (e.g. \"no spice\", \"extra crispy\", \"normal\") attached to the exact dish they belong to.",
  ].join("\n");

  const prompt = [
    formatContext(pending, active),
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
