import { deskGet, deskPost } from "../../../lib/desk.ts";

export const dynamic = "force-dynamic";

export function GET(req: Request) {
  return deskGet(req);
}

export function POST(req: Request) {
  return deskPost(req);
}
