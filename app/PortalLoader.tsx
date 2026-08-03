// app/PortalLoader.tsx
"use client";

import dynamic from "next/dynamic";

const Portal = dynamic(() => import("./Portal"), {
  ssr: false,
  loading: () => (
    <div className="flex items-center justify-center min-h-screen bg-zinc-50 dark:bg-black text-zinc-500 text-sm">
      Loading Speen Portal...
    </div>
  ),
});

export default function PortalLoader() {
  return <Portal />;
}
