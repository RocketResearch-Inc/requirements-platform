"use client";

import { useState } from "react";
import { avatarProfilePreview, AVATAR_CONTEXT_LIMIT } from "@/lib/ai/avatar-context";
import { useRouter } from "next/navigation";
import { Dices, Sparkles } from "lucide-react";
import { ThemeToggle } from "@/components/ThemeToggle";
import { UserAvatar } from "@/components/UserAvatar";
import {
  AVATAR_PRESET_IDS,
  isSafeAvatarPngDataUrl,
  parseAvatarPreset,
} from "@/lib/profile-service";

interface ProfileSettingsPanelProps {
  initialUsername: string | null;
  initialName: string | null;
  initialBio: string | null;
  initialImage?: string | null;
  aiPixelArtEnabled?: boolean;
  isProActive?: boolean;
  aiRequirePro?: boolean;
  contextPolicy?: string;
  aiPixelArtMonthlyLimit?: number;
}

const RETRO_AVATAR_PALETTES = [
  { name: "Arcade Cyan", bg: "#0b1120", frame: "#1e293b", fill: "#0f172a", primary: "#38bdf8", secondary: "#34d399", highlight: "#f8fafc" },
  { name: "Synth Violet", bg: "#120c24", frame: "#2e1065", fill: "#1e1b4b", primary: "#a78bfa", secondary: "#f472b6", highlight: "#fef08a" },
  { name: "Emerald CRT", bg: "#0c1914", frame: "#14532d", fill: "#052e16", primary: "#34d399", secondary: "#fbbf24", highlight: "#ecfdf5" },
  { name: "Sunset Ember", bg: "#1c120c", frame: "#431407", fill: "#29150c", primary: "#fb923c", secondary: "#38bdf8", highlight: "#fff7ed" },
] as const;

function renderRetroAvatarDataUrl(seedText: string, paletteIdx: number): string | null {
  if (typeof document === "undefined") return null;
  const canvas = document.createElement("canvas");
  canvas.width = 128;
  canvas.height = 128;
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;

  let hash = 2166136261;
  for (let i = 0; i < seedText.length; i++) {
    hash ^= seedText.charCodeAt(i);
    hash = Math.imul(hash, 16777619) >>> 0;
  }
  const palette = RETRO_AVATAR_PALETTES[Math.abs(paletteIdx) % RETRO_AVATAR_PALETTES.length]!;
  const cell = 8; // 16x16 grid scaled 8x = 128x128

  for (let y = 0; y < 16; y++) {
    for (let x = 0; x < 8; x++) {
      let color: string;
      if (y === 0 || y === 15 || x === 0) {
        color = palette.bg;
      } else if (y === 1 || y === 14 || x === 1) {
        color = palette.frame;
      } else if (y === 2 || y === 13 || x === 2) {
        color = palette.fill;
      } else {
        const bitIndex = ((y - 3) * 5 + (x - 3)) % 29;
        const active = ((hash >>> bitIndex) & 1) === 1 || (x === 7 && (y === 6 || y === 7 || y === 8));
        if (!active) color = palette.fill;
        else if (y <= 5) color = palette.highlight;
        else if ((x + y) % 2 === 0) color = palette.primary;
        else color = palette.secondary;
      }
      ctx.fillStyle = color;
      ctx.fillRect(x * cell, y * cell, cell, cell);
      ctx.fillRect((15 - x) * cell, y * cell, cell, cell);
    }
  }
  const dataUrl = canvas.toDataURL("image/png");
  return isSafeAvatarPngDataUrl(dataUrl) ? dataUrl : null;
}

