// app/LockScreen.tsx
"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";

export default function LockScreen() {
  const router = useRouter();
  const [passcode, setPasscode] = useState("");
  const [error, setError] = useState("");
  const [isSubmitting, setIsSubmitting] = useState(false);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setIsSubmitting(true);
    setError("");

    try {
      const res = await fetch("/api/unlock", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ passcode }),
      });

      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        setError(data.error || "Incorrect passcode. Access denied.");
        return;
      }

      // Re-runs the server component tree so it re-reads the now-set cookie.
      router.refresh();
    } catch {
      setError("Something went wrong. Please try again.");
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <div className="flex flex-col flex-1 items-center justify-center min-h-screen bg-zinc-50 dark:bg-black p-4 font-sans">
      <main className="flex flex-col items-center justify-center p-8 bg-white dark:bg-zinc-900 rounded-2xl shadow-xl w-full max-w-sm text-center">
        <div className="w-12 h-12 rounded-full bg-indigo-100 dark:bg-indigo-950 flex items-center justify-center text-2xl mb-4">
          🔒
        </div>
        <h1 className="text-xl font-bold text-zinc-900 dark:text-zinc-50 mb-2">Private Portal</h1>
        <p className="text-xs text-zinc-500 dark:text-zinc-400 mb-6">Enter passcode to access portal.</p>

        <form onSubmit={handleSubmit} className="w-full flex flex-col gap-3">
          <input
            type="password"
            placeholder="Enter passcode"
            value={passcode}
            onChange={(e) => setPasscode(e.target.value)}
            className="w-full p-3 text-sm text-center rounded-xl border border-zinc-300 dark:border-zinc-700 bg-zinc-50 dark:bg-black text-zinc-900 dark:text-zinc-100"
            required
          />
          <button
            type="submit"
            disabled={isSubmitting}
            className="w-full py-3 bg-indigo-600 hover:bg-indigo-700 disabled:bg-zinc-400 text-white font-medium text-sm rounded-xl transition-colors shadow-sm"
          >
            {isSubmitting ? "Checking..." : "Enter"}
          </button>
          {error && <p className="text-xs text-red-500 mt-1">{error}</p>}
        </form>
      </main>
    </div>
  );
}
