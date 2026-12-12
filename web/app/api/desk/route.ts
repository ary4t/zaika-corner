import { basename, resolve } from "node:path";
import { z } from "zod";
import { customer } from "../../../../agent/lib/orders.ts";
import { staff } from "../../../../agent/lib/staff.ts";
import { names } from "../../../../agent/lib/menu.ts";
import { openDemo } from "../../../../agent/lib/store.ts";

export const dynamic = "force-dynamic";
const event = z.uuid();
const action = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("message"),
    event,
    contact: z.string().trim().min(1).max(80),
    channel: z.enum(["WhatsApp", "Phone"]),
    text: z.string().trim().min(1).max(2000),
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
    ]),
    id: z.string().regex(/^ZK-[A-F0-9]+$/),
    revision: z.int().positive(),
  }),
  z.object({
    type: z.literal("stock"),
    event,
    dish: z.enum(names),
    available: z.int().nonnegative(),
    expected: z.int().nonnegative(),
  }),
]);
function local(req: Request) {
  const host = req.headers.get("host") ?? "";
  return (
    /^(127\.0\.0\.1|localhost)(:\d+)?$/.test(host) &&
    (req.method === "GET" ||
      (req.headers.get("origin") === "http://" + host &&
        req.headers.get("content-type") === "application/json"))
  );
}
function access(req: Request, input?: z.infer<typeof action>) {
  if (!local(req)) return new Response(null, { status: 403 });
  const store = openDemo(
    basename(process.cwd()) === "web" ? resolve("..") : process.cwd(),
  );
  try {
    if (!store.stock().roti)
      return Response.json(
        {
          error:
            "Run npm run demo:reset in the project directory to seed the menu.",
        },
        { status: 503 },
      );
    let reply = "";
    if (input?.type === "message")
      reply = customer(
        store,
        "demo:" + input.contact,
        input.event,
        input.text,
        input.channel,
      );
    if (input?.type === "staff")
      reply = staff(
        store,
        input.event,
        [input.command, input.id, "v" + input.revision].join(" "),
      );
    if (input?.type === "stock")
      reply = staff(
        store,
        input.event,
        "stock " + input.dish + " " + input.available,
        input.expected,
      );
    return Response.json(
      store.transaction(() => ({
        orders: store.list(),
        stock: store.stock(),
        reply,
      })),
      { headers: { "Cache-Control": "no-store" } },
    );
  } finally {
    store.db.close();
  }
}
export function GET(req: Request) {
  return access(req);
}
export async function POST(req: Request) {
  if (!local(req)) return new Response(null, { status: 403 });
  const input = action.safeParse(await req.json().catch(() => null));
  if (!input.success)
    return Response.json(
      { error: "Check your input and try again." },
      { status: 400 },
    );
  return access(req, input.data);
}
