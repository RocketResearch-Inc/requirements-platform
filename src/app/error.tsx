"use client";

import Link from "next/link";

export default function AppError({ reset }: { error: Error & { digest?: string }; reset: () => void }) {
  return (
    <div
      role="alert"
      className="mx-auto max-w-lg rounded-2xl border border-rose-400/35 bg-[#111725] p-8 text-center shadow-xl"
    >
      <p className="font-mono text-xs font-semibold uppercase tracking-wider text-rose-300">Something went wrong</p>
      <h1 className="mt-2 text-2xl font-bold text-slate-100">Unable to load this view</h1>
      <p className="mt-2 text-sm text-slate-400">
        A temporary error interrupted this page. Try reloading or return to the main feed.
      </p>
      <div className="mt-6 flex flex-wrap items-center justify-center gap-3">
        <button
          type="button"
          onClick={reset}
          className="rounded-lg bg-gradient-to-r from-sky-400 to-emerald-400 px-4 py-2 text-sm font-bold text-slate-950"
        >
          Try again
        </button>
        <Link
          href="/"
          className="rounded-lg border border-slate-700 bg-slate-900 px-4 py-2 text-sm font-semibold text-slate-200 hover:border-sky-400/50"
        >
          Back to Feed
        </Link>
      </div>
    </div>
  );
}
