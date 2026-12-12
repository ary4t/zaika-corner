import { readServerEnv } from "../../agent/lib/env.ts";
import { openDemo } from "../../agent/lib/store.ts";
import {
  processWhatsAppWebhook,
  type OutboundSender,
} from "../../agent/lib/whatsapp.ts";
import { projectRoot } from "./desk.ts";

export function whatsappGet(req: Request): Response {
  const root = projectRoot();
  const url = new URL(req.url);
  const mode = url.searchParams.get("hub.mode");
  const token = url.searchParams.get("hub.verify_token");
  const challenge = url.searchParams.get("hub.challenge");
  const expected = readServerEnv("ZAIKA_WHATSAPP_VERIFY_TOKEN", root);
  if (mode === "subscribe" && expected && token === expected && challenge) {
    return new Response(challenge, { status: 200 });
  }
  return new Response(null, { status: 403 });
}

export async function whatsappPost(
  req: Request,
  deps?: { secret?: string; sendOutbound?: OutboundSender },
): Promise<Response> {
  const root = projectRoot();
  const rawBody = await req.text();
  const signature = req.headers.get("x-hub-signature-256");
  const store = openDemo(root);
  try {
    if (!store.stock().roti) {
      return Response.json(
        {
          error:
            "Run npm run demo:reset in the project directory to seed the menu.",
        },
        { status: 503 },
      );
    }
    const result = await processWhatsAppWebhook(store, {
      rawBody,
      signature,
      root,
      secret: deps?.secret,
      sendOutbound: deps?.sendOutbound,
    });
    if (!result.ok) {
      return Response.json({ error: result.error }, { status: result.status });
    }
    return Response.json(result, {
      status: 200,
      headers: { "Cache-Control": "no-store" },
    });
  } finally {
    store.db.close();
  }
}
