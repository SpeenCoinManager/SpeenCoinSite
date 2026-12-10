// app/portalAuth.ts
// Server-only. The unlock cookie used to hold the literal string "granted", which anyone
// could set by hand without knowing the passcode. Now it holds an HMAC derived from
// SITE_PASSCODE, so only the server can mint a valid one - and changing the passcode
// automatically logs everyone out.
import { createHmac, timingSafeEqual } from "crypto";

export const UNLOCK_COOKIE_NAME = "portal_unlocked";

export function getUnlockToken(): string | null {
  const passcode = process.env.SITE_PASSCODE;
  if (!passcode) return null;
  return createHmac("sha256", passcode).update("speen-portal-unlock:v1").digest("base64url");
}

export function isValidUnlockToken(value: string | undefined | null): boolean {
  const expected = getUnlockToken();
  if (!expected || !value) return false;
  const a = Buffer.from(value);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

// For route handlers that get a plain Request rather than going through cookies().
export function isRequestUnlocked(request: Request): boolean {
  const cookieHeader = request.headers.get("cookie") || "";
  for (const part of cookieHeader.split(";")) {
    const [rawName, ...rest] = part.trim().split("=");
    if (rawName === UNLOCK_COOKIE_NAME) return isValidUnlockToken(decodeURIComponent(rest.join("=")));
  }
  return false;
}