export function ProfileSettingsPanel({
  initialUsername,
  initialName,
  initialBio,
  initialImage = null,
  aiPixelArtEnabled = false,
  isProActive = false,
  aiRequirePro = true,
  contextPolicy,
  aiPixelArtMonthlyLimit = 2,
}: ProfileSettingsPanelProps) {
  const router = useRouter();
  const [username, setUsername] = useState(initialUsername ?? "");
  const [name, setName] = useState(initialName ?? "");
  const [bio, setBio] = useState(initialBio ?? "");
  const [image, setImage] = useState<string>(initialImage ?? "");
  const [customUrl, setCustomUrl] = useState<string>(
    initialImage && !parseAvatarPreset(initialImage) && !isSafeAvatarPngDataUrl(initialImage)
      ? initialImage
      : "",
  );
  const [showPixelStudio, setShowPixelStudio] = useState(false);
  const [pixelPaletteIdx, setPixelPaletteIdx] = useState(0);
  const [pixelRollCount, setPixelRollCount] = useState(0);
  const [aiAvatarPrompt, setAiAvatarPrompt] = useState("");
  const [editedContext, setEditedContext] = useState<string | null>(null);
  const [confirmed, setConfirmed] = useState(false);
  function resetContext() {
    setEditedContext(null);
    setConfirmed(false);
  }
  const [generatingAvatar, setGeneratingAvatar] = useState(false);
  const [avatarArtError, setAvatarArtError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const previewLabel = username.trim() || name.trim() || "member";
  const hasPixelArtAvatar = isSafeAvatarPngDataUrl(image);
  const preview = contextPolicy ? avatarProfilePreview(username, name, bio) : "";
  const context = (editedContext ?? preview).trim();
  const subject = aiAvatarPrompt.trim() || (context && confirmed ? "Retro emblem" : "");
  const styleHint = RETRO_AVATAR_PALETTES[pixelPaletteIdx]!.name;
  const canUseAiAvatar = aiPixelArtEnabled && (!aiRequirePro || isProActive);

  function handleRollInstantPixelAvatar(nextPaletteIdx = pixelPaletteIdx) {
    setAvatarArtError(null);
    const nextRoll = pixelRollCount + 1;
    resetContext();
    setPixelRollCount(nextRoll);
    const seed = `${aiAvatarPrompt.trim() || previewLabel}-${nextRoll}-${Date.now()}`;
    const dataUrl = renderRetroAvatarDataUrl(seed, nextPaletteIdx);
    if (!dataUrl) {
      setAvatarArtError("Could not create 8-bit avatar in this browser.");
      return;
    }
    setImage(dataUrl);
    setCustomUrl("");
    setNotice("8-bit avatar preview updated. Click Save Profile to keep it.");
  }

  async function handleGenerateAiAvatar() {
    setAvatarArtError(null);
    if (!canUseAiAvatar || saving || generatingAvatar) return;
    setConfirmed(false);
    if (subject.length < 3) {
      setAvatarArtError("Enter at least 3 characters describing the 8-bit avatar you want.");
      return;
    }
    setGeneratingAvatar(true);
    try {
      const res = await fetch("/api/ai/pixel-art", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          mode: "avatar",
          title: subject.slice(0, 120),
          styleHint,
          ...(context && confirmed
            ? { profileContext: context, confirmedNonPersonal: true, contextPolicy }
            : {}),
          visibility: "PUBLIC",
        }),
      });
      const json = (await res.json().catch(() => null)) as {
        image?: { dataUrl: string };
        error?: string;
      } | null;
      if (!res.ok || !json?.image?.dataUrl || !isSafeAvatarPngDataUrl(json.image.dataUrl)) {
        setAvatarArtError(json?.error ?? "Could not generate an 8-bit avatar right now.");
        return;
      }
      setImage(json.image.dataUrl);
      setCustomUrl("");
      setNotice("AI 8-bit avatar preview ready. Click Save Profile to keep it.");
    } catch {
      setAvatarArtError("Network error while generating 8-bit avatar.");
    } finally {
      setGeneratingAvatar(false);
    }
  }

  async function handleSave(e: React.FormEvent) {
    e.preventDefault();
    if (saving || generatingAvatar) return;
    resetContext();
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

      <form onSubmit={handleSave}>
        <fieldset disabled={saving || generatingAvatar} className="grid min-w-0 gap-4 sm:grid-cols-2">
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
            <button
              type="button"
              onClick={() => { resetContext(); setShowPixelStudio((prev) => !prev); }}
              aria-expanded={showPixelStudio}
              aria-pressed={hasPixelArtAvatar}
              className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs font-semibold transition ${
                hasPixelArtAvatar || showPixelStudio
                  ? "border-emerald-400/60 bg-emerald-400/15 text-emerald-200"
                  : "border-slate-700 bg-slate-900 text-emerald-300 hover:border-emerald-400/50"
              }`}
            >
              <Sparkles size={13} aria-hidden="true" />
              <span>8-Bit Art</span>
            </button>
          </div>

          {showPixelStudio && (
            <div
              aria-label="8-bit profile avatar creator"
              className="space-y-3 rounded-xl border border-emerald-400/30 bg-[#0d111a] p-3.5 text-xs"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="font-semibold text-emerald-200">Create 8-Bit Profile Art</span>
                <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label="8-bit color palette">
                  {RETRO_AVATAR_PALETTES.map((pal, idx) => (
                    <button
                      key={pal.name}
                      type="button"
                      onClick={() => { setConfirmed(false); setPixelPaletteIdx(idx); }}
                      aria-pressed={pixelPaletteIdx === idx}
                      className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] transition ${
                        pixelPaletteIdx === idx
                          ? "border-emerald-400/60 bg-emerald-400/15 text-emerald-200"
                          : "border-slate-700 bg-slate-900 text-slate-400 hover:text-slate-200"
                      }`}
                    >
                      <span
                        aria-hidden="true"
                        className="inline-block h-2.5 w-2.5 rounded-full"
                        style={{ backgroundColor: pal.primary }}
                      />
                      <span>{pal.name}</span>
                    </button>
                  ))}
                </div>
              </div>

              {canUseAiAvatar && preview && (
                <div className="space-y-1.5 text-slate-300">
                  <label htmlFor="avatar-context">Optional profile text · edit for this request only</label>
                  <textarea
                    id="avatar-context"
                    rows={3}
                    maxLength={AVATAR_CONTEXT_LIMIT}
                    value={editedContext ?? preview}
                    onChange={(e) => { setEditedContext(e.target.value); setConfirmed(false); }}
                    className="w-full rounded-lg border border-slate-700 bg-[#07090e] px-3 py-2 text-slate-100"
                  />
                  <label className="flex items-center gap-2">
                    <input type="checkbox" checked={confirmed} disabled={!context}
                      onChange={(e) => setConfirmed(e.target.checked)} />
                    <span>I confirm this text is non-personal and agree to share it with AI once.</span>
                  </label>
                </div>
              )}
              <div className="flex flex-wrap items-center gap-2">
                <input
                  id="profile-pixel-art-prompt"
                  aria-label={canUseAiAvatar ? "Avatar idea" : "Local emblem seed"}
                  onKeyDown={(e) => { if (e.key === "Enter") e.preventDefault(); }}
                  type="text"
                  value={aiAvatarPrompt}
                  onChange={(e) => { setConfirmed(false); setAiAvatarPrompt(e.target.value); }}
                  maxLength={120}
                  disabled={generatingAvatar}
                  placeholder={
                    canUseAiAvatar
                      ? "Describe an 8-bit icon (e.g. cyan pixel cat, retro rocket)..."
                      : "Optional seed word for instant 8-bit emblem..."
                  }
                  className="min-w-0 flex-1 rounded-lg border border-slate-700 bg-[#07090e] px-2.5 py-1.5 text-xs text-slate-100 focus:border-emerald-400 focus:outline-none"
                />
                {canUseAiAvatar && (
                  <button
                    type="button"
                    onClick={handleGenerateAiAvatar}
                    disabled={generatingAvatar || subject.length < 3}
                    className="inline-flex shrink-0 items-center gap-1.5 rounded-lg bg-gradient-to-r from-emerald-400 to-sky-400 px-3 py-1.5 text-xs font-bold text-slate-950 transition hover:brightness-105 disabled:opacity-50"
                  >
                    <Sparkles size={13} aria-hidden="true" />
                    <span>{generatingAvatar ? "Drawing..." : "Generate with AI"}</span>
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => handleRollInstantPixelAvatar(pixelPaletteIdx)}
                  disabled={generatingAvatar}
                  className="inline-flex shrink-0 items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs font-semibold text-slate-200 transition hover:border-emerald-400/50 disabled:opacity-50"
                >
                  <Dices size={13} aria-hidden="true" />
                  <span>Roll Instant 8-Bit</span>
                </button>
              </div>

              <p className="text-[11px] text-slate-400">
                Instant is local. {canUseAiAvatar && <>AI shares your {aiPixelArtMonthlyLimit}/30-day art limit. Omit sensitive or confidential details. </>}
                Saved avatars can appear publicly.{" "}
                <a href="/terms" target="_blank" rel="noopener noreferrer" className="underline">Terms of Use</a>
                {" · "}<a href="/privacy" target="_blank" rel="noopener noreferrer" className="underline">Privacy</a>
              </p>

              {avatarArtError && (
                <p role="alert" className="text-xs text-rose-300">
                  {avatarArtError}
                </p>
              )}
            </div>
          )}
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
            onChange={(e) => { resetContext(); setUsername(e.target.value); }}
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
            onChange={(e) => { resetContext(); setName(e.target.value); }}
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
            onChange={(e) => { resetContext(); setBio(e.target.value); }}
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
        </fieldset>
      </form>
    </section>
  );
}
