"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ChevronLeft, ChevronRight, ImagePlus, Maximize2, Sparkles, Trash2, X } from "lucide-react";
import { ReportButton } from "@/components/ReportButton";

export interface ProjectImageItem {
  id: string;
  url: string;
  altText: string;
  mimeType: string;
  byteSize: number;
}

interface ProjectImagesManagerProps {
  slug: string;
  canManage: boolean;
  canReport?: boolean;
  inviteToken?: string | null;
  uploadsEnabled?: boolean;
  maxImages?: number;
  initialImages: ProjectImageItem[];
  heading?: string;
  projectTitle?: string;
  projectDescription?: string;
  projectVisibility?: "PUBLIC" | "PRIVATE";
  aiPixelArtEnabled?: boolean;
  aiAllowPrivateProjects?: boolean;
  aiRequirePro?: boolean;
  isProActive?: boolean;
  aiPixelArtMonthlyLimit?: number;
  aiArtProcessor?: string;
}

const MAX_BYTES = 5 * 1024 * 1024;
const ALLOWED_CLIENT_TYPES = new Set(["image/png", "image/jpeg", "image/webp", "image/gif"]);

function decodeDataUrlToFile(dataUrl: string, filename: string): File {
  const comma = dataUrl.indexOf(",");
  if (comma === -1) throw new Error("Invalid generated image payload.");
  const header = dataUrl.slice(0, comma);
  const mimeMatch = /^data:(image\/(?:png|jpeg|webp|gif));base64$/i.exec(header);
  if (!mimeMatch) throw new Error("Unsupported generated image format.");
  const binary = atob(dataUrl.slice(comma + 1));
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return new File([bytes], filename, { type: mimeMatch[1] });
}

