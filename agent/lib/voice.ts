import {
  createGateway,
  transcribe,
  type LanguageModel,
  type TranscriptionModel,
} from "ai";
import { readServerEnv } from "./env.ts";
import { extractOrder } from "./extract.ts";
import type { Message } from "./menu.ts";
import { customer } from "./orders.ts";
import type { Store } from "./store.ts";

const DEFAULT_TRANSCRIPTION_MODEL = "openai/whisper-1";
const UNCLEAR_VOICE =
  "Voice note samajh nahi aaya. Please items aur quantity text mein bhejiye.";

export type Transcriber = (input: {
  audio: Uint8Array;
  root: string;
}) => Promise<string>;

export function voiceStatus(root = process.cwd()) {
  return {
    configured: Boolean(readServerEnv("AI_GATEWAY_API_KEY", root)),
    model:
      process.env.ZAIKA_TRANSCRIPTION_MODEL?.trim() ||
      DEFAULT_TRANSCRIPTION_MODEL,
  };
}

export async function transcribeVoiceNote({
  audio,
  root = process.cwd(),
  transcriptionModel,
  timeoutMs = 15_000,
}: {
  audio: Uint8Array;
  root?: string;
  transcriptionModel?: TranscriptionModel;
  timeoutMs?: number;
}): Promise<string> {
  let model = transcriptionModel;
  if (!model) {
    const apiKey = readServerEnv("AI_GATEWAY_API_KEY", root);
    if (!apiKey) {
      throw new Error("AI_GATEWAY_API_KEY is not configured for voice notes.");
    }
    const modelId = (process.env.ZAIKA_TRANSCRIPTION_MODEL?.trim() ||
      DEFAULT_TRANSCRIPTION_MODEL) as Parameters<
      ReturnType<typeof createGateway>["transcriptionModel"]
    >[0];
    model = createGateway({ apiKey }).transcriptionModel(modelId);
  }
  const result = await transcribe({
    model,
    audio,
    maxRetries: 0,
    abortSignal: AbortSignal.timeout(timeoutMs),
  });
  return result.text.trim();
}

export async function processVoiceOrder(
  store: Store,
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
        : await transcribeVoiceNote({ audio, root, transcriptionModel });
    } catch {
      return { ok: false, transcript: "", reply: UNCLEAR_VOICE };
    }
  }

  if (!resolvedTranscript || /^\[?(inaudible|unclear|silence)\]?$/i.test(resolvedTranscript)) {
    return { ok: false, transcript: "", reply: UNCLEAR_VOICE };
  }

  let extracted: Message | undefined;
  if (mode === "ai") {
    const orders = store.list(owner);
    const pending = orders.find((o) => o.status === "draft");
    const active = orders.find((o) =>
      ["confirmed", "cooking", "ready"].includes(o.status),
    );
    extracted = await extractOrder({
      text: resolvedTranscript,
      pending,
      active,
      root,
      model: languageModel,
    });
  }

  const reply = customer(
    store,
    owner,
    event,
    resolvedTranscript,
    "Transcript",
    extracted,
  );
  return { ok: true, transcript: resolvedTranscript, reply };
}
