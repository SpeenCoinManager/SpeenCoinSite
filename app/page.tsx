// app/page.tsx
import { cookies } from "next/headers";
import LockScreen from "./LockScreen";
import PortalLoader from "./PortalLoader";

export default async function Home() {
  const cookieStore = await cookies();
  const unlocked = cookieStore.get("portal_unlocked")?.value === "granted";

  return unlocked ? <PortalLoader /> : <LockScreen />;
}