function formatBytes(bytes: number): string {
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

export function ProjectImagesManager({
  slug,
  canManage,
  canReport = false,
  inviteToken,
  uploadsEnabled = true,
  maxImages = 6,
  initialImages,
  heading = "Project Visuals & Mockups",
  projectTitle = "",
  projectDescription = "",
  projectVisibility = "PUBLIC",
  aiPixelArtEnabled = false,
  aiAllowPrivateProjects = false,
  aiRequirePro = true,
  isProActive = false,
  aiPixelArtMonthlyLimit = 2,
  aiArtProcessor,
}: ProjectImagesManagerProps) {
  const router = useRouter();
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [images, setImages] = useState<ProjectImageItem[]>(initialImages);
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [altText, setAltText] = useState("");
  const [uploading, setUploading] = useState(false);
  const [removingId, setRemovingId] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [lightboxIndex, setLightboxIndex] = useState<number | null>(null);
  const [pixelStyleHint, setPixelStyleHint] = useState("");
  const [generatingArt, setGeneratingArt] = useState(false);
  const [attachingArt, setAttachingArt] = useState(false);
  const [generatedArt, setGeneratedArt] = useState<{ dataUrl: string; altText: string } | null>(null);
  const [artQuotaRemaining, setArtQuotaRemaining] = useState<number | null>(null);
  const [artQuotaResetAt, setArtQuotaResetAt] = useState<string | null>(null);
  const [artError, setArtError] = useState<string | null>(null);

  const aiBlockedForPrivate = projectVisibility === "PRIVATE" && !aiAllowPrivateProjects;
  const aiLockedBehindPro = aiRequirePro && !isProActive;

  useEffect(() => {
    setImages(initialImages);
  }, [initialImages]);

  useEffect(() => {
    if (lightboxIndex === null) return;
    function onKeyDown(e: KeyboardEvent) {
      if (e.key === "Escape") setLightboxIndex(null);
      else if (e.key === "ArrowRight") setLightboxIndex((idx) => (idx === null ? null : (idx + 1) % images.length));
      else if (e.key === "ArrowLeft") setLightboxIndex((idx) => (idx === null ? null : (idx - 1 + images.length) % images.length));
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [lightboxIndex, images.length]);

  useEffect(() => {
    return () => {
      if (previewUrl) URL.revokeObjectURL(previewUrl);
    };
  }, [previewUrl]);

  if (!canManage && images.length === 0) {
    return null;
  }

  function handleFileChange(e: React.ChangeEvent<HTMLInputElement>) {
    setError(null);
    setNotice(null);
    const file = e.target.files?.[0] ?? null;
    if (previewUrl) {
      URL.revokeObjectURL(previewUrl);
      setPreviewUrl(null);
    }
    if (!file) {
      setSelectedFile(null);
      return;
    }
    if (!ALLOWED_CLIENT_TYPES.has(file.type)) {
      setSelectedFile(null);
      setError("Unsupported file type. Please choose a PNG, JPEG, WebP, or GIF image (SVG is not allowed).");
      e.target.value = "";
      return;
    }
    if (file.size === 0 || file.size > MAX_BYTES) {
      setSelectedFile(null);
      setError("Image must be non-empty and 5 MB or smaller.");
      e.target.value = "";
      return;
    }
    setSelectedFile(file);
    setPreviewUrl(URL.createObjectURL(file));
  }

  async function handleUpload(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setNotice(null);

    if (!selectedFile) {
      setError("Choose a PNG, JPEG, WebP, or GIF image to attach.");
      return;
    }
    const trimmedAlt = altText.trim();
    if (trimmedAlt.length < 3) {
      setError("Please enter descriptive alt text (at least 3 characters) for accessibility.");
      return;
    }

    setUploading(true);
    try {
      const formData = new FormData();
      formData.append("file", selectedFile);
      formData.append("altText", trimmedAlt);

      const res = await fetch(`/api/projects/${encodeURIComponent(slug)}/images`, {
        method: "POST",
        body: formData,
      });
      const json = (await res.json()) as { image?: ProjectImageItem; error?: string };
      if (!res.ok || !json.image) {
        setError(json.error ?? "Could not upload image.");
        return;
      }

      setImages((prev) => [...prev, json.image!]);
      setSelectedFile(null);
      setAltText("");
      if (previewUrl) {
        URL.revokeObjectURL(previewUrl);
        setPreviewUrl(null);
      }
      if (fileInputRef.current) fileInputRef.current.value = "";
      setNotice("Image attached to project.");
      router.refresh();
    } catch {
      setError("Network error while uploading image.");
    } finally {
      setUploading(false);
    }
  }

  async function handleGeneratePixelArt() {
    setArtError(null);
    setNotice(null);
    if (aiBlockedForPrivate) {
      setArtError("8-bit cover art generation is disabled for Private projects on this deployment.");
      return;
    }
    setGeneratingArt(true);
    try {
      const res = await fetch("/api/ai/pixel-art", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          title: projectTitle.trim() || slug,
          description: projectDescription.trim().slice(0, 600),
          styleHint: pixelStyleHint.trim() || undefined,
          visibility: projectVisibility,
        }),
      });
      const json = (await res.json().catch(() => null)) as {
        image?: { dataUrl: string; altText: string };
        quota?: { remaining: number; limit: number; resetAt?: string };
        error?: string;
      } | null;
      if (typeof json?.quota?.remaining === "number") {
        setArtQuotaRemaining(json.quota.remaining);
      }
      if (typeof json?.quota?.resetAt === "string") {
        setArtQuotaResetAt(json.quota.resetAt);
      }
      if (!res.ok || !json?.image?.dataUrl) {
        setArtError(json?.error ?? "Could not generate 8-bit art right now.");
        return;
      }
      setGeneratedArt({
        dataUrl: json.image.dataUrl,
        altText: json.image.altText || `8-bit pixel art cover for ${projectTitle || slug}`,
      });
    } catch {
      setArtError("Network error while generating 8-bit cover art.");
    } finally {
      setGeneratingArt(false);
    }
  }

  async function handleAttachGeneratedArt() {
    if (!generatedArt) return;
    const trimmedAlt = generatedArt.altText.trim();
    if (trimmedAlt.length < 3) {
      setArtError("Please enter descriptive alt text (at least 3 characters) before attaching.");
      return;
    }
    setArtError(null);
    setAttachingArt(true);
    try {
      const file = decodeDataUrlToFile(generatedArt.dataUrl, `${slug}-8bit-cover.png`);
      const formData = new FormData();
      formData.append("file", file);
      formData.append("altText", trimmedAlt);
      const res = await fetch(`/api/projects/${encodeURIComponent(slug)}/images`, {
        method: "POST",
        body: formData,
      });
      const json = (await res.json().catch(() => null)) as { image?: ProjectImageItem; error?: string } | null;
      if (!res.ok || !json?.image) {
        setArtError(json?.error ?? "Could not attach generated 8-bit art.");
        return;
      }
      setImages((prev) => [...prev, json.image!]);
      setGeneratedArt(null);
      setPixelStyleHint("");
      setNotice("8-bit cover art attached to project.");
      router.refresh();
    } catch {
      setArtError("Could not decode or upload the generated 8-bit PNG.");
    } finally {
      setAttachingArt(false);
    }
  }

  async function handleRemove(imageId: string) {
    setRemovingId(imageId);
    setError(null);
    setNotice(null);
    try {
      const res = await fetch(
        `/api/projects/${encodeURIComponent(slug)}/images/${encodeURIComponent(imageId)}`,
        { method: "DELETE" },
      );
      const json = (await res.json()) as { error?: string };
      if (!res.ok) {
        setError(json.error ?? "Could not remove image.");
        return;
      }
      setImages((prev) => prev.filter((img) => img.id !== imageId));
      setNotice("Image removed.");
      router.refresh();
    } catch {
      setError("Network error while removing image.");
    } finally {
      setRemovingId(null);
    }
  }

  return (
    <section
      aria-label={heading}
      className="project-images-section space-y-4 rounded-2xl border border-slate-800 bg-[#111725] p-6"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="font-mono text-xs font-semibold uppercase tracking-wider text-slate-400">
            {heading} ({images.length}/{maxImages})
          </h2>
          {canManage && uploadsEnabled && (
            <p className="mt-1 text-xs text-slate-400">
              Attach PNG, JPEG, WebP, or GIF screenshots, wireframes, or diagrams (max 5 MB each). Private project
              images stay restricted to authorized viewers.
            </p>
          )}
        </div>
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

      {images.length === 0 ? (
        <p className="rounded-xl border border-dashed border-slate-700 bg-[#0d111a] px-4 py-5 text-xs text-slate-400">
          No images attached yet.
        </p>
      ) : (
        <ul className="project-gallery grid gap-4 sm:grid-cols-2">
          {images.map((img, idx) => (
            <li
              key={img.id}
              id={`image-${img.id}`}
              tabIndex={-1}
              className="group scroll-mt-24 target:ring-2 target:ring-sky-400 overflow-hidden rounded-xl border border-slate-800 bg-[#0d111a] transition hover:border-sky-400/45"
            >
              <figure>
                <button
                  type="button"
                  onClick={() => setLightboxIndex(idx)}
                  aria-label={`Inspect full size: ${img.altText}`}
                  className="project-gallery-frame relative block aspect-[16/10] w-full cursor-zoom-in overflow-hidden bg-[#07090e] text-left"
                >
                  {/* Native img avoids Next image optimizer fetching auth-gated private API routes */}
                  <img
                    src={img.url}
                    alt={img.altText}
                    loading="lazy"
                    className="h-full w-full object-cover transition duration-300 group-hover:scale-[1.02]"
                  />
                  <span
                    aria-hidden="true"
                    className="absolute bottom-2 right-2 inline-flex items-center gap-1 rounded-full bg-slate-950/75 px-2 py-0.5 font-mono text-[10px] font-semibold text-slate-100 opacity-0 backdrop-blur-sm transition group-hover:opacity-100"
                  >
                    <Maximize2 size={11} />
                    <span>Expand</span>
                  </span>
                </button>
                <figcaption className="flex items-start justify-between gap-2 p-3 text-xs">
                  <div className="min-w-0 space-y-0.5">
                    <div className="font-medium text-slate-200">{img.altText}</div>
                    <div className="font-mono text-[11px] text-slate-500">
                      {img.mimeType.replace("image/", "").toUpperCase()} · {formatBytes(img.byteSize)}
                    </div>
                  </div>
                  {canManage && (
                    <button
                      type="button"
                      disabled={removingId === img.id}
                      onClick={() => handleRemove(img.id)}
                      aria-label={`Remove image: ${img.altText}`}
                      className="inline-flex shrink-0 items-center gap-1 rounded-md border border-rose-500/35 bg-rose-500/10 px-2.5 py-1 text-xs font-semibold text-rose-300 hover:bg-rose-500/20 disabled:opacity-60"
                    >
                      <Trash2 size={13} aria-hidden="true" />
                      <span>{removingId === img.id ? "Removing..." : "Remove"}</span>
                    </button>
                  )}
                </figcaption>
              </figure>
              {canReport && (
                <div className="px-3 pb-3">
                  <ReportButton targetType="IMAGE" targetId={img.id} inviteToken={inviteToken} />
                </div>
              )}
            </li>
          ))}
        </ul>
      )}

      {canManage && !uploadsEnabled && (
        <div
          role="note"
          className="rounded-xl border border-amber-400/35 bg-amber-400/10 px-4 py-3 text-xs text-amber-200"
        >
          Image uploads are disabled on this deployment.
        </div>
      )}

      {canManage && uploadsEnabled && images.length < maxImages && (
        <form
          onSubmit={handleUpload}
          className="image-upload-form space-y-3 rounded-xl border border-slate-800 bg-[#0d111a] p-4"
        >
          <div className="grid gap-3 sm:grid-cols-2">
            <div>
              <label htmlFor={`img-file-${slug}`} className="mb-1 block text-xs font-semibold text-slate-300">
                Choose Image (PNG, JPEG, WebP, GIF · max 5 MB)
              </label>
              <input
                ref={fileInputRef}
                id={`img-file-${slug}`}
                type="file"
                accept="image/png,image/jpeg,image/webp,image/gif"
                onChange={handleFileChange}
                className="w-full rounded-lg border border-slate-700 bg-[#07090e] px-2.5 py-1.5 text-xs text-slate-200"
              />
            </div>

            <div>
              <label htmlFor={`img-alt-${slug}`} className="mb-1 block text-xs font-semibold text-slate-300">
                Accessible Alt Text * (3–200 chars)
              </label>
              <input
                id={`img-alt-${slug}`}
                type="text"
                value={altText}
                onChange={(e) => setAltText(e.target.value)}
                maxLength={200}
                placeholder="Describe what the screenshot or diagram shows..."
                className="w-full rounded-lg border border-slate-700 bg-[#07090e] px-3 py-2 text-xs text-slate-100"
              />
            </div>
          </div>

          {previewUrl && selectedFile && (
            <div className="flex flex-wrap items-center gap-3 rounded-lg border border-slate-800 bg-[#07090e] p-2.5">
              <img
                src={previewUrl}
                alt={altText.trim() || "Selected image preview"}
                className="h-16 w-24 rounded object-cover"
              />
              <div className="text-xs text-slate-400">
                <div className="font-semibold text-slate-200">{selectedFile.name}</div>
                <div className="font-mono text-[11px]">{formatBytes(selectedFile.size)}</div>
              </div>
            </div>
          )}

          <div className="flex justify-end">
            <button
              type="submit"
              disabled={uploading || !selectedFile}
              className="inline-flex items-center gap-1.5 rounded-lg bg-gradient-to-r from-sky-400 to-emerald-400 px-4 py-2 text-xs font-bold text-slate-950 disabled:opacity-50"
            >
              <ImagePlus size={15} aria-hidden="true" />
              <span>{uploading ? "Uploading..." : "Attach Image"}</span>
            </button>
          </div>
        </form>
      )}

      {canManage && uploadsEnabled && aiPixelArtEnabled && images.length < maxImages && (
        <div className="space-y-3 rounded-xl border border-sky-400/25 bg-[#0d111a] p-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <div className="inline-flex items-center gap-1.5 font-mono text-xs font-semibold uppercase tracking-wider text-sky-300">
                <Sparkles size={13} aria-hidden="true" />
                <span>Generate 8-Bit Cover Art (Opt-In)</span>
              </div>
              <p className="mt-1 text-xs text-slate-400">
                Create a crisp retro 8-bit cover illustration from this project’s title and description.{" "}
                {aiArtProcessor ? `Sent to ${aiArtProcessor} only when you click Generate.` : ""}{" "}
                <Link href="/privacy" target="_blank" rel="noreferrer" className="text-sky-300 underline">
                  Privacy notice
                </Link>
              </p>
            </div>
            <span className="rounded-full border border-slate-700 bg-slate-900 px-2.5 py-0.5 font-mono text-[11px] text-slate-300">
              {artQuotaRemaining !== null
                ? `${artQuotaRemaining}/${aiPixelArtMonthlyLimit} left (30d)`
                : `${aiPixelArtMonthlyLimit}/30d allowance`}
              {artQuotaResetAt ? ` · resets ${new Date(artQuotaResetAt).toLocaleString()}` : ""}
            </span>
          </div>

          {artError && (
            <div
              role="alert"
              className="rounded-lg border border-rose-400/35 bg-rose-400/10 px-3 py-2 text-xs text-rose-200"
            >
              {artError}
            </div>
          )}

          {aiLockedBehindPro ? (
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-slate-800 bg-[#07090e] px-3 py-2.5 text-xs text-slate-300">
              <span>8-bit AI cover art is included with Pro Membership.</span>
              <Link
                href="/account#billing"
                className="rounded-md border border-sky-400/40 bg-sky-400/10 px-3 py-1 font-semibold text-sky-300 hover:bg-sky-400/20"
              >
                Manage Pro Membership
              </Link>
            </div>
          ) : aiBlockedForPrivate ? (
            <p className="rounded-lg border border-slate-800 bg-[#07090e] px-3 py-2 text-xs text-slate-400">
              AI cover art generation is disabled for Private projects on this deployment.
            </p>
          ) : (
            <div className="space-y-3">
              <div className="flex flex-col gap-2 sm:flex-row">
                <input
                  type="text"
                  value={pixelStyleHint}
                  onChange={(e) => setPixelStyleHint(e.target.value)}
                  maxLength={120}
                  placeholder="Optional style hint (e.g., retro terminal green, isometric pixel workbench)..."
                  aria-label="8-bit art style hint"
                  className="flex-1 rounded-lg border border-slate-700 bg-[#07090e] px-3 py-2 text-xs text-slate-100"
                />
                <button
                  type="button"
                  disabled={generatingArt || attachingArt}
                  onClick={handleGeneratePixelArt}
                  className="inline-flex shrink-0 items-center justify-center gap-1.5 rounded-lg border border-sky-400/45 bg-sky-400/15 px-4 py-2 text-xs font-bold text-sky-200 hover:bg-sky-400/25 disabled:opacity-50"
                >
                  <Sparkles size={14} aria-hidden="true" />
                  <span>{generatingArt ? "Generating..." : generatedArt ? "Regenerate 8-Bit Art" : "Generate 8-Bit Art"}</span>
                </button>
              </div>

              {generatedArt && (
                <div className="flex flex-col gap-3 rounded-xl border border-emerald-400/35 bg-[#07090e] p-3 sm:flex-row sm:items-center">
                  <img
                    src={generatedArt.dataUrl}
                    alt={generatedArt.altText}
                    style={{ imageRendering: "pixelated" }}
                    className="h-28 w-28 shrink-0 rounded-lg border border-slate-700 bg-slate-950 object-contain"
                  />
                  <div className="min-w-0 flex-1 space-y-2">
                    <label
                      htmlFor={`ai-art-alt-${slug}`}
                      className="block text-xs font-semibold text-slate-300"
                    >
                      Accessible Alt Text * (edit before attaching)
                    </label>
                    <input
                      id={`ai-art-alt-${slug}`}
                      type="text"
                      value={generatedArt.altText}
                      onChange={(e) =>
                        setGeneratedArt((prev) => (prev ? { ...prev, altText: e.target.value } : prev))
                      }
                      maxLength={200}
                      className="w-full rounded-lg border border-slate-700 bg-[#0d111a] px-3 py-1.5 text-xs text-slate-100"
                    />
                    <div className="flex flex-wrap items-center gap-2">
                      <button
                        type="button"
                        disabled={attachingArt || generatingArt}
                        onClick={handleAttachGeneratedArt}
                        className="rounded-lg bg-gradient-to-r from-sky-400 to-emerald-400 px-3.5 py-1.5 text-xs font-bold text-slate-950 disabled:opacity-50"
                      >
                        {attachingArt ? "Attaching..." : "Attach 8-Bit Cover"}
                      </button>
                      <button
                        type="button"
                        disabled={attachingArt}
                        onClick={() => setGeneratedArt(null)}
                        className="rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs font-semibold text-slate-300"
                      >
                        Discard
                      </button>
                    </div>
                  </div>
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {lightboxIndex !== null && images[lightboxIndex] && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label={`Image preview: ${images[lightboxIndex].altText}`}
          onClick={() => setLightboxIndex(null)}
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/85 p-4 backdrop-blur-md"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="relative flex max-h-[90vh] w-full max-w-5xl flex-col overflow-hidden rounded-2xl border border-slate-700 bg-[#0d111a] shadow-2xl"
          >
            <div className="flex items-center justify-between gap-3 border-b border-slate-800 px-4 py-3 text-xs text-slate-300">
              <span className="truncate font-medium text-slate-100">
                {images[lightboxIndex].altText}
              </span>
              <div className="flex shrink-0 items-center gap-2">
                {images.length > 1 && (
                  <span className="font-mono text-[11px] text-slate-400">
                    {lightboxIndex + 1} / {images.length}
                  </span>
                )}
                <button
                  type="button"
                  onClick={() => setLightboxIndex(null)}
                  aria-label="Close image preview"
                  className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-slate-700 bg-slate-900 text-slate-200 hover:border-sky-400/60"
                >
                  <X size={16} aria-hidden="true" />
                </button>
              </div>
            </div>
            <div className="relative flex flex-1 items-center justify-center bg-[#07090e] p-3">
              {images.length > 1 && (
                <button
                  type="button"
                  onClick={() => setLightboxIndex((lightboxIndex - 1 + images.length) % images.length)}
                  aria-label="Previous image"
                  className="absolute left-3 z-10 inline-flex h-10 w-10 items-center justify-center rounded-full border border-slate-700 bg-slate-900/90 text-slate-100 hover:border-sky-400"
                >
                  <ChevronLeft size={20} aria-hidden="true" />
                </button>
              )}
              <img
                src={images[lightboxIndex].url}
                alt={images[lightboxIndex].altText}
                className="max-h-[74vh] max-w-full rounded-lg object-contain"
              />
              {images.length > 1 && (
                <button
                  type="button"
                  onClick={() => setLightboxIndex((lightboxIndex + 1) % images.length)}
                  aria-label="Next image"
                  className="absolute right-3 z-10 inline-flex h-10 w-10 items-center justify-center rounded-full border border-slate-700 bg-slate-900/90 text-slate-100 hover:border-sky-400"
                >
                  <ChevronRight size={20} aria-hidden="true" />
                </button>
              )}
            </div>
          </div>
        </div>
      )}
    </section>
  );
}
