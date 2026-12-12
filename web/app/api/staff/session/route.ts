import { z } from "zod";
import {
  buildStaffCookieHeader,
  clearStaffCookieHeader,
  isAllowedRequest,
  verifyStaffToken,
} from "../../../../../agent/lib/auth.ts";
import { readServerEnv } from "../../../../../agent/lib/env.ts";
import { projectRoot } from "../../../../lib/desk.ts";

export const dynamic = "force-dynamic";

const loginBody = z.object({
  token: z.string().trim().min(1),
});

export async function POST(req: Request) {
  const root = projectRoot();
  if (!isAllowedRequest(req, root)) return new Response(null, { status: 403 });
  const parsed = loginBody.safeParse(await req.json().catch(() => null));
  if (!parsed.success) {
    return Response.json({ error: "Enter the staff token." }, { status: 400 });
  }
  const secret = readServerEnv("ZAIKA_STAFF_TOKEN", root);
  if (!secret || !verifyStaffToken(parsed.data.token, root)) {
    return Response.json({ error: "Invalid staff token." }, { status: 401 });
  }
  return Response.json(
    { authenticated: true },
    {
      status: 200,
      headers: {
        "Set-Cookie": buildStaffCookieHeader(secret),
        "Cache-Control": "no-store",
      },
    },
  );
}

export function DELETE(req: Request) {
  const root = projectRoot();
  if (!isAllowedRequest(req, root)) return new Response(null, { status: 403 });
  return Response.json(
    { authenticated: false },
    {
      status: 200,
      headers: {
        "Set-Cookie": clearStaffCookieHeader(),
        "Cache-Control": "no-store",
      },
    },
  );
}
