"use client";

import { useEffect, useState } from "react";

export interface InviteSummaryItem {
  id: string;
  email: string | null;
  sharePath: string;
  expiresAt: string | null;
  revokedAt: string | null;
  createdAt: string;
  unavailableInBeta?: boolean;
  pending?: boolean;
  accessDays?: number;
}

interface PrivateInviteManagerProps {
  slug: string;
  appUrl: string;
  initialInvites: InviteSummaryItem[];
  restrictedBeta?: boolean;
  selfEnrollBeta?: boolean;
}

export function PrivateInviteManager({
  slug,
  appUrl,
  initialInvites,
  restrictedBeta = false,
  selfEnrollBeta = false,
}: PrivateInviteManagerProps) {
  const [invites, setInvites] = useState<InviteSummaryItem[]>(initialInvites);
  const [recipient, setRecipient] = useState("");
  const [expiresInDays, setExpiresInDays] = useState<string>("30");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const [clock, setClock] = useState<number | null>(null);
  useEffect(() => {
    setClock(Date.now());
    const timer = window.setInterval(() => setClock(Date.now()), 30000);
    return () => window.clearInterval(timer);
  }, []);

  async function handleCreateInvite(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    setMessage(null);

    const parsedDays = expiresInDays.trim() ? Number(expiresInDays) : undefined;
    try {
      const res = await fetch(`/api/projects/${encodeURIComponent(slug)}/invites`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          ...(recipient.trim() ? { recipient: recipient.trim() } : {}),
          ...(parsedDays && Number.isInteger(parsedDays) ? { expiresInDays: parsedDays } : {}),
        }),
      });
      const json = (await res.json()) as {
        invite?: Omit<InviteSummaryItem, "sharePath">;
        sharePath?: string;
        error?: string;
        errors?: string[];
      };

      if (!res.ok || !json.invite || !json.sharePath) {
        setError(json.error ?? json.errors?.join(" ") ?? "Could not invite user.");
        return;
      }

      const item: InviteSummaryItem = {
        ...json.invite,
        sharePath: json.sharePath,
      };
      setInvites((prev) => [item, ...prev]);
      setRecipient("");
      setMessage(
        "Invitation added. Once signed in with that account, they will see this private project in their Account and Notifications, or can open the project link directly.",
      );
    } catch {
      setError("Network error while creating invite.");
    } finally {
      setBusy(false);
    }
  }

  async function handleRevoke(inviteId: string) {
    setError(null);
    try {
      const res = await fetch(
        `/api/projects/${encodeURIComponent(slug)}/invites/${encodeURIComponent(inviteId)}`,
        { method: "DELETE" },
      );
      const json = (await res.json()) as { invite?: { revokedAt: string | null }; error?: string };
      if (!res.ok) {
        setError(json.error ?? "Could not revoke invite.");
        return;
      }
      setInvites((prev) =>
        prev.map((inv) =>
          inv.id === inviteId
            ? { ...inv, revokedAt: json.invite?.revokedAt ?? new Date().toISOString() }
            : inv,
        ),
      );
      setMessage("Invitation revoked.");
    } catch {
      setError("Network error while revoking invite.");
    }
  }

  async function copyShareUrl(sharePath: string) {
    const fullUrl = `${appUrl.replace(/\/+$/, "")}${sharePath}`;
    try {
      await navigator.clipboard.writeText(fullUrl);
      setMessage("Project link copied.");
    } catch {
      setMessage(`Project URL: ${fullUrl}`);
    }
  }

  const requireRecipient = restrictedBeta || selfEnrollBeta;

  return (
    <section className="rounded-2xl border border-slate-800 bg-[#111725] p-6">
      <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="text-base font-bold text-slate-100">Invited Contributors</h2>
          <p className="text-xs text-slate-400">
            This project is private and hidden from public feeds. Invite specific people by email address or{" "}
            <code>@username</code> to view the spec and submit solutions.
          </p>
        </div>
        <span className="rounded-full border border-slate-700 bg-slate-900 px-2.5 py-0.5 font-mono text-[11px] text-slate-300">
          PRIVATE
        </span>
      </div>

      {message && (
        <div
          role="status"
          className="mb-3 rounded-lg border border-emerald-400/35 bg-emerald-400/10 px-3 py-2 text-xs text-emerald-200"
        >
          {message}
        </div>
      )}
      {error && (
        <div
          role="alert"
          className="mb-3 rounded-lg border border-rose-400/35 bg-rose-400/10 px-3 py-2 text-xs text-rose-200"
        >
          {error}
        </div>
      )}

      <form onSubmit={handleCreateInvite} className="grid gap-3 sm:grid-cols-[1fr_140px_auto]">
        <input
          type="text"
          required={requireRecipient}
          value={recipient}
          onChange={(e) => setRecipient(e.target.value)}
          aria-label="Invitee email or @username"
          placeholder={
            requireRecipient
              ? "Email address or @username"
              : "Email, @username, or leave blank for shareable link"
          }
          className="rounded-lg border border-slate-700 bg-[#07090e] px-3 py-2 text-sm text-slate-100 focus:border-sky-400 focus:outline-none"
        />
        <input
          type="number"
          min={1}
          max={365}
          value={expiresInDays}
          onChange={(e) => setExpiresInDays(e.target.value)}
          placeholder="Expires (days)"
          aria-label="Expiration in days"
          className="rounded-lg border border-slate-700 bg-[#07090e] px-3 py-2 text-sm text-slate-100 focus:border-sky-400 focus:outline-none"
        />
        <button
          type="submit"
          disabled={busy}
          className="rounded-lg bg-gradient-to-r from-sky-400 to-emerald-400 px-4 py-2 text-xs font-bold text-slate-950 disabled:opacity-60"
        >
          {busy ? "Inviting..." : "Invite User"}
        </button>
      </form>

      <div className="mt-5 space-y-2">
        {invites.length === 0 ? (
          <p className="text-xs text-slate-500">No collaborators invited yet.</p>
        ) : (
          invites.map((inv) => {
            const isRevoked = Boolean(inv.revokedAt);
            const expired = !!inv.expiresAt && clock !== null && Date.parse(inv.expiresAt) <= clock;
            return (
              <div
                key={inv.id}
                className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-800 bg-[#0d111a] px-3.5 py-2.5 text-xs"
              >
                <div className="space-y-0.5">
                  <div className="font-semibold text-slate-200">
                    {inv.email
                      ? `Invited: ${inv.email}`
                      : restrictedBeta
                        ? "Legacy invite link"
                        : "Shareable invite link"}
                    {isRevoked && (
                      <span className="ml-2 rounded-full bg-rose-500/15 px-2 py-0.5 font-mono text-[10px] text-rose-300">
                        REVOKED
                      </span>
                    )}
                  </div>
                  <div className="font-mono text-[11px] text-slate-500">
                    {expired
                      ? "Expired"
                      : inv.unavailableInBeta
                        ? "Inactive for this cohort."
                        : inv.sharePath}
                    {inv.expiresAt ? ` · expires ${inv.expiresAt.slice(0, 10)}` : ""}
                  </div>
                </div>
                {!isRevoked && (
                  <div className="flex items-center gap-2">
                    {(!inv.expiresAt || clock !== null) && !expired && !inv.unavailableInBeta && (
                      <button
                        type="button"
                        onClick={() =>
                          inv.expiresAt && Date.parse(inv.expiresAt) <= Date.now()
                            ? setError("This invitation has expired.")
                            : copyShareUrl(inv.sharePath)
                        }
                        className="rounded-md border border-slate-700 bg-slate-900 px-2.5 py-1 font-semibold text-slate-200 hover:border-sky-400/50"
                      >
                        Copy Project Link
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => handleRevoke(inv.id)}
                      className="rounded-md border border-rose-500/35 bg-rose-500/10 px-2.5 py-1 font-semibold text-rose-300 hover:bg-rose-500/20"
                    >
                      Revoke
                    </button>
                  </div>
                )}
              </div>
            );
          })
        )}
      </div>
    </section>
  );
}
