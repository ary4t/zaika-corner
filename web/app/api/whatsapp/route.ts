import { whatsappGet, whatsappPost } from "../../../lib/whatsapp.ts";

export const dynamic = "force-dynamic";

export function GET(req: Request) {
  return whatsappGet(req);
}

export function POST(req: Request) {
  return whatsappPost(req);
}
