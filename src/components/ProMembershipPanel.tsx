"use client";

import { buildSavedFilterHref } from "@/lib/feed-query";
import { buildProposalDeepLink } from "@/lib/account-summary";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { Bookmark, CreditCard, Download, ExternalLink, Pin, Sparkles, Trash2 } from "lucide-react";

export interface SavedFilterView {
  id: string;
  name: string;
  query: string | null;
  tags: string[];
  sort: string;
  href: string;
}

export interface PinnableAcceptedSolutionView {
  id: string;
  projectSlug: string;
  projectTitle: string;
  summary: string;
}

interface ProMembershipPanelProps {
  isProActive: boolean;
  accountTier: "FREE" | "PRO" | "OFFICIAL";
  showProBadge: boolean;
  pinnedSolutionId: string | null;
  initialFilters: SavedFilterView[];
  pinnableSolutions: PinnableAcceptedSolutionView[];
  rewardsEnabled: boolean;
  proBillingEnabled?: boolean;
  proAnnualPriceLabel?: string;
  hasStripeCustomer?: boolean;
  checkoutStatus?: "returned" | "cancelled" | null;
  topupStatus?: "returned" | "cancelled" | null;
  discoveryBonusCredits?: number;
  discoveryTopupConfig?: {
    enabled: boolean;
    creditsPerDollar: number;
    minDollars: number;
    maxDollars: number;
  };
  aiSpecAssistEnabled?: boolean;
  aiPixelArtEnabled?: boolean;
  aiSpecMonthlyLimit?: number;
  aiPixelArtMonthlyLimit?: number;
}

