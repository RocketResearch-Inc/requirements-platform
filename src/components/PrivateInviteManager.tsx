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
  const [email, setEmail] = useState("");
  const [expiresInDays, setExpiresInDays] = useState<string>("14");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const [issued, setIssued] = useState<{ id: string; code: string; email: string } | null>(null);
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

    setIssued(null);
    const parsedDays = expiresInDays.trim() ? Number(expiresInDays) : undefined;
    try {
      const res = await fetch(`/api/projects/${encodeURIComponent(slug)}/invites`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          ...(selfEnrollBeta ? { delivery: "code" } : {}),
          ...(email.trim() ? { email: email.trim() } : {}),
          ...(parsedDays && Number.isInteger(parsedDays) ? { expiresInDays: parsedDays } : {}),
        }),
      });
      const json = (await res.json()) as {
        pending?: { id: string; code: string; claimUntil: string; createdAt: string; accessDays: number; retired: string[] };
        invite?: Omit<InviteSummaryItem, "sharePath">;
        sharePath?: string;
        error?: string;
        errors?: string[];
      };

      if (selfEnrollBeta && res.ok && json.pending) {
        const item = json.pending;
        setIssued({ id: item.id, code: item.code, email: email.trim() });
        setInvites(prev => [{ id: item.id, email: null, createdAt: item.createdAt,
          expiresAt: item.claimUntil, sharePath: "/signin", pending: true, accessDays: item.accessDays,
          revokedAt: null }, ...prev.filter(inv => !item.retired.includes(inv.id))]);
        setEmail("");
        setMessage("Code created. No mail was sent. Save the code now and refresh to see the latest list.");
        return;
      }
      if (!res.ok || !json.invite || !json.sharePath) {
        setError(json.error ?? json.errors?.join(" ") ?? "Could not create invite.");
        return;
      }

      const item: InviteSummaryItem = {
        ...json.invite,
        sharePath: json.sharePath,
      };
      setInvites((prev) => [item, ...prev]);
      setEmail("");
      setMessage("Private invite created. Share the link below with intended collaborators.");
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
      setIssued(current => current?.id === inviteId ? null : current);
      setMessage("This invite was revoked. Other grants may still give access.");
    } catch {
      setError("Network error while revoking invite.");
    }
  }

  async function copyShareUrl(sharePath: string) {
    const fullUrl = `${appUrl.replace(/\/+$/, "")}${sharePath}`;
    try {
      await navigator.clipboard.writeText(fullUrl);
      setMessage(sharePath === "/signin" ? "Sign-up link copied. This link grants no project access." : "Link copied.");
    } catch {
      setMessage(`Share URL: ${fullUrl}`);
    }
  }

  return (
    <section className="rounded-2xl border border-slate-800 bg-[#111725] p-6">
      <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="text-base font-bold text-slate-100">Private Access &amp; Invites</h2>
          <p className="text-xs text-slate-400">
            Private projects stay out of public feeds and voting.{" "}
            {selfEnrollBeta
              ? "Enter their Google email, then privately share the sign-up link and one-use code. They have 72 hours to join and accept in Account. Access starts on acceptance and defaults to 14 days. Reissuing cancels the old pending code. Account changes can invalidate a code before expiry. Issue a new one if needed."
              : restrictedBeta
              ? "Enter the recipient’s Google account email. The invite requires a verified account with that address. Copy and send the link yourself."
              : "An email invite requires the matching verified account. Leave the email blank to create a link anyone can open. Copy and send the link yourself."}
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

      {issued && (
        <div className="mb-4 rounded border border-sky-600 p-3">
          <p>For {issued.email} · reference {issued.id.slice(-8)}. This code is shown only now.</p>
          <code className="block break-all select-all">{issued.code}</code>
          <button type="button" className="underline" onClick={() => setIssued(null)}>Hide code</button>
        </div>
      )}
      {selfEnrollBeta && (
        <button type="button" className="mb-3 underline" onClick={() => copyShareUrl("/signin")}>
          Copy sign-up link
        </button>
      )}
      <form onSubmit={handleCreateInvite} className="grid gap-3 sm:grid-cols-[1fr_140px_auto]">
        <input
          type="email"
          required={restrictedBeta}
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          aria-label={restrictedBeta ? "Invitee email" : "Optional invitee email"}
          placeholder={restrictedBeta ? "Recipient’s Google account email" : "Optional email (leave blank for shareable link)"}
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
          {busy ? "Creating..." : selfEnrollBeta ? "Create code" : "Create Invite"}
        </button>
      </form>

      <div className="mt-5 space-y-2">
        {invites.length === 0 ? (
          <p className="text-xs text-slate-500">No private invites created yet.</p>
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
                    {inv.pending ? `Code issued · ${inv.id.slice(-8)} · ${inv.accessDays} days of access` : inv.email ? `Invited: ${inv.email}` : restrictedBeta ? "Older invite link" : "Shareable invite link"}
                    {isRevoked && (
                      <span className="ml-2 rounded-full bg-rose-500/15 px-2 py-0.5 font-mono text-[10px] text-rose-300">
                        REVOKED
                      </span>
                    )}
                  </div>
                  <div className="font-mono text-[11px] text-slate-500">
                    {expired ? "Expired" : inv.unavailableInBeta ? (selfEnrollBeta ? "Inactive. Revoke and reissue after the recipient joins." : "Inactive for this cohort.") : inv.sharePath}
                    {inv.expiresAt ? ` · expires ${inv.expiresAt}` : ""}
                  </div>
                </div>
                {!isRevoked && (
                  <div className="flex items-center gap-2">
                    {(!inv.expiresAt || clock !== null) && !expired && !inv.unavailableInBeta && !inv.pending && (
                      <button
                        type="button"
                        onClick={() => inv.expiresAt && Date.parse(inv.expiresAt) <= Date.now()
                          ? setError("This invitation has expired.") : copyShareUrl(inv.sharePath)}
                        className="rounded-md border border-slate-700 bg-slate-900 px-2.5 py-1 font-semibold text-slate-200 hover:border-sky-400/50"
                      >
                        {selfEnrollBeta ? "Copy account link" : "Copy Link"}
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => handleRevoke(inv.id)}
                      className="rounded-md border border-rose-500/35 bg-rose-500/10 px-2.5 py-1 font-semibold text-rose-300 hover:bg-rose-500/20"
                    >
                      {inv.pending ? "Cancel code" : "Revoke"}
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
