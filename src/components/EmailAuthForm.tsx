"use client";

import { useState } from "react";

interface EmailAuthFormProps {
  returnTo: string;
  initialResetToken?: string | null;
}

type AuthTab = "login" | "register" | "forgot" | "reset";

export function EmailAuthForm({ returnTo, initialResetToken = null }: EmailAuthFormProps) {
  const [tab, setTab] = useState<AuthTab>(initialResetToken ? "reset" : "login");
  const [name, setName] = useState("");
  const [username, setUsername] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [resetToken, setResetToken] = useState(initialResetToken ?? "");
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function handleLogin(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setNotice(null);
    setBusy(true);
    try {
      const res = await fetch("/api/auth/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email, password }),
      });
      const json = (await res.json().catch(() => ({}))) as { ok?: boolean; error?: string };
      if (!res.ok || !json.ok) {
        setError(json.error ?? "Sign-in failed.");
        return;
      }
      window.location.assign(returnTo);
    } catch {
      setError("Network error while signing in.");
    } finally {
      setBusy(false);
    }
  }

  async function handleRegister(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setNotice(null);
    setBusy(true);
    try {
      const res = await fetch("/api/auth/register", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name, username: username.trim() || undefined, email, password }),
      });
      const json = (await res.json().catch(() => ({}))) as { ok?: boolean; message?: string; error?: string };
      if (!res.ok || !json.ok) {
        setError(json.error ?? "Could not complete registration.");
        return;
      }
      setNotice(json.message ?? "Check your inbox for a verification link.");
      setPassword("");
    } catch {
      setError("Network error during registration.");
    } finally {
      setBusy(false);
    }
  }

  async function handleForgot(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setNotice(null);
    setBusy(true);
    try {
      const res = await fetch("/api/auth/forgot-password", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email }),
      });
      const json = (await res.json().catch(() => ({}))) as { ok?: boolean; message?: string; error?: string };
      if (!res.ok || !json.ok) {
        setError(json.error ?? "Could not request password reset.");
        return;
      }
      setNotice(json.message ?? "Check your inbox for a password reset link.");
    } catch {
      setError("Network error requesting password reset.");
    } finally {
      setBusy(false);
    }
  }

  async function handleReset(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setNotice(null);
    setBusy(true);
    try {
      const res = await fetch("/api/auth/reset-password", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ token: resetToken, password }),
      });
      const json = (await res.json().catch(() => ({}))) as { ok?: boolean; message?: string; error?: string };
      if (!res.ok || !json.ok) {
        setError(json.error ?? "Could not reset password.");
        return;
      }
      setNotice(json.message ?? "Password updated. You can now sign in.");
      setPassword("");
      setResetToken("");
      setTab("login");
    } catch {
      setError("Network error resetting password.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="mt-5 space-y-3 border-t border-slate-800 pt-5">
      <div className="flex items-center gap-1 rounded-lg border border-slate-800 bg-[#0d111a] p-1 text-xs">
        <button
          type="button"
          onClick={() => {
            setTab("login");
            setError(null);
          }}
          className={`flex-1 rounded-md px-2.5 py-1.5 font-semibold transition ${
            tab === "login" ? "bg-slate-800 text-slate-100" : "text-slate-400 hover:text-slate-200"
          }`}
        >
          Email Sign In
        </button>
        <button
          type="button"
          onClick={() => {
            setTab("register");
            setError(null);
          }}
          className={`flex-1 rounded-md px-2.5 py-1.5 font-semibold transition ${
            tab === "register" ? "bg-slate-800 text-slate-100" : "text-slate-400 hover:text-slate-200"
          }`}
        >
          Create Account
        </button>
      </div>

      {notice && (
        <p role="status" className="rounded-lg border border-emerald-400/35 bg-emerald-400/10 px-3 py-2 text-xs text-emerald-200">
          {notice}
        </p>
      )}
      {error && (
        <p role="alert" className="rounded-lg border border-rose-400/35 bg-rose-400/10 px-3 py-2 text-xs text-rose-200">
          {error}
        </p>
      )}

      {tab === "login" && (
        <form onSubmit={handleLogin} className="space-y-3">
          <div>
            <label htmlFor="email-login-address" className="block text-xs font-medium text-slate-300">
              Email
            </label>
            <input
              id="email-login-address"
              type="email"
              required
              autoComplete="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              className="mt-1 w-full rounded-lg border border-slate-700 bg-[#07090e] px-3 py-2 text-sm text-slate-100"
            />
          </div>
          <div>
            <label htmlFor="email-login-password" className="block text-xs font-medium text-slate-300">
              Password
            </label>
            <input
              id="email-login-password"
              type="password"
              required
              autoComplete="current-password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              className="mt-1 w-full rounded-lg border border-slate-700 bg-[#07090e] px-3 py-2 text-sm text-slate-100"
            />
          </div>
          <button
            type="submit"
            disabled={busy}
            className="w-full rounded-lg border border-sky-400/40 bg-sky-400/15 px-4 py-2 text-sm font-semibold text-sky-100 transition hover:bg-sky-400/25 disabled:opacity-60"
          >
            {busy ? "Signing in…" : "Sign In with Email"}
          </button>
          <div className="text-right">
            <button
              type="button"
              onClick={() => {
                setTab("forgot");
                setError(null);
              }}
              className="text-xs text-slate-400 underline hover:text-slate-200"
            >
              Forgot password?
            </button>
          </div>
        </form>
      )}

      {tab === "register" && (
        <form onSubmit={handleRegister} className="space-y-3">
          <div>
            <label htmlFor="email-register-name" className="block text-xs font-medium text-slate-300">
              Display name
            </label>
            <input
              id="email-register-name"
              type="text"
              required
              minLength={2}
              maxLength={60}
              autoComplete="name"
              value={name}
              onChange={(e) => setName(e.target.value)}
              className="mt-1 w-full rounded-lg border border-slate-700 bg-[#07090e] px-3 py-2 text-sm text-slate-100"
            />
          </div>
          <div>
            <label htmlFor="email-register-username" className="block text-xs font-medium text-slate-300">
              Username (optional — auto-assigned if blank)
            </label>
            <input
              id="email-register-username"
              type="text"
              maxLength={30}
              autoComplete="username"
              placeholder="e.g. alex-dev"
              value={username}
              onChange={(e) => setUsername(e.target.value)}
              className="mt-1 w-full rounded-lg border border-slate-700 bg-[#07090e] px-3 py-2 text-sm text-slate-100"
            />
          </div>
          <div>
            <label htmlFor="email-register-address" className="block text-xs font-medium text-slate-300">
              Email
            </label>
            <input
              id="email-register-address"
              type="email"
              required
              autoComplete="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              className="mt-1 w-full rounded-lg border border-slate-700 bg-[#07090e] px-3 py-2 text-sm text-slate-100"
            />
          </div>
          <div>
            <label htmlFor="email-register-password" className="block text-xs font-medium text-slate-300">
              Password (12+ characters)
            </label>
            <input
              id="email-register-password"
              type="password"
              required
              minLength={12}
              maxLength={128}
              autoComplete="new-password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              className="mt-1 w-full rounded-lg border border-slate-700 bg-[#07090e] px-3 py-2 text-sm text-slate-100"
            />
          </div>
          <button
            type="submit"
            disabled={busy}
            className="w-full rounded-lg border border-emerald-400/40 bg-emerald-400/15 px-4 py-2 text-sm font-semibold text-emerald-100 transition hover:bg-emerald-400/25 disabled:opacity-60"
          >
            {busy ? "Creating account…" : "Create Account with Email"}
          </button>
          <p className="text-[11px] text-slate-400">
            We will send a verification link to confirm your email before sign-in.
          </p>
        </form>
      )}

      {tab === "forgot" && (
        <form onSubmit={handleForgot} className="space-y-3">
          <div>
            <label htmlFor="email-forgot-address" className="block text-xs font-medium text-slate-300">
              Account email
            </label>
            <input
              id="email-forgot-address"
              type="email"
              required
              autoComplete="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              className="mt-1 w-full rounded-lg border border-slate-700 bg-[#07090e] px-3 py-2 text-sm text-slate-100"
            />
          </div>
          <button
            type="submit"
            disabled={busy}
            className="w-full rounded-lg border border-slate-700 bg-slate-900 px-4 py-2 text-sm font-semibold text-slate-100 hover:border-sky-400/40 disabled:opacity-60"
          >
            {busy ? "Sending reset link…" : "Send Password Reset Link"}
          </button>
        </form>
      )}

      {tab === "reset" && (
        <form onSubmit={handleReset} className="space-y-3">
          <div>
            <label htmlFor="email-reset-password" className="block text-xs font-medium text-slate-300">
              New password (12+ characters)
            </label>
            <input
              id="email-reset-password"
              type="password"
              required
              minLength={12}
              maxLength={128}
              autoComplete="new-password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              className="mt-1 w-full rounded-lg border border-slate-700 bg-[#07090e] px-3 py-2 text-sm text-slate-100"
            />
          </div>
          <button
            type="submit"
            disabled={busy}
            className="w-full rounded-lg border border-emerald-400/40 bg-emerald-400/15 px-4 py-2 text-sm font-semibold text-emerald-100 hover:bg-emerald-400/25 disabled:opacity-60"
          >
            {busy ? "Updating password…" : "Update Password"}
          </button>
        </form>
      )}
    </div>
  );
}