export function ProMembershipPanel({
  isProActive,
  accountTier,
  showProBadge: initialShowProBadge,
  pinnedSolutionId: initialPinnedId,
  initialFilters,
  pinnableSolutions,
  rewardsEnabled,
  proBillingEnabled = false,
  proAnnualPriceLabel = "$10/year",
  hasStripeCustomer = false,
  checkoutStatus = null,
  topupStatus = null,
  discoveryBonusCredits = 0,
  discoveryTopupConfig,
  aiSpecAssistEnabled = false,
  aiPixelArtEnabled = false,
  aiSpecMonthlyLimit = 12,
  aiPixelArtMonthlyLimit = 2,
}: ProMembershipPanelProps) {
  const router = useRouter();
  const [filters, setFilters] = useState<SavedFilterView[]>(initialFilters);
  const [name, setName] = useState("");
  const [query, setQuery] = useState("");
  const [tagsInput, setTagsInput] = useState("");
  const [sort, setSort] = useState("trending");
  const [showProBadge, setShowProBadge] = useState(initialShowProBadge);
  const [pinnedId, setPinnedId] = useState<string>(initialPinnedId ?? "");
  const [busy, setBusy] = useState(false);
  const minTopupDollars = discoveryTopupConfig?.minDollars ?? 5;
  const maxTopupDollars = discoveryTopupConfig?.maxDollars ?? 100;
  const creditsPerDollar = discoveryTopupConfig?.creditsPerDollar ?? 10;
  const [topupDollarsInput, setTopupDollarsInput] = useState(String(minTopupDollars));
  const parsedTopupDollars = /^\d+$/.test(topupDollarsInput.trim())
    ? Number.parseInt(topupDollarsInput.trim(), 10)
    : Number.NaN;
  const validTopupDollars =
    Number.isSafeInteger(parsedTopupDollars) &&
    parsedTopupDollars >= minTopupDollars &&
    parsedTopupDollars <= maxTopupDollars;
  const [notice, setNotice] = useState<string | null>(
    topupStatus === "returned"
      ? "Returned from Stripe Checkout. Discovery bonus credits appear automatically once Stripe confirms your payment."
      : topupStatus === "cancelled"
        ? "Top-up checkout was cancelled. No charge was made."
        : checkoutStatus === "returned"
          ? "Returned from Stripe Checkout. Pro Membership utilities activate automatically once Stripe confirms your payment."
          : checkoutStatus === "cancelled"
            ? "Stripe Checkout was cancelled. No charge was made."
            : null,
  );
  const [error, setError] = useState<string | null>(null);

  async function handleStartTopupCheckout() {
    if (!validTopupDollars) {
      setError(`Choose a whole-dollar top-up amount between $${minTopupDollars} and $${maxTopupDollars}.`);
      return;
    }
    setError(null);
    setNotice(null);
    setBusy(true);
    try {
      const res = await fetch("/api/billing/topup", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ dollars: parsedTopupDollars, returnPath: "/account" }),
      });
      const json = (await res.json().catch(() => ({}))) as { checkoutUrl?: string; error?: string };
      if (!res.ok || !json.checkoutUrl) {
        setError(json.error ?? "Could not start Stripe Checkout for top-up credits.");
        return;
      }
      window.location.assign(json.checkoutUrl);
    } catch {
      setError("Network error starting Stripe Checkout.");
    } finally {
      setBusy(false);
    }
  }

  async function handleStartProCheckout() {
    setError(null);
    setNotice(null);
    setBusy(true);
    try {
      const res = await fetch("/api/billing/checkout", { method: "POST" });
      const json = (await res.json().catch(() => ({}))) as { checkoutUrl?: string; error?: string };
      if (!res.ok || !json.checkoutUrl) {
        setError(json.error ?? "Could not start Stripe Checkout.");
        return;
      }
      window.location.assign(json.checkoutUrl);
    } catch {
      setError("Network error starting Stripe Checkout.");
    } finally {
      setBusy(false);
    }
  }

  async function handleOpenBillingPortal() {
    setError(null);
    setNotice(null);
    setBusy(true);
    try {
      const res = await fetch("/api/billing/portal", { method: "POST" });
      const json = (await res.json().catch(() => ({}))) as { portalUrl?: string; error?: string };
      if (!res.ok || !json.portalUrl) {
        setError(json.error ?? "Could not open Stripe Customer Portal.");
        return;
      }
      window.location.assign(json.portalUrl);
    } catch {
      setError("Network error opening Stripe Customer Portal.");
    } finally {
      setBusy(false);
    }
  }

  async function handleCreateFilter(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setNotice(null);
    setBusy(true);
    try {
      const res = await fetch("/api/account/saved-filters", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name, query, tags: tagsInput, sort }),
      });
      const json = (await res.json()) as {
        filter?: { id: string; name: string; query: string | null; tags: string[]; sort: string };
        error?: string;
      };
      if (!res.ok || !json.filter) {
        setError(json.error ?? "Could not save filter.");
        return;
      }
      const f = json.filter;
      const href = buildSavedFilterHref(f);
      setFilters((prev) => [{ ...f, href }, ...prev]);
      setName("");
      setQuery("");
      setTagsInput("");
      setSort("trending");
      setNotice(`Saved filter "${f.name}".`);
      router.refresh();
    } catch {
      setError("Network error creating saved filter.");
    } finally {
      setBusy(false);
    }
  }

  async function handleDeleteFilter(filterId: string) {
    setError(null);
    setNotice(null);
    setBusy(true);
    try {
      const res = await fetch(`/api/account/saved-filters/${encodeURIComponent(filterId)}`, {
        method: "DELETE",
      });
      if (!res.ok) {
        const json = (await res.json().catch(() => ({}))) as { error?: string };
        setError(json.error ?? "Could not delete filter.");
        return;
      }
      setFilters((prev) => prev.filter((f) => f.id !== filterId));
      setNotice("Saved filter deleted.");
      router.refresh();
    } catch {
      setError("Network error deleting saved filter.");
    } finally {
      setBusy(false);
    }
  }

  async function handleToggleBadge(nextValue: boolean) {
    setError(null);
    setNotice(null);
    setBusy(true);
    try {
      const res = await fetch("/api/account/preferences", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ showProBadge: nextValue }),
      });
      const json = (await res.json().catch(() => ({}))) as { showProBadge?: boolean; error?: string };
      if (!res.ok) {
        setError(json.error ?? "Could not update badge preference.");
        return;
      }
      setShowProBadge(Boolean(json.showProBadge));
      setNotice(nextValue ? "Pro Supporter badge enabled." : "Pro Supporter badge hidden.");
      router.refresh();
    } catch {
      setError("Network error updating badge preference.");
    } finally {
      setBusy(false);
    }
  }

  async function handleSavePinned(nextId: string) {
    setError(null);
    setNotice(null);
    setBusy(true);
    try {
      const res = await fetch("/api/account/pinned-solution", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ solutionId: nextId || null }),
      });
      const json = (await res.json().catch(() => ({}))) as { pinnedSolutionId?: string | null; error?: string };
      if (!res.ok) {
        setError(json.error ?? "Could not update pinned solution.");
        return;
      }
      setPinnedId(json.pinnedSolutionId ?? "");
      setNotice(json.pinnedSolutionId ? "Pinned public accepted solution updated." : "Pinned solution cleared.");
      router.refresh();
    } catch {
      setError("Network error updating pinned solution.");
    } finally {
      setBusy(false);
    }
  }

  const activePinned = pinnableSolutions.find((s) => s.id === pinnedId) ?? null;

  return (
    <section
      aria-label="Pro Membership utilities"
      className="space-y-4 rounded-2xl border border-slate-800 bg-[#111725] p-6"
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <span className="inline-flex items-center gap-1 rounded-full border border-sky-400/35 bg-sky-400/10 px-2.5 py-0.5 font-mono text-[11px] font-semibold text-sky-200">
              <Sparkles size={12} aria-hidden="true" />
              Pro Membership Utilities
            </span>
            <span className="rounded-full border border-slate-700 bg-slate-900 px-2 py-0.5 font-mono text-[11px] text-slate-300">
              {isProActive
                ? accountTier === "OFFICIAL"
                  ? "ACTIVE (OFFICIAL + PRO UTILITIES)"
                  : "ACTIVE PRO SUPPORTER"
                : "FREE ACCOUNT"}
            </span>
          </div>
          <p className="text-xs leading-relaxed text-slate-400">
            You can post requirements, star projects, pledge services and propose solutions for free.
            Every account gets one vote per project.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {proBillingEnabled && hasStripeCustomer && (
            <button
              type="button"
              disabled={busy}
              onClick={handleOpenBillingPortal}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs font-semibold text-slate-100 hover:border-sky-400/50 disabled:opacity-60"
            >
              <CreditCard size={14} aria-hidden="true" />
              Manage Billing
              <ExternalLink size={12} aria-hidden="true" />
            </button>
          )}
          {isProActive && (
            <a
              href="/api/account/watchlist/export"
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs font-semibold text-slate-100 hover:border-sky-400/50"
            >
              <Download size={14} aria-hidden="true" />
              Export Watchlist JSON
            </a>
          )}
        </div>
      </div>

      {notice && (
        <div role="status" className="rounded-lg border border-emerald-400/35 bg-emerald-400/10 px-3 py-2 text-xs text-emerald-200">
          {notice}
        </div>
      )}
      {error && (
        <div role="alert" className="rounded-lg border border-rose-400/35 bg-rose-400/10 px-3 py-2 text-xs text-rose-200">
          {error}
        </div>
      )}

      {!isProActive ? (
        <div className="space-y-3 rounded-xl border border-dashed border-slate-700 bg-[#0d111a] p-4 text-xs text-slate-300">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <div className="font-semibold text-slate-100">Pro Membership ({proAnnualPriceLabel})</div>
              <p className="mt-0.5 leading-relaxed text-slate-400">
                {proBillingEnabled
                  ? "Optional supporter membership billed securely via Stripe. Cancel anytime in the Customer Portal. Core participation stays free with equal 1-account = 1-vote ranking."
                  : "These tools require an active Pro or Official membership. Live billing is currently disabled on this deployment."}
              </p>
            </div>
            {proBillingEnabled && (
              <button
                type="button"
                disabled={busy}
                onClick={handleStartProCheckout}
                className="inline-flex items-center gap-1.5 rounded-lg bg-gradient-to-r from-sky-400 to-emerald-400 px-3.5 py-2 text-xs font-bold text-slate-950 transition hover:brightness-105 disabled:opacity-60"
              >
                <Sparkles size={14} aria-hidden="true" />
                Upgrade to Pro ({proAnnualPriceLabel})
              </button>
            )}
          </div>
          {discoveryBonusCredits > 0 && (
            <div className="rounded-lg border border-emerald-400/30 bg-emerald-400/10 px-3 py-2 text-[11px] text-emerald-200">
              You have <strong>{discoveryBonusCredits}</strong> retained discovery bonus{" "}
              {discoveryBonusCredits === 1 ? "credit" : "credits"} on this account. Renew Pro to use them.
            </div>
          )}
          <ul className="grid gap-2 pt-1 text-slate-300 sm:grid-cols-2">
            <li className="rounded-lg border border-slate-800 bg-[#111725] p-3">
              <strong className="block text-slate-100">Saved Multi-Tag Feed Filters</strong>
              <span className="text-[11px] text-slate-400">Save and jump to topic + keyword feed views.</span>
            </li>
            <li className="rounded-lg border border-slate-800 bg-[#111725] p-3">
              <strong className="block text-slate-100">Authorized Watchlist JSON Export</strong>
              <span className="text-[11px] text-slate-400">Export your starred specs (excludes revoked private specs).</span>
            </li>
            <li className="rounded-lg border border-slate-800 bg-[#111725] p-3">
              <strong className="block text-slate-100">Pinned Public Accepted Showcase</strong>
              <span className="text-[11px] text-slate-400">Highlight one of your own public requester-accepted solutions.</span>
            </li>
            <li className="rounded-lg border border-slate-800 bg-[#111725] p-3">
              <strong className="block text-slate-100">Labeled Pro Badge &amp; Featured Slot</strong>
              <span className="text-[11px] text-slate-400">Clearly separated from organic 1-account = 1-vote counts.</span>
            </li>
            {(aiSpecAssistEnabled || aiPixelArtEnabled) && (
              <li className="rounded-lg border border-sky-400/25 bg-sky-400/5 p-3 sm:col-span-2">
                <strong className="block text-sky-200">
                  {aiSpecAssistEnabled ? "AI Spec Assistant" : ""}{aiSpecAssistEnabled && aiPixelArtEnabled ? " & " : ""}{aiPixelArtEnabled ? "8-Bit Art" : ""}
                </strong>
                <span className="text-[11px] text-slate-300">
                  Includes up to {aiSpecAssistEnabled ? `${aiSpecMonthlyLimit} AI spec expansions` : ""}
                  {aiSpecAssistEnabled && aiPixelArtEnabled ? " and " : ""}
                  {aiPixelArtEnabled ? `${aiPixelArtMonthlyLimit} 8-bit project artworks` : ""} per rolling 30 days, subject to shared daily capacity.
                </span>
              </li>
            )}
          </ul>
        </div>
      ) : (
        <div className="space-y-5">
          {(aiSpecAssistEnabled || aiPixelArtEnabled) && (
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-sky-400/25 bg-sky-400/5 p-4 text-xs">
              <div className="space-y-0.5">
                <div className="inline-flex items-center gap-1.5 font-semibold text-sky-200">
                  <Sparkles size={13} aria-hidden="true" />
                  <span>{aiSpecAssistEnabled ? "AI Spec Assistant" : ""}{aiSpecAssistEnabled && aiPixelArtEnabled ? " & " : ""}{aiPixelArtEnabled ? "8-Bit Art" : ""} Active</span>
                </div>
                <p className="text-[11px] text-slate-300">
                  Your Pro membership includes up to {aiSpecAssistEnabled ? `${aiSpecMonthlyLimit} spec expansions` : ""}
                  {aiSpecAssistEnabled && aiPixelArtEnabled ? " and " : ""}
                  {aiPixelArtEnabled ? `${aiPixelArtMonthlyLimit} retro 8-bit artworks` : ""} per rolling 30 days, subject to shared daily capacity.
                </p>
              </div>
              <Link
                href="/projects/new"
                className="rounded-lg border border-sky-400/40 bg-sky-400/15 px-3 py-1.5 font-semibold text-sky-200 hover:border-sky-400/70"
              >
                Open Composer →
              </Link>
            </div>
          )}
          {(discoveryTopupConfig?.enabled || discoveryBonusCredits > 0) && (
            <div className="space-y-3 rounded-xl border border-emerald-400/25 bg-emerald-400/5 p-4 text-xs">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="space-y-0.5">
                  <div className="inline-flex items-center gap-1.5 font-semibold text-emerald-200">
                    <CreditCard size={13} aria-hidden="true" />
                    <span>Discovery Credit Top-Ups</span>
                  </div>
                  <p className="text-[11px] text-slate-300">
                    Bonus balance:{" "}
                    <strong className="text-emerald-200">
                      {discoveryBonusCredits} credit{discoveryBonusCredits === 1 ? "" : "s"}
                    </strong>{" "}
                    Credits do not expire. They require active Pro or Official access and are used only when you choose a paid search. Shared daily limits apply only to included runs. Short-term request limits still apply.
                  </p>
                </div>
                {discoveryTopupConfig?.enabled && (
                  <span className="rounded-full border border-emerald-400/30 bg-emerald-400/10 px-2.5 py-0.5 font-mono text-[11px] text-emerald-200">
                    {creditsPerDollar} credits / $1 · ${minTopupDollars} min
                  </span>
                )}
              </div>
              {discoveryTopupConfig?.enabled && (
                <div className="flex flex-wrap items-end gap-2">
                  <div className="flex items-center gap-1.5">
                    {[5, 10, 20]
                      .filter((amt) => amt >= minTopupDollars && amt <= maxTopupDollars)
                      .map((amt) => (
                        <button
                          key={amt}
                          type="button"
                          disabled={busy}
                          onClick={() => setTopupDollarsInput(String(amt))}
                          className={`rounded-lg border px-2.5 py-1 font-mono text-[11px] font-semibold transition ${
                            parsedTopupDollars === amt
                              ? "border-emerald-400 bg-emerald-400/20 text-emerald-100"
                              : "border-slate-700 bg-slate-900 text-slate-300 hover:border-emerald-400/50"
                          }`}
                        >
                          ${amt} ({amt * creditsPerDollar})
                        </button>
                      ))}
                  </div>
                  <label className="flex items-center gap-1.5 font-mono text-[11px] text-slate-300">
                    <span>Custom $</span>
                    <input
                      type="number"
                      min={minTopupDollars}
                      max={maxTopupDollars}
                      step={1}
                      inputMode="numeric"
                      aria-label="Top-up amount in USD"
                      value={topupDollarsInput}
                      onChange={(e) => setTopupDollarsInput(e.target.value)}
                      className="w-20 rounded-lg border border-slate-700 bg-slate-950 px-2 py-1 text-slate-100 focus:border-emerald-400 focus:outline-none"
                    />
                  </label>
                  <button
                    type="button"
                    disabled={busy || !validTopupDollars}
                    onClick={handleStartTopupCheckout}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-emerald-400/40 bg-emerald-400/15 px-3 py-1.5 font-semibold text-emerald-100 hover:border-emerald-400/70 disabled:opacity-50"
                  >
                    <CreditCard size={12} aria-hidden="true" />
                    {validTopupDollars
                      ? `Add +${parsedTopupDollars * creditsPerDollar} credits ($${parsedTopupDollars})`
                      : `Min $${minTopupDollars}`}
                  </button>
                </div>
              )}
            </div>
          )}
          {/* 1. Saved Multi-Tag & Query Filters */}
          <div className="space-y-3 rounded-xl border border-slate-800 bg-[#0d111a] p-4">
            <div className="flex items-center gap-1.5 font-mono text-xs font-semibold uppercase tracking-wider text-slate-300">
              <Bookmark size={14} aria-hidden="true" />
              Saved Feed Filters ({filters.length})
            </div>

            {filters.length > 0 && (
              <ul className="space-y-2">
                {filters.map((f) => (
                  <li
                    key={f.id}
                    className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-slate-800 bg-[#111725] px-3 py-2 text-xs"
                  >
                    <div className="space-y-0.5">
                      <Link href={f.href} className="font-semibold text-sky-300 hover:underline">
                        {f.name}
                      </Link>
                      <div className="font-mono text-[11px] text-slate-400">
                        sort: {f.sort}
                        {f.query ? ` · q: "${f.query}"` : ""}
                        {f.tags.length > 0 ? ` · tags: ${f.tags.map((t) => `#${t}`).join(" ")}` : ""}
                      </div>
                    </div>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => handleDeleteFilter(f.id)}
                      aria-label={`Delete saved filter ${f.name}`}
                      className="inline-flex items-center gap-1 rounded border border-rose-500/35 bg-rose-500/10 px-2 py-1 text-[11px] font-semibold text-rose-300 hover:bg-rose-500/20 disabled:opacity-50"
                    >
                      <Trash2 size={12} aria-hidden="true" />
                      Remove
                    </button>
                  </li>
                ))}
              </ul>
            )}

            <form onSubmit={handleCreateFilter} className="grid gap-2.5 sm:grid-cols-4">
              <input
                type="text"
                required
                minLength={2}
                maxLength={60}
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="Filter name (e.g. Civic Transit)"
                aria-label="Saved filter name"
                className="rounded-lg border border-slate-700 bg-[#07090e] px-2.5 py-1.5 text-xs text-slate-100"
              />
              <input
                type="text"
                maxLength={120}
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Keyword (optional)"
                aria-label="Saved filter search keyword"
                className="rounded-lg border border-slate-700 bg-[#07090e] px-2.5 py-1.5 text-xs text-slate-100"
              />
              <input
                type="text"
                value={tagsInput}
                onChange={(e) => setTagsInput(e.target.value)}
                placeholder="Match all tags (comma-separated)"
                aria-label="Match all saved filter tags, separated by commas"
                className="rounded-lg border border-slate-700 bg-[#07090e] px-2.5 py-1.5 text-xs text-slate-100"
              />
              <div className="flex gap-2">
                <select
                  value={sort}
                  onChange={(e) => setSort(e.target.value)}
                  aria-label="Saved filter sort order"
                  className="flex-1 rounded-lg border border-slate-700 bg-[#07090e] px-2 py-1.5 text-xs text-slate-100"
                >
                  <option value="trending">Trending</option>
                  <option value="top">Most Voted</option>
                  <option value="newest">Newest</option>
                  {rewardsEnabled && <option value="rewards">With Rewards</option>}
                </select>
                <button
                  type="submit"
                  disabled={busy}
                  className="rounded-lg bg-gradient-to-r from-sky-400 to-emerald-400 px-3 py-1.5 text-xs font-bold text-slate-950 disabled:opacity-50"
                >
                  Save
                </button>
              </div>
            </form>
          </div>

          {/* 2. Pinned Public Requester-Accepted Solution Showcase */}
          <div className="space-y-2.5 rounded-xl border border-slate-800 bg-[#0d111a] p-4">
            <div className="flex items-center gap-1.5 font-mono text-xs font-semibold uppercase tracking-wider text-slate-300">
              <Pin size={14} aria-hidden="true" />
              Pinned Public Accepted Solution Showcase
            </div>
            <p className="text-[11px] text-slate-400">
              Choose one of your accepted public solutions. A link appears beside your name on project pages
              and proposals that people can view.
            </p>
            {pinnableSolutions.length === 0 && !pinnedId ? (
              <p className="text-xs text-slate-500">
                No public requester-accepted solutions yet to pin.
              </p>
            ) : (
              <div className="flex flex-wrap items-center gap-2">
                <select
                  value={pinnedId}
                  onChange={(e) => handleSavePinned(e.target.value)}
                  disabled={busy}
                  aria-label="Select pinned public accepted solution"
                  className="min-w-[240px] flex-1 rounded-lg border border-slate-700 bg-[#07090e] px-3 py-1.5 text-xs text-slate-100"
                >
                  <option value="">None pinned</option>
                  {pinnedId && !activePinned && <option value={pinnedId}>Unavailable · clear this pin</option>}
                  {pinnableSolutions.map((sol) => (
                    <option key={sol.id} value={sol.id}>
                      {sol.projectTitle} — {sol.summary.slice(0, 60)}
                    </option>
                  ))}
                </select>
                {activePinned && (
                  <Link
                    href={buildProposalDeepLink(activePinned.projectSlug, activePinned.id)}
                    className="rounded-lg border border-emerald-400/40 bg-emerald-400/10 px-2.5 py-1.5 text-xs font-semibold text-emerald-200 hover:bg-emerald-400/20"
                  >
                    View Pinned →
                  </Link>
                )}
              </div>
            )}
          </div>

          {/* 3. Optional Transparent Pro Supporter Badge Toggle */}
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-800 bg-[#0d111a] p-4">
            <div className="space-y-0.5">
              <div className="text-xs font-semibold text-slate-100">Display Pro Supporter Badge</div>
              <p className="text-[11px] text-slate-400">
                This label is separate from earned completion counts. Hiding it leaves Official status, pinned links and sponsored placements visible.
              </p>
            </div>
            <label className="inline-flex cursor-pointer items-center gap-2 text-xs text-slate-200">
              <input
                type="checkbox"
                aria-label="Display Pro Supporter badge"
                checked={showProBadge}
                disabled={busy}
                onChange={(e) => handleToggleBadge(e.target.checked)}
                className="h-4 w-4 rounded border-slate-600 bg-slate-900 accent-sky-400"
              />
              <span>{showProBadge ? "Visible" : "Hidden"}</span>
            </label>
          </div>
        </div>
      )}
    </section>
  );
}
