"use client";

import { useState } from "react";
import { avatarProfilePreview, AVATAR_CONTEXT_LIMIT } from "@/lib/ai/avatar-context";
import { RETRO_THEMES } from "@/lib/ai/retro-themes";
import { RETRO_AVATAR_PALETTES } from "@/lib/ai/palettes";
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
  fixedAvatarThemes?: boolean;
  aiPixelArtMonthlyLimit?: number;
}

interface AvatarPreviewCandidate {
  id: string;
  dataUrl: string;
  source: "AI" | "Instant";
  paletteName: string;
}

function formatResetLabel(iso: string | null): string | null {
  if (!iso) return null;
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return null;
  return date.toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
}

function renderRetroAvatarDataUrl(seedText: string, palette: typeof RETRO_AVATAR_PALETTES[number]): string | null {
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

  const cell = 4; // 32x32 grid scaled 4x = 128x128

  for (let y = 0; y < 32; y++) {
    for (let x = 0; x < 16; x++) {
      let color: string;
      if (y <= 1 || y >= 30 || x <= 1) {
        color = palette.bg;
      } else if (y <= 3 || y >= 28 || x <= 3) {
        color = palette.frame;
      } else if (y <= 5 || y >= 26 || x <= 5) {
        color = palette.fill;
      } else {
        const bx = Math.floor((x - 6) / 2);
        const by = Math.floor((y - 6) / 2);
        const bitIndex = (by * 5 + bx) % 29;
        const active = ((hash >>> bitIndex) & 1) === 1 || (bx === 4 && by >= 3 && by <= 6);
        if (!active) color = palette.fill;
        else if (y <= 11) color = palette.highlight;
        else if ((bx + by) % 2 === 0) color = palette.primary;
        else color = palette.secondary;
      }
      ctx.fillStyle = color;
      ctx.fillRect(x * cell, y * cell, cell, cell);
      ctx.fillRect((31 - x) * cell, y * cell, cell, cell);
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
  fixedAvatarThemes = false,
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
  const [avatarQuotaRemaining, setAvatarQuotaRemaining] = useState<number | null>(null);
  const [avatarQuotaLimit, setAvatarQuotaLimit] = useState<number>(aiPixelArtMonthlyLimit);
  const [avatarQuotaResetAt, setAvatarQuotaResetAt] = useState<string | null>(null);
  const [avatarCandidates, setAvatarCandidates] = useState<AvatarPreviewCandidate[]>([]);
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const previewLabel = username.trim() || name.trim() || "member";
  const hasPixelArtAvatar = isSafeAvatarPngDataUrl(image);
  const preview = contextPolicy ? avatarProfilePreview(username, name, bio) : "";
  const context = (editedContext ?? preview).trim();
  const subject = aiAvatarPrompt.trim() || (context && confirmed ? "Retro emblem" : "");
  const themes = fixedAvatarThemes ? RETRO_THEMES.map(({ name, colors }) => ({
    name, bg: colors[0], frame: colors[1], fill: colors[2], primary: colors[7],
    secondary: colors[11], highlight: colors[4], shadow: colors[6],
  })) : RETRO_AVATAR_PALETTES;
  const styleHint = themes[pixelPaletteIdx]!.name;
  const canUseAiAvatar = aiPixelArtEnabled && (!aiRequirePro || isProActive);

  function pushPreviewCandidate(dataUrl: string, source: "AI" | "Instant", paletteName: string) {
    setAvatarCandidates((prev) => {
      const next: AvatarPreviewCandidate = {
        id: `${source}-${Date.now()}-${prev.length}`,
        dataUrl,
        source,
        paletteName,
      };
      return [next, ...prev.filter((item) => item.dataUrl !== dataUrl)].slice(0, 6);
    });
  }

  function handleRollInstantPixelAvatar(nextPaletteIdx = pixelPaletteIdx) {
    setAvatarArtError(null);
    const nextRoll = pixelRollCount + 1;
    resetContext();
    setPixelRollCount(nextRoll);
    const seed = `${aiAvatarPrompt.trim() || previewLabel}-${nextRoll}-${Date.now()}`;
    const dataUrl = renderRetroAvatarDataUrl(seed, themes[nextPaletteIdx]!);
    if (!dataUrl) {
      setAvatarArtError("Could not create 8-bit avatar in this browser.");
      return;
    }
    const paletteName = themes[nextPaletteIdx]!.name;
    pushPreviewCandidate(dataUrl, "Instant", paletteName);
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
          avatarRevision: contextPolicy,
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
        quota?: { remaining: number; limit: number; resetAt?: string };
        error?: string;
      } | null;
      if (typeof json?.quota?.remaining === "number") {
        setAvatarQuotaRemaining(json.quota.remaining);
      }
      if (typeof json?.quota?.limit === "number") {
        setAvatarQuotaLimit(json.quota.limit);
      }
      if (typeof json?.quota?.resetAt === "string") {
        setAvatarQuotaResetAt(json.quota.resetAt);
      }
      if (!res.ok || !json?.image?.dataUrl || !isSafeAvatarPngDataUrl(json.image.dataUrl)) {
        const retryHeader = res.headers.get("Retry-After");
        const retryNote =
          res.status === 429 && retryHeader && !json?.quota?.resetAt
            ? ` Try again in ~${Math.max(1, Math.ceil(Number(retryHeader) / 60))} min.`
            : "";
        // An intermediary may replace a 5xx JSON response. Do not promise a refund without confirmation.
        const fallback = res.status === 503
          ? "Avatar generation is temporarily unavailable. Try again in a few minutes."
          : "No usable avatar was received. Try again later or roll an instant avatar.";
        setAvatarArtError((json?.error ?? fallback) + retryNote);
        return;
      }
      pushPreviewCandidate(json.image.dataUrl, "AI", styleHint);
      setImage(json.image.dataUrl);
      setCustomUrl("");
      setNotice("AI 8-bit avatar preview ready. Compare previews below or click Save Profile to keep it.");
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
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-semibold text-emerald-200">Create 8-Bit Profile Art (32×32)</span>
                  {canUseAiAvatar && (
                    <span className="rounded-full border border-slate-700 bg-slate-900 px-2 py-0.5 font-mono text-[10px] text-slate-300">
                      {avatarQuotaRemaining !== null
                        ? `${avatarQuotaRemaining}/${avatarQuotaLimit} AI left`
                        : `${avatarQuotaLimit}/30d AI allowance`}
                      {formatResetLabel(avatarQuotaResetAt) ? ` · resets ${formatResetLabel(avatarQuotaResetAt)}` : ""}
                    </span>
                  )}
                </div>
                <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label="8-bit color palette">
                  {themes.map((pal, idx) => (
                    <button
                      key={pal.name}
                      type="button"
                      onClick={() => { setConfirmed(false); setPixelPaletteIdx(idx); }}
                      disabled={generatingAvatar}
                      aria-pressed={pixelPaletteIdx === idx}
                      className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] transition ${
                        pixelPaletteIdx === idx
                          ? "border-emerald-400/60 bg-emerald-400/15 text-emerald-200"
                          : "border-slate-700 bg-slate-900 text-slate-400 hover:text-slate-200"
                      }`}
                    >
                      <span aria-hidden="true" className="inline-flex overflow-hidden rounded-sm">
                        {[pal.primary, pal.secondary, pal.highlight].map(color =>
                          <span key={color} className="h-3 w-1.5" style={{ backgroundColor: color }} />)}
                      </span>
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

              {avatarCandidates.length > 0 && (
                <div className="space-y-1.5 border-t border-slate-800/80 pt-2.5">
                  <div className="flex items-center justify-between text-[11px] text-slate-400">
                    <span className="font-mono uppercase tracking-wider">Recent Previews (click to compare)</span>
                    <span>{avatarCandidates.length} saved in session</span>
                  </div>
                  <div className="flex flex-wrap items-center gap-2" role="group" aria-label="Compare generated 8-bit previews">
                    {avatarCandidates.map((cand, idx) => {
                      const active = image === cand.dataUrl;
                      return (
                        <button
                          key={cand.id}
                          type="button"
                          onClick={() => {
                            setImage(cand.dataUrl);
                            setCustomUrl("");
                          }}
                          aria-pressed={active}
                          title={`${cand.source} preview (${cand.paletteName})`}
                          className={`flex flex-col items-center gap-1 rounded-lg border p-1.5 transition ${
                            active
                              ? "border-emerald-400 bg-emerald-400/15"
                              : "border-slate-800 bg-[#07090e] hover:border-slate-600"
                          }`}
                        >
                          <img
                            src={cand.dataUrl}
                            alt={`${cand.source} 8-bit preview ${idx + 1}`}
                            style={{ imageRendering: "pixelated" }}
                            className="h-12 w-12 rounded-full border border-slate-700 object-cover"
                          />
                          <span className="font-mono text-[10px] text-slate-400">{cand.source}</span>
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}

              <p className="text-[11px] text-slate-400">
                {fixedAvatarThemes && "32×32 pixels · 16 fixed colors. Choose a theme before generating. "}Instant is local and unlimited. {canUseAiAvatar && <>AI shares your {avatarQuotaLimit}/30-day art limit. Omit sensitive or confidential details. </>}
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
