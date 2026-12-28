"use client";

import { useEffect, useState } from "react";

const button = "rounded-lg bg-sky-300 px-4 py-2 font-semibold text-slate-950 hover:bg-sky-200 disabled:opacity-60";
const field = "w-full rounded-lg border border-slate-600 bg-slate-950 px-3 py-2 text-base text-slate-100";
async function post(payload: Record<string, string>) {
  const response = await fetch("/api/auth/device", {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload), cache: "no-store", redirect: "error",
  });
  if (response.status === 429) throw new Error("Too many requests. Please try again later.");
  if (response.status === 409) throw new Error("Already signed in. Reload this page to continue.");
  if (!response.ok) throw new Error("This request is unavailable or expired. Please start again.");
  return response.json();
}

export function DeviceSignIn({ returnTo }: { returnTo: string }) {
  const [waiting, setWaiting] = useState<{ tab: string; label: string; deadline: number } | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  useEffect(() => {
    if (!waiting) return;
    const timer = window.setTimeout(() => {
      setWaiting(null);
      setMessage("The request expired. Start again to get a new email.");
    }, Math.max(0, waiting.deadline - Date.now()));
    return () => clearTimeout(timer);
  }, [waiting]);

  async function submit(action: "start" | "finish" | "cancel", email = "") {
    setBusy(true);
    setMessage("");
    try {
      if (action === "start") {
        const tab = Array.from(crypto.getRandomValues(new Uint8Array(32)), n => n.toString(16).padStart(2, "0")).join("");
        const data = await post({ action, email, tab });
        if (!/^[A-F0-9]{8}$/.test(data.label)) throw new Error();
        setWaiting({ tab, label: data.label, deadline: Date.now() + 600000 });
      } else if (waiting) {
        const result = await post({ action, tab: waiting.tab });
        if (action === "cancel") { setWaiting(null); return; }
        if (result.pending) setMessage("No approval yet. Check your email and use the original browser tab.");
        else if (result.ok) window.location.replace(returnTo);
      }
    } catch (e) {
      if (action === "cancel") setWaiting(null);
      setMessage(e instanceof Error && /^(Too many|Already signed)/.test(e.message) ? e.message :
        "Couldn’t complete this request. Check your connection or start again.");
    } finally { setBusy(false); }
  }

  return <details className="mt-4 rounded-xl border border-slate-700 bg-slate-900 p-4 text-sm text-slate-200">
    <summary className="cursor-pointer font-semibold text-sky-300">Sign in without a password</summary>
    {waiting ? <div className="mt-3 space-y-3">
      <p role="status">If your account is eligible, check your inbox. Keep this tab open. The request expires in 10 minutes.</p>
      <p>Request label <strong className="ml-2 font-mono text-lg tracking-widest text-slate-100">{waiting.label}</strong></p>
      <p>Open the email on your phone, match this label and approve. Then finish here. Never forward the link.</p>
      <button type="button" className={button} disabled={busy} onClick={() => submit("finish")}>Finish sign-in</button>
      <button type="button" className="ml-4 underline" disabled={busy} onClick={() => submit("cancel")}>Cancel</button>
    </div> : <form className="mt-3 space-y-3" onSubmit={e => {
      e.preventDefault();
      void submit("start", String(new FormData(e.currentTarget).get("email")));
    }}>
      <p>For verified email and password accounts. If you usually sign in with a provider, use that button above.</p>
      <label className="block">Account email<input type="email" name="email" required maxLength={254} autoComplete="email" className={field}/></label>
      <button className={button} disabled={busy}>Email me a sign-in request</button>
    </form>}
    {message && <p className="mt-3" role="status">{message}</p>}
  </details>;
}

export function ApproveDevice() {
  const [proof, setProof] = useState("");
  const [confirmed, setConfirmed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  useEffect(() => {
    const value = window.location.hash.slice(1);
    if (!value) return;
    window.history.replaceState(window.history.state, "", window.location.pathname);
    if (/^[A-F0-9]{8}\.[a-f0-9]{64}\.[a-f0-9]{64}$/.test(value)) setProof(value);
  }, []);
  async function decide(approve: boolean) {
    if (!proof || (approve && !confirmed)) return;
    setBusy(true);
    try {
      const result = await post({ action: approve ? "approve" : "deny", proof });
      if (!result.ok) throw new Error();
      setMessage(approve ? "Approved. Select Finish sign-in in the original browser tab." : "Denied. This request cannot sign in.");
      setProof("");
    } catch {
      setMessage("Couldn’t confirm the request. It may have expired or already been used.");
    } finally { setBusy(false); }
  }
  return <section className="mx-auto my-10 max-w-md space-y-5 rounded-2xl border border-slate-700 bg-slate-900 p-6 text-slate-100">
    <h1 className="text-2xl font-bold">Review browser sign-in</h1>
    {proof ? <>
      <p>Approving gives the requesting browser access to your account, including private projects. This page does not sign you in.</p>
      <p className="rounded-lg bg-slate-950 py-4 text-center font-mono text-2xl tracking-widest">{proof.slice(0, 8).toUpperCase()}</p>
      <p>Only approve a request you started. If the label in your original browser differs or someone asked you to sign them in, deny it.</p>
      <label className="flex items-start gap-3"><input className="mt-1 size-5 shrink-0" type="checkbox" checked={confirmed} onChange={e => setConfirmed(e.target.checked)}/>I requested this sign-in and checked the matching label.</label>
      <button type="button" className={button} disabled={!confirmed || busy} onClick={() => decide(true)}>Approve sign-in</button>
      <button type="button" className="ml-4 underline" disabled={busy} onClick={() => decide(false)}>Deny</button>
    </> : !message && <p>Open the original link in your email to review a request.</p>}
    {message && <p role="status">{message}</p>}
  </section>;
}
