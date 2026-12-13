import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import { readServerEnv } from "./env.ts";

const STAFF_COOKIE = "zaika_staff";

function sha256(value: string) {
  return createHash("sha256").update(value, "utf8").digest();
}

export function constantTimeEqual(a: string, b: string): boolean {
  return timingSafeEqual(sha256(a), sha256(b));
}

export function staffAuthConfig(root = process.cwd()) {
  const token = readServerEnv("ZAIKA_STAFF_TOKEN", root);
  const remoteAllowed = readServerEnv("ZAIKA_ALLOW_REMOTE", root) === "1";
  return {
    required: Boolean(token || remoteAllowed),
    configured: Boolean(token),
    remoteAllowed,
  };
}

export function isLoopbackHost(host: string): boolean {
  return /^(127\.0\.0\.1|localhost|\[::1\])(:\d+)?$/i.test(host.trim());
}

export function isAllowedRequest(req: Request, root = process.cwd()): boolean {
  const host = req.headers.get("host") ?? "";
  const loopback = isLoopbackHost(host);
  const remoteAllowed = readServerEnv("ZAIKA_ALLOW_REMOTE", root) === "1";
  if (!loopback && !remoteAllowed) return false;
  if (req.method === "GET") return true;
  const origin = req.headers.get("origin");
  if (origin && origin !== "http://" + host && origin !== "https://" + host)
    return false;
  if (req.method === "DELETE") return true;
  const contentType = req.headers.get("content-type") ?? "";
  return contentType.toLowerCase().startsWith("application/json");
}

export function staffCookieToken(secret: string): string {
  return createHmac("sha256", secret).update("zaika-staff-session").digest("hex");
}

export function buildStaffCookieHeader(
  secret: string,
  maxAgeSeconds = 60 * 60 * 12,
  secure = process.env.VERCEL === "1",
): string {
  const token = staffCookieToken(secret);
  return `${STAFF_COOKIE}=${token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${maxAgeSeconds}${secure ? "; Secure" : ""}`;
}

export function clearStaffCookieHeader(
  secure = process.env.VERCEL === "1",
): string {
  return `${STAFF_COOKIE}=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0${secure ? "; Secure" : ""}`;
}

function readCookie(header: string | null, name: string): string | undefined {
  if (!header) return undefined;
  for (const part of header.split(";")) {
    const idx = part.indexOf("=");
    if (idx <= 0) continue;
    if (part.slice(0, idx).trim() === name) {
      return part.slice(idx + 1).trim();
    }
  }
  return undefined;
}

export function verifyStaffToken(
  candidate: string,
  root = process.cwd(),
): boolean {
  const expected = readServerEnv("ZAIKA_STAFF_TOKEN", root);
  if (!expected || !candidate) return false;
  return constantTimeEqual(candidate.trim(), expected);
}

export function authorizeStaffRequest(
  req: Request,
  root = process.cwd(),
):
  | { ok: true; mode: "local-trusted" | "token" }
  | { ok: false; status: 401 | 403 | 503; error: string } {
  const config = staffAuthConfig(root);
  const secret = readServerEnv("ZAIKA_STAFF_TOKEN", root);
  const host = req.headers.get("host") ?? "";

  if (!config.required) {
    if (!isLoopbackHost(host)) {
      return {
        ok: false,
        status: 403,
        error: "Remote staff access requires authentication.",
      };
    }
    return { ok: true, mode: "local-trusted" };
  }

  if (!secret) {
    return {
      ok: false,
      status: 503,
      error: "Configure ZAIKA_STAFF_TOKEN before enabling remote staff access.",
    };
  }

  const authHeader = req.headers.get("authorization") ?? "";
  const bearer = authHeader.match(/^Bearer\s+(.+)$/i)?.[1]?.trim();
  const headerToken = req.headers.get("x-staff-token")?.trim();
  const cookieToken = readCookie(req.headers.get("cookie"), STAFF_COOKIE);

  if (
    (bearer && constantTimeEqual(bearer, secret)) ||
    (headerToken && constantTimeEqual(headerToken, secret)) ||
    (cookieToken && constantTimeEqual(cookieToken, staffCookieToken(secret)))
  ) {
    return { ok: true, mode: "token" };
  }

  return {
    ok: false,
    status: 401,
    error: "Staff authentication required. Sign in with the cashier token.",
  };
}
