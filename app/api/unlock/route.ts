// app/api/unlock/route.ts
import { NextResponse } from "next/server";
import { getUnlockToken, UNLOCK_COOKIE_NAME } from "../../portalAuth";

export async function POST(request: Request) {
  let passcode: string | undefined;
  try {
    ({ passcode } = await request.json());
  } catch {
    return NextResponse.json({ error: "Invalid request." }, { status: 400 });
  }

  // Server-only - no NEXT_PUBLIC_ prefix, so the real passcode never reaches the client bundle.
  const requiredPasscode = process.env.SITE_PASSCODE;
  if (!requiredPasscode) {
    return NextResponse.json({ error: "SITE_PASSCODE is not set in environment variables." }, { status: 500 });
  }

  if (passcode !== requiredPasscode) {
    return NextResponse.json({ error: "Incorrect passcode. Access denied." }, { status: 401 });
  }

  const response = NextResponse.json({ ok: true });
  response.cookies.set(UNLOCK_COOKIE_NAME, getUnlockToken()!, {
    httpOnly: true,
    secure: true,
    sameSite: "lax",
    path: "/",
    maxAge: 60 * 60 * 24 * 30, // 30 days
  });
  return response;
}
