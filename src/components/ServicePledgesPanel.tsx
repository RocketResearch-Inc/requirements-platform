"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { ReportButton } from "@/components/ReportButton";
import type { ServicePledgeStatus } from "@/lib/service-pledges-service";

export interface ServicePledgePanelItem {
  id: string;
  donorId: string;
  donorLabel: string;
  serviceName: string;
  scopeSummary: string;
  quotaLabel: string;
  delegationNotes: string | null;
  status: ServicePledgeStatus;
  expiresAt: string | null;
  createdAt: string;
}

interface ServicePledgesPanelProps {
  slug: string;
  inviteToken?: string | null;
  appName?: string;
  projectStatus: string;
  currentUserId: string | null;
  isAuthenticated: boolean;
  pledges: ServicePledgePanelItem[];
}

const PLEDGE_BADGE: Record<ServicePledgeStatus, { label: string; className: string }> = {
  PLEDGED: {
    label: "PLEDGED (NON-BINDING)",
    className: "border-cyan-400/40 bg-cyan-400/10 text-cyan-200",
  },
  DELEGATED_DIRECTLY: {
    label: "DIRECTLY DELEGATED OFF-PLATFORM",
    className: "border-emerald-400/45 bg-emerald-400/15 text-emerald-200",
  },
  WITHDRAWN: {
    label: "WITHDRAWN",
    className: "border-slate-800 bg-slate-900 text-slate-500",
  },
  EXPIRED: {
    label: "EXPIRED",
    className: "border-amber-400/35 bg-amber-400/10 text-amber-300",
  },
};

