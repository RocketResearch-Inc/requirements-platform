"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";

interface ProfileSettingsPanelProps {
  initialUsername: string | null;
  initialName: string | null;
  initialBio: string | null;
}

export function ProfileSettingsPanel({
  initialUsername,
  initialName,
  initialBio,
}: ProfileSettingsPanelProps) {
  const router = useRouter();
  const [username, setUsername] = useState(initialUsername ?? "");
  const [name, setName] = useState(initialName ?? "");
  const [bio, setBio] = useState(initialBio ?? "");
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function handleSave(e: React.FormEvent) {
    e.preventDefault();
    setSaving(true);
    setNotice(null);
    setError(null);
    try {
      const res = await fetch("/api/account/profile", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          username: username.trim() || null,
          name: name.trim() || null,
          bio: bio.trim() || null,
        }),
      });
      const json = (await res.json().catch(() => ({}))) as {
        profile?: { username: string | null; name: string | null; bio: string | null };
        error?: string;
      };
      if (!res.ok) {
        setError(json.error ?? "Could not save profile.");
        return;
      }
      if (json.profile) {
        setUsername(json.profile.username ?? "");
        setName(json.profile.name ?? "");
        setBio(json.profile.bio ?? "");
      }
      setNotice("Profile updated.");
      router.refresh();
    } catch {
      setError("Network error while saving profile.");
    } finally {
      setSaving(false);
    }
  }

  return (
    <section className="rounded-2xl border border-slate-800 bg-[#111725] p-5">
      <div className="mb-3 space-y-1">
        <h2 className="font-mono text-xs font-semibold uppercase tracking-wider text-slate-400">
          Public Handle &amp; Profile
        </h2>
        <p className="text-xs text-slate-400">
          Choose a clean @username for public projects and proposals instead of your full name.
        </p>
      </div>

      {notice && (
        <p
          role="status"
          className="mb-3 rounded-lg border border-emerald-400/35 bg-emerald-400/10 px-3 py-2 text-xs text-emerald-200"
        >
          {notice}
        </p>
      )}
      {error && (
        <p
          role="alert"
          className="mb-3 rounded-lg border border-rose-400/35 bg-rose-400/10 px-3 py-2 text-xs text-rose-200"
        >
          {error}
        </p>
      )}

      <form onSubmit={handleSave} className="grid gap-3 sm:grid-cols-2">
        <div>
          <label htmlFor="profile-username" className="mb-1 block text-xs font-semibold text-slate-300">
            Username (Handle)
          </label>
          <input
            id="profile-username"
            value={username}
            onChange={(e) => setUsername(e.target.value)}
            maxLength={30}
            placeholder="e.g. alex-dev"
            className="w-full rounded-lg border border-slate-700 bg-[#07090e] px-3 py-1.5 text-sm text-slate-100"
          />
          <p className="mt-1 text-[11px] text-slate-500">2–30 chars: a-z, 0-9, hyphens, underscores.</p>
        </div>

        <div>
          <label htmlFor="profile-name" className="mb-1 block text-xs font-semibold text-slate-300">
            Display Name
          </label>
          <input
            id="profile-name"
            value={name}
            onChange={(e) => setName(e.target.value)}
            maxLength={80}
            placeholder="Optional display name"
            className="w-full rounded-lg border border-slate-700 bg-[#07090e] px-3 py-1.5 text-sm text-slate-100"
          />
        </div>

        <div className="sm:col-span-2">
          <label htmlFor="profile-bio" className="mb-1 block text-xs font-semibold text-slate-300">
            Short Bio (Optional)
          </label>
          <textarea
            id="profile-bio"
            rows={2}
            value={bio}
            onChange={(e) => setBio(e.target.value)}
            maxLength={300}
            placeholder="What kinds of problems or solutions do you focus on?"
            className="w-full rounded-lg border border-slate-700 bg-[#07090e] px-3 py-1.5 text-sm text-slate-100"
          />
        </div>

        <div className="flex justify-end sm:col-span-2">
          <button
            type="submit"
            disabled={saving}
            className="rounded-lg border border-slate-700 bg-slate-900 px-4 py-1.5 text-xs font-semibold text-slate-100 hover:border-sky-400/50 disabled:opacity-60"
          >
            {saving ? "Saving..." : "Save Profile"}
          </button>
        </div>
      </form>
    </section>
  );
}
