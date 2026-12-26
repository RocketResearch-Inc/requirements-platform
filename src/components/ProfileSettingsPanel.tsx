"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { ThemeToggle } from "@/components/ThemeToggle";
import { UserAvatar } from "@/components/UserAvatar";
import { AVATAR_PRESET_IDS, parseAvatarPreset } from "@/lib/profile-service";

interface ProfileSettingsPanelProps {
  initialUsername: string | null;
  initialName: string | null;
  initialBio: string | null;
  initialImage?: string | null;
}

export function ProfileSettingsPanel({
  initialUsername,
  initialName,
  initialBio,
  initialImage = null,
}: ProfileSettingsPanelProps) {
  const router = useRouter();
  const [username, setUsername] = useState(initialUsername ?? "");
  const [name, setName] = useState(initialName ?? "");
  const [bio, setBio] = useState(initialBio ?? "");
  const [image, setImage] = useState<string>(initialImage ?? "");
  const [customUrl, setCustomUrl] = useState<string>(
    initialImage && !parseAvatarPreset(initialImage) ? initialImage : "",
  );
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const previewLabel = username.trim() || name.trim() || "member";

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
          image: image.trim() || null,
        }),
      });
      const json = (await res.json().catch(() => ({}))) as {
        profile?: { username: string | null; name: string | null; bio: string | null; image?: string | null };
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
        setImage(json.profile.image ?? "");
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
    <section className="space-y-5 rounded-2xl border border-slate-800 bg-[#111725] p-5">
      <div className="flex flex-wrap items-center justify-between gap-4 border-b border-slate-800 pb-4">
        <div className="flex items-center gap-3">
          <UserAvatar image={image || null} label={previewLabel} size="lg" />
          <div className="space-y-0.5">
            <h2 className="font-mono text-xs font-semibold uppercase tracking-wider text-slate-400">
              Profile, Icon &amp; Appearance
            </h2>
            <p className="text-xs text-slate-400">
              Customize your @username, user icon, bio, and color theme.
            </p>
          </div>
        </div>
        <div className="flex flex-col items-start gap-1 sm:items-end">
          <span className="font-mono text-[11px] text-slate-400">Theme</span>
          <ThemeToggle />
        </div>
      </div>

      {notice && (
        <p
          role="status"
          className="rounded-lg border border-emerald-400/35 bg-emerald-400/10 px-3 py-2 text-xs text-emerald-200"
        >
          {notice}
        </p>
      )}
      {error && (
        <p
          role="alert"
          className="rounded-lg border border-rose-400/35 bg-rose-400/10 px-3 py-2 text-xs text-rose-200"
        >
          {error}
        </p>
      )}

      <form onSubmit={handleSave} className="grid gap-4 sm:grid-cols-2">
        <div className="space-y-2 sm:col-span-2">
          <span className="block text-xs font-semibold text-slate-300">User Icon / Avatar</span>
          <div className="flex flex-wrap items-center gap-2" role="group" aria-label="Choose a user icon">
            <button
              type="button"
              onClick={() => {
                setImage("");
                setCustomUrl("");
              }}
              aria-pressed={!image}
              className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs transition ${
                !image
                  ? "border-sky-400/60 bg-sky-400/15 text-sky-200"
                  : "border-slate-700 bg-slate-900 text-slate-300 hover:border-sky-400/40"
              }`}
            >
              <UserAvatar image={null} label={previewLabel} size="xs" />
              Initials
            </button>
            {AVATAR_PRESET_IDS.map((presetId) => {
              const value = `preset:${presetId}`;
              const active = image === value;
              return (
                <button
                  key={presetId}
                  type="button"
                  onClick={() => {
                    setImage(value);
                    setCustomUrl("");
                  }}
                  aria-pressed={active}
                  aria-label={`${presetId} icon`}
                  title={presetId}
                  className={`inline-flex items-center gap-1.5 rounded-full border px-2 py-1 text-xs capitalize transition ${
                    active
                      ? "border-sky-400/60 bg-sky-400/15 text-sky-200"
                      : "border-slate-700 bg-slate-900 text-slate-300 hover:border-sky-400/40"
                  }`}
                >
                  <UserAvatar image={value} label={previewLabel} size="xs" />
                  <span>{presetId}</span>
                </button>
              );
            })}
          </div>
          <div className="pt-1">
            <label htmlFor="profile-avatar-url" className="mb-1 block text-[11px] text-slate-400">
              Or paste an HTTPS image URL (optional)
            </label>
            <input
              id="profile-avatar-url"
              type="url"
              value={customUrl}
              onChange={(e) => {
                const val = e.target.value;
                setCustomUrl(val);
                setImage(val.trim());
              }}
              maxLength={500}
              placeholder="https://..."
              className="w-full rounded-lg border border-slate-700 bg-[#07090e] px-3 py-1.5 text-xs text-slate-100"
            />
          </div>
        </div>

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
