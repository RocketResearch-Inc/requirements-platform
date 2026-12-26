import Link from "next/link";

export default function NotFound() {
  return (
    <div className="mx-auto max-w-lg rounded-2xl border border-slate-800 bg-[#111725] p-8 text-center shadow-xl">
      <p className="font-mono text-xs font-semibold uppercase tracking-wider text-slate-400">404 · Not Found</p>
      <h1 className="mt-2 text-2xl font-bold text-slate-100">We couldn’t find that page</h1>
      <p className="mt-2 text-sm text-slate-400">
        This link may be outdated, or the project may be private and require an invitation.
      </p>
      <div className="mt-6 flex flex-wrap items-center justify-center gap-3">
        <Link
          href="/"
          className="rounded-lg bg-gradient-to-r from-sky-400 to-emerald-400 px-4 py-2 text-sm font-bold text-slate-950"
        >
          Back to Feed
        </Link>
        <Link
          href="/account"
          className="rounded-lg border border-slate-700 bg-slate-900 px-4 py-2 text-sm font-semibold text-slate-200 hover:border-sky-400/50"
        >
          My Account
        </Link>
      </div>
    </div>
  );
}
