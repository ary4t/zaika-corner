import { createGroq } from "@ai-sdk/groq";
import {
  transcribe,
  type LanguageModel,
  type TranscriptionModel,
} from "ai";
import { readServerEnv } from "./env.ts";
import { extractOrder, resolveGroqKey } from "./extract.ts";
import { names, type Message } from "./menu.ts";
import { customer } from "./orders.ts";
import type { OrderStore } from "./store.ts";

const DEFAULT_TRANSCRIPTION_MODEL = "whisper-large-v3-turbo";
const UNCLEAR_VOICE =
  "Voice note samajh nahi aaya. Please items aur quantity text mein bhejiye.";

export function buildVoicePrompt(menuNames: readonly string[] = names): string {
  return [
    "Zaika Corner Lucknow Hinglish food order.",
    `Dishes: ${menuNames.join(", ")}, seekh.`,
    "Terms: pickup, delivery, GPay, cash, haan confirm, Aliganj, Gomti Nagar, no spice, kam mirch, extra crispy, normal.",
  ].join(" ");
}

export type Transcriber = (input: {
  audio: Uint8Array;
  root: string;
}) => Promise<string>;

export function voiceStatus(root = process.cwd()) {
  return {
    configured: Boolean(resolveGroqKey(root)),
    model:
      readServerEnv("ZAIKA_TRANSCRIPTION_MODEL", root) ||
      DEFAULT_TRANSCRIPTION_MODEL,
  };
}

export async function transcribeVoiceNote({
  audio,
  menuNames = names,
  root = process.cwd(),
  transcriptionModel,
  timeoutMs = 15_000,
}: {
  audio: Uint8Array;
  menuNames?: readonly string[];
  root?: string;
  transcriptionModel?: TranscriptionModel;
  timeoutMs?: number;
}): Promise<string> {
  let model = transcriptionModel;
  if (!model) {
    const apiKey = resolveGroqKey(root);
    if (!apiKey) {
      throw new Error("GROQ_API_KEY is not configured for voice notes.");
    }
    model = createGroq({ apiKey }).transcription(voiceStatus(root).model);
  }
  const result = await transcribe({
    model,
    audio,
    maxRetries: 0,
    providerOptions: {
      groq: {
        prompt: buildVoicePrompt(menuNames),
        temperature: 0,
      },
    },
    abortSignal: AbortSignal.timeout(timeoutMs),
  });
  return result.text.trim();
}

export async function processVoiceOrder(
  store: OrderStore,
  {
    owner,
    event,
    transcript,
    audioBase64,
    mode = "offline",
    root = process.cwd(),
    languageModel,
    transcriptionModel,
    transcriber,
  }: {
    owner: string;
    event: string;
    transcript?: string;
    audioBase64?: string;
    mode?: "offline" | "ai";
    root?: string;
    languageModel?: LanguageModel;
    transcriptionModel?: TranscriptionModel;
    transcriber?: Transcriber;
  },
): Promise<{ ok: boolean; transcript: string; reply: string }> {
  const [orders, stock] = await Promise.all([
    store.list(owner),
    store.stock(),
  ]);
  const menuNames = Object.keys(stock);
  let resolvedTranscript = transcript?.trim() ?? "";
  if (!resolvedTranscript) {
    if (!audioBase64?.trim()) {
      return { ok: false, transcript: "", reply: UNCLEAR_VOICE };
    }
    try {
      const cleaned = audioBase64.replace(/^data:[^;]+;base64,/i, "").trim();
      const audio = Uint8Array.from(Buffer.from(cleaned, "base64"));
      if (!audio.length) {
        return { ok: false, transcript: "", reply: UNCLEAR_VOICE };
      }
      resolvedTranscript = transcriber
        ? (await transcriber({ audio, root })).trim()
        : await transcribeVoiceNote({
            audio,
            menuNames: menuNames.length ? menuNames : names,
            root,
            transcriptionModel,
          });
    } catch {
      return { ok: false, transcript: "", reply: UNCLEAR_VOICE };
    }
  }

  if (!resolvedTranscript || /^\[?(inaudible|unclear|silence)\]?$/i.test(resolvedTranscript)) {
    return { ok: false, transcript: "", reply: UNCLEAR_VOICE };
  }

  let extracted: Message | undefined;
  if (mode === "ai") {
    extracted = await extractOrder({
      text: resolvedTranscript,
      orders,
      stock,
      menuNames,
      isVoice: true,
      root,
      model: languageModel,
    });
  }

  const reply = await customer(
    store,
    owner,
    event,
    resolvedTranscript,
    "Transcript",
    extracted,
  );
  return { ok: true, transcript: resolvedTranscript, reply };
}
