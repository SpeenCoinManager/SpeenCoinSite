// app/page.tsx
import { cookies } from "next/headers";
import LockScreen from "./LockScreen";
import PortalLoader from "./PortalLoader";
import { isValidUnlockToken, UNLOCK_COOKIE_NAME } from "./portalAuth";

export default async function Home() {
  const cookieStore = await cookies();
  const unlocked = isValidUnlockToken(cookieStore.get(UNLOCK_COOKIE_NAME)?.value);

  return unlocked ? <PortalLoader /> : <LockScreen />;
}