export function ServicePledgesPanel({
  slug,
  inviteToken,
  appName = "This platform",
  projectStatus,
  currentUserId,
  isAuthenticated,
  pledges,
}: ServicePledgesPanelProps) {
  const router = useRouter();
  const [showForm, setShowForm] = useState(false);
  const [serviceName, setServiceName] = useState("");
  const [scopeSummary, setScopeSummary] = useState("");
  const [quotaLabel, setQuotaLabel] = useState("");
  const [delegationNotes, setDelegationNotes] = useState("");
  const [expiresInDays, setExpiresInDays] = useState("30");
  const [busy, setBusy] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const canPledge = isAuthenticated && (projectStatus === "OPEN" || projectStatus === "EVALUATING");

  async function handleCreatePledge(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    setNotice(null);

    const parsedDays = expiresInDays.trim() ? Number.parseInt(expiresInDays, 10) : undefined;
    try {
      const qs = inviteToken ? `?invite=${encodeURIComponent(inviteToken)}` : "";
      const res = await fetch(`/api/projects/${encodeURIComponent(slug)}/pledges${qs}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          serviceName,
          scopeSummary,
          quotaLabel,
          delegationNotes,
          ...(parsedDays && Number.isInteger(parsedDays) ? { expiresInDays: parsedDays } : {}),
        }),
      });
      const json = (await res.json()) as { error?: string; errors?: string[] };
      if (!res.ok) {
        setError(json.error ?? json.errors?.join(" ") ?? "Could not post service pledge.");
        return;
      }
      setServiceName("");
      setScopeSummary("");
      setQuotaLabel("");
      setDelegationNotes("");
      setShowForm(false);
      setNotice("Zero-custody service pledge posted. Coordinate any real access directly off-platform.");
      router.refresh();
    } catch {
      setError("Network error while posting service pledge.");
    } finally {
      setBusy(false);
    }
  }

  async function handleTransition(pledgeId: string, action: "MARK_DELEGATED" | "WITHDRAW") {
    setBusyId(pledgeId);
    setError(null);
    setNotice(null);
    try {
      const qs = inviteToken ? `?invite=${encodeURIComponent(inviteToken)}` : "";
      const res = await fetch(
        `/api/projects/${encodeURIComponent(slug)}/pledges/${encodeURIComponent(pledgeId)}${qs}`,
        {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ action }),
        },
      );
      const json = (await res.json()) as { error?: string };
      if (!res.ok) {
        setError(json.error ?? "Could not update service pledge.");
        return;
      }
      setNotice(
        action === "MARK_DELEGATED"
          ? `Marked as directly delegated off-platform (no credentials stored on ${appName}).`
          : "Service pledge withdrawn.",
      );
      router.refresh();
    } catch {
      setError("Network error while updating service pledge.");
    } finally {
      setBusyId(null);
    }
  }

  return (
    <section
      id="service-pledges"
      className="space-y-4 rounded-2xl border border-slate-800 bg-[#111725] p-6"
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="font-mono text-xs font-semibold uppercase tracking-wider text-slate-400">
              Service Pledges ({pledges.length})
            </h2>
            <span className="rounded-full border border-dashed border-cyan-400/50 bg-cyan-400/10 px-2 py-0.5 font-mono text-[10px] font-semibold text-cyan-200">
              ZERO CUSTODY · DIRECT DELEGATION
            </span>
          </div>
          <p className="max-w-2xl text-xs leading-relaxed text-slate-400">
            Donors can pledge arbitrary services (hosting, databases, APIs, compute, or AI quotas) to help implement
            this spec. <strong className="text-slate-300">Pledges do not guarantee access.</strong> {appName} never
            receives, stores, proxies, or displays real keys—donors and implementers arrange scoped delegation directly
            off-platform.
          </p>
        </div>

        {canPledge && (
          <button
            type="button"
            onClick={() => {
              setShowForm((v) => !v);
              setError(null);
            }}
            className="shrink-0 rounded-lg border border-cyan-400/40 bg-cyan-400/10 px-3 py-1.5 text-xs font-semibold text-cyan-200 hover:bg-cyan-400/20"
          >
            {showForm ? "Close Form" : "+ Pledge a Service"}
          </button>
        )}
      </div>

      {notice && (
        <div
          role="status"
          className="rounded-lg border border-emerald-400/35 bg-emerald-400/10 px-3 py-2 text-xs text-emerald-200"
        >
          {notice}
        </div>
      )}
      {error && (
        <div
          role="alert"
          className="rounded-lg border border-rose-400/35 bg-rose-400/10 px-3 py-2 text-xs text-rose-200"
        >
          {error}
        </div>
      )}

      {showForm && canPledge && (
        <form
          onSubmit={handleCreatePledge}
          className="space-y-3 rounded-xl border border-cyan-400/30 bg-[#0d111a] p-4"
        >
          <div className="rounded-lg border border-amber-400/35 bg-amber-400/10 px-3 py-2 text-[11px] text-amber-200">
            <strong>Never paste API keys, tokens, or secrets here.</strong> Describe only the service, intended scope,
            and cap you are willing to delegate directly to a chosen implementer off-platform.
          </div>

          <div className="grid gap-3 sm:grid-cols-2">
            <div>
              <label htmlFor="pledge-service" className="mb-1 block text-xs font-semibold text-slate-300">
                Service Name *
              </label>
              <input
                id="pledge-service"
                value={serviceName}
                onChange={(e) => setServiceName(e.target.value)}
                required
                placeholder="e.g. Managed Postgres Staging, Mapbox, GPU Credits"
                className="w-full rounded-lg border border-slate-700 bg-[#07090e] px-3 py-2 text-xs text-slate-100"
              />
            </div>
            <div>
              <label htmlFor="pledge-quota" className="mb-1 block text-xs font-semibold text-slate-300">
                Estimated Quota / Cap *
              </label>
              <input
                id="pledge-quota"
                value={quotaLabel}
                onChange={(e) => setQuotaLabel(e.target.value)}
                required
                placeholder="e.g. 10k test requests / 30 days, $25 hard spend cap"
                className="w-full rounded-lg border border-slate-700 bg-[#07090e] px-3 py-2 text-xs text-slate-100"
              />
            </div>
          </div>

          <div>
            <label htmlFor="pledge-scope" className="mb-1 block text-xs font-semibold text-slate-300">
              Intended Scope &amp; Conditions *
            </label>
            <input
              id="pledge-scope"
              value={scopeSummary}
              onChange={(e) => setScopeSummary(e.target.value)}
              required
              placeholder="e.g. Read-only staging geocoding endpoint for integration verification"
              className="w-full rounded-lg border border-slate-700 bg-[#07090e] px-3 py-2 text-xs text-slate-100"
            />
          </div>

          <div className="grid gap-3 sm:grid-cols-[1fr_140px]">
            <div>
              <label htmlFor="pledge-notes" className="mb-1 block text-xs font-semibold text-slate-300">
                Direct Delegation Notes (Optional, No Secrets)
              </label>
              <input
                id="pledge-notes"
                value={delegationNotes}
                onChange={(e) => setDelegationNotes(e.target.value)}
                placeholder="e.g. Will issue a scoped sub-key directly once shortlisted"
                className="w-full rounded-lg border border-slate-700 bg-[#07090e] px-3 py-2 text-xs text-slate-100"
              />
            </div>
            <div>
              <label htmlFor="pledge-expiry" className="mb-1 block text-xs font-semibold text-slate-300">
                Expires (Days)
              </label>
              <input
                id="pledge-expiry"
                type="number"
                min={1}
                max={365}
                value={expiresInDays}
                onChange={(e) => setExpiresInDays(e.target.value)}
                className="w-full rounded-lg border border-slate-700 bg-[#07090e] px-3 py-2 text-xs text-slate-100"
              />
            </div>
          </div>

          <div className="flex justify-end gap-2 pt-1">
            <button
              type="button"
              onClick={() => setShowForm(false)}
              className="rounded-md border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs font-semibold text-slate-300"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={busy}
              className="rounded-md bg-gradient-to-r from-cyan-400 to-emerald-400 px-4 py-1.5 text-xs font-bold text-slate-950 disabled:opacity-60"
            >
              {busy ? "Posting..." : "Post Zero-Custody Pledge"}
            </button>
          </div>
        </form>
      )}

      {pledges.length === 0 ? (
        <p className="text-xs text-slate-500">
          No service pledges posted yet. Any signed-in account holder can pledge arbitrary external service support for
          direct off-platform delegation.
        </p>
      ) : (
        <div className="space-y-2.5">
          {pledges.map((pledge) => {
            const isDonor = Boolean(currentUserId && pledge.donorId === currentUserId);
            const badge = PLEDGE_BADGE[pledge.status];
            const isBusy = busyId === pledge.id;

            return (
              <article
                key={pledge.id}
                id={`pledge-${pledge.id}`}
                tabIndex={-1}
                className="scroll-mt-24 target:ring-2 target:ring-sky-400 space-y-2 rounded-xl border border-slate-800 bg-[#0d111a] p-4"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-sm font-bold text-slate-100">{pledge.serviceName}</span>
                    <span className="font-mono text-xs text-slate-400">by @{pledge.donorLabel}</span>
                  </div>
                  <span
                    className={`rounded-full border px-2 py-0.5 font-mono text-[10px] font-semibold ${badge.className}`}
                  >
                    {badge.label}
                  </span>
                </div>

                <div className="text-xs text-slate-300">{pledge.scopeSummary}</div>
                <div className="flex flex-wrap gap-3 font-mono text-[11px] text-slate-400">
                  <span>Cap: {pledge.quotaLabel}</span>
                  {pledge.expiresAt && <span>Expires: {pledge.expiresAt.slice(0, 10)}</span>}
                  <span>No credentials stored on platform</span>
                </div>
                {pledge.delegationNotes && (
                  <p className="text-xs italic text-slate-400">Note: {pledge.delegationNotes}</p>
                )}

                {isAuthenticated && <ReportButton targetType="PLEDGE" targetId={pledge.id} inviteToken={inviteToken} />}
                {isDonor && pledge.status !== "WITHDRAWN" && (
                  <div className="flex flex-wrap justify-end gap-2 border-t border-slate-800 pt-2">
                    {pledge.status === "PLEDGED" && (
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() => handleTransition(pledge.id, "MARK_DELEGATED")}
                        className="rounded-md border border-emerald-400/40 bg-emerald-400/10 px-2.5 py-1 text-xs font-semibold text-emerald-200 hover:bg-emerald-400/20"
                      >
                        Mark Directly Delegated
                      </button>
                    )}
                    <button
                      type="button"
                      disabled={isBusy}
                      onClick={() => handleTransition(pledge.id, "WITHDRAW")}
                      className="rounded-md border border-rose-500/35 bg-rose-500/10 px-2.5 py-1 text-xs font-semibold text-rose-300 hover:bg-rose-500/20"
                    >
                      Withdraw Pledge
                    </button>
                  </div>
                )}
              </article>
            );
          })}
        </div>
      )}
    </section>
  );
}
