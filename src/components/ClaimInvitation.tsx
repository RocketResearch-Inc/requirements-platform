"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";

interface Review { id: string; inviter: string; accessDays: number; claimUntil: string }

export function ClaimInvitation({ email }: { email: string }) {
  const router = useRouter();
  const [code, setCode] = useState("");
  const [review, setReview] = useState<Review | null>(null);
  const [message, setMessage] = useState("");
  const [project, setProject] = useState("");
  const [busy, setBusy] = useState(false);

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    setProject("");
    setMessage("");
    try {
      const response = await fetch("/api/account/invitations", {
        method: "POST", cache: "no-store", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ code: code.trim(), action: review ? "accept" : "inspect", id: review?.id }),
      });
      if (!response.ok) {
        setReview(null);
        setMessage(response.status === 429 ? "Too many attempts. Please wait before trying again."
          : response.status >= 500 ? "Confirmation unavailable. Refresh Account before trying again."
          : "Invitation unavailable. Check the code and Google account, or request a new code.");
        return;
      }
      const result = await response.json();
      if (!review) {
        setReview(result);
        return;
      }
      if (result.accepted !== true) throw new Error("No confirmation");
      setCode("");
      setReview(null);
      setProject(result.slug);
      setMessage("Invitation accepted. Find the project under Private Projects Shared With Me.");
      router.refresh();
    } catch {
      setReview(null);
      setMessage("Confirmation unavailable. Refresh Account before trying again.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <section id="invitations" className="space-y-3 rounded-2xl border border-slate-700 p-5">
      <h2 className="font-semibold">Join a private project</h2>
      <p className="text-sm">Signed in as {email}. If the invitation was sent to a different Google address, sign out and switch accounts.</p>
      <form onSubmit={submit} autoComplete="off" className="space-y-3">
        {!review ? (
          <label className="block">Invitation code
            <input type="password" autoComplete="off" required disabled={busy} maxLength={43} minLength={43}
              value={code} onChange={event => setCode(event.target.value.trim())}
              className="ml-2 rounded border border-slate-500 bg-transparent p-2" />
          </label>
        ) : (
          <p>{review.inviter} invited you for {review.accessDays} days. Accept by {review.claimUntil}.
            Accepting shares your verified email and acceptance with the project owner.
            An existing code grant for this project will be replaced. Decline if you do not recognize the sender.</p>
        )}
        <button type="submit" disabled={busy} className="rounded-lg bg-sky-300 px-4 py-2 font-bold text-slate-950">
          {busy ? "Checking…" : review ? "Accept invitation" : "Review invitation"}
        </button>
        {review && <button type="button" disabled={busy} className="ml-4 underline" onClick={() => {
          setCode(""); setReview(null); setMessage("No access granted. The code can still be used until it expires or is cancelled.");
        }}>Cancel</button>}
      </form>
      <p role="status">{message}</p>
      {project && <a className="underline" href={`/projects/${encodeURIComponent(project)}`}>Open project</a>}
    </section>
  );
}
