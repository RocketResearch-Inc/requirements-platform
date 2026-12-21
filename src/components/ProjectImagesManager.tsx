"use client";

import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { ImagePlus, Trash2 } from "lucide-react";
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
}

const MAX_BYTES = 5 * 1024 * 1024;
const ALLOWED_CLIENT_TYPES = new Set(["image/png", "image/jpeg", "image/webp", "image/gif"]);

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

  useEffect(() => {
    setImages(initialImages);
  }, [initialImages]);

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
          {images.map((img) => (
            <li
              key={img.id}
              id={`image-${img.id}`}
              tabIndex={-1}
              className="scroll-mt-24 target:ring-2 target:ring-sky-400 overflow-hidden rounded-xl border border-slate-800 bg-[#0d111a]"
            >
              <figure>
                <div className="project-gallery-frame relative aspect-[16/10] w-full overflow-hidden bg-[#07090e]">
                  {/* Native img avoids Next image optimizer fetching auth-gated private API routes */}
                  <img
                    src={img.url}
                    alt={img.altText}
                    loading="lazy"
                    className="h-full w-full object-cover"
                  />
                </div>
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
    </section>
  );
}
