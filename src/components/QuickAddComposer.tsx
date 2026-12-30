"use client";

import { mergeSuggestion, type DraftFields } from "@/lib/ai/proposal";
import type { RemixProjectDraft } from "@/lib/acceptance-harness";
import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { RotateCcw, Sparkles } from "lucide-react";
import {
  formatComposerBountyHint,
  formatComposerBountyLabel,
} from "@/lib/bounty-display";
import type { ProjectVisibility } from "@/lib/entitlements";
import {
  parseTagsInput,
  validateCreateProjectInput,
  type RequirementDraftInput,
} from "@/lib/validation";
import {
  buildPublishedProjectPath,
  clearRequirementDraft,
  createEmptyComposerState,
  flushPendingRequirement,
  loadRequirementDraft,
  reconcileDraftForAccount,
  reorderRequirements,
  resolveRequirementFocusTarget,
  saveRequirementDraft,
  shouldAllowComposerSubmit,
  shouldAutoNavigateAfterPublish,
  type RequirementFocusTarget,
} from "@/lib/draft-storage";

interface QuickAddComposerProps {
  isAuthenticated: boolean;
  isProActive?: boolean;
  canOfferBounty: boolean;
  billingEnabled: boolean;
  uploadsEnabled: boolean;
  draftStorageEnabled: boolean;
  isMockBilling?: boolean;
  proAnnualPriceLabel?: string;
  aiSpecAssistEnabled?: boolean;
  aiPixelArtEnabled?: boolean;
  aiSpecProcessor?: string;
  aiArtProcessor?: string;
  aiAllowPrivateProjects?: boolean;
  aiRequirePro?: boolean;
  aiSpecMonthlyLimit?: number;
  aiPixelArtMonthlyLimit?: number;
  initialRemix?: RemixProjectDraft | null;
  inModal?: boolean;
  onPublished?: () => void;
}

interface PublishedProjectResult {
  slug: string;
  title: string;
  visibility: ProjectVisibility;
  projectPath: string;
  checkoutUrl?: string | null;
  imageUploadWarning?: string | null;
}

interface StagedImageDraft {
  id: string;
  file: File;
  previewUrl: string;
  altText: string;
  pixelated?: boolean;
}

type SpecChange = {
  key: string;
  fields: DraftFields;
  expandedDescription?: string;
};

const ALLOWED_IMAGE_TYPES = new Set(["image/png", "image/jpeg", "image/webp", "image/gif"]);
const MAX_STAGED_IMAGE_BYTES = 5 * 1024 * 1024;
const MAX_STAGED_IMAGES = 6;

export function QuickAddComposer({
  isAuthenticated,
  isProActive = false,
  canOfferBounty,
  billingEnabled,
  uploadsEnabled,
  draftStorageEnabled,
  isMockBilling = false,
  proAnnualPriceLabel = "$10/year",
  aiSpecAssistEnabled = false,
  aiPixelArtEnabled = false,
  aiAllowPrivateProjects = false,
  aiRequirePro = true,
  aiSpecMonthlyLimit = 12,
  aiPixelArtMonthlyLimit = 2,
  initialRemix = null,
  inModal = false,
  onPublished,
}: QuickAddComposerProps) {
  const router = useRouter();
  const titleInputRef = useRef<HTMLInputElement | null>(null);
  const reqInputRef = useRef<HTMLInputElement | null>(null);
  const reqListRef = useRef<HTMLUListElement | null>(null);
  const publishedCardRef = useRef<HTMLDivElement | null>(null);
  const pendingFocusRef = useRef<RequirementFocusTarget | null>(null);
  const stagedImagesRef = useRef<StagedImageDraft[]>([]);
  const submittingRef = useRef(false);
  const [title, setTitle] = useState(initialRemix?.title ?? "");
  const [description, setDescription] = useState(initialRemix?.description ?? "");
  const [deliverable, setDeliverable] = useState(initialRemix?.deliverable ?? "");
  const [acceptanceChecks, setAcceptanceChecks] = useState(initialRemix?.acceptanceChecks ?? "");
  const [showAcceptanceChecks, setShowAcceptanceChecks] = useState(Boolean(initialRemix?.acceptanceChecks));
  const [tagsText, setTagsText] = useState(initialRemix ? initialRemix.tags.join(", ") : "");
  const [visibility, setVisibility] = useState<ProjectVisibility>(initialRemix?.visibility ?? "PUBLIC");
  const [bountyDollars, setBountyDollars] = useState<number>(0);
  const [requirements, setRequirements] = useState<RequirementDraftInput[]>(initialRemix?.requirements ?? []);
  const [newReqTitle, setNewReqTitle] = useState("");
  const [stagedImages, setStagedImages] = useState<StagedImageDraft[]>([]);
  const [stagedImageError, setStagedImageError] = useState<string | null>(null);
  const [aiPrompt, setAiPrompt] = useState("");
  const [aiExpanding, setAiExpanding] = useState(false);
  const [aiExpandError, setAiExpandError] = useState<string | null>(null);
  const [aiUndoSnapshot, setAiUndoSnapshot] = useState<SpecChange | null>(null);
  const [proposal, setProposal] = useState<SpecChange | null>(null);
  const [includeExpandedDescription, setIncludeExpandedDescription] = useState(false);
  const generation = useRef(0);
  const draft = { title, description, deliverable, tagsText, requirements };
  const draftKey = (fields: DraftFields) => JSON.stringify([fields, newReqTitle, visibility, aiPrompt]);
  const currentKey = draftKey(draft);
  const [specQuotaRemaining, setSpecQuotaRemaining] = useState<number | null>(null);
  const [pixelArtStyleHint, setPixelArtStyleHint] = useState("");
  const [generatingPixelArt, setGeneratingPixelArt] = useState(false);
  const [art, setArt] = useState<{ key: string; file: File; altText: string } | null>(null);
  const artKey = JSON.stringify([title, description, visibility, pixelArtStyleHint]);
  const [pixelQuotaRemaining, setPixelQuotaRemaining] = useState<number | null>(null);
  const [restoredDraft, setRestoredDraft] = useState(false);
  const [bountyResetNotice, setBountyResetNotice] = useState<string | null>(null);
  const [liveAnnouncement, setLiveAnnouncement] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [fieldErrors, setFieldErrors] = useState<Record<string, boolean>>({});
  const [createdResult, setCreatedResult] = useState<PublishedProjectResult | null>(null);

  useEffect(() => {
    if (!draftStorageEnabled) return;
    if (initialRemix) return;
    let saved;
    try {
      saved = loadRequirementDraft();
    } catch {
      setError("Draft storage is unavailable in this browser.");
      return;
    }
    if (saved) {
      const reconciled = reconcileDraftForAccount(saved, {
        isAuthenticated,
        canOfferBounty: billingEnabled && canOfferBounty,
      });
      setTitle(reconciled.draft.title);
      setDescription(reconciled.draft.description);
      setDeliverable(reconciled.draft.deliverable);
      setAcceptanceChecks(reconciled.draft.acceptanceChecks ?? "");
      setShowAcceptanceChecks(Boolean(reconciled.draft.acceptanceChecks));
      setTagsText(reconciled.draft.tags.join(", "));
      setVisibility(reconciled.draft.visibility);
      setBountyDollars(Math.round(reconciled.draft.bountyAmountCents / 100));
      setRequirements(reconciled.draft.requirements);
      setRestoredDraft(true);
      setBountyResetNotice(reconciled.bountyResetNotice);
    }
  }, [draftStorageEnabled, isAuthenticated, canOfferBounty, billingEnabled]);

  useEffect(() => {
    const target = pendingFocusRef.current;
    if (!target) return;
    pendingFocusRef.current = null;
    if (target.kind === "input") {
      reqInputRef.current?.focus();
      return;
    }
    const selector = `[data-req-control="${target.control}-${target.index}"]`;
    const btn = reqListRef.current?.querySelector<HTMLButtonElement>(selector);
    if (btn && !btn.disabled) {
      btn.focus();
    } else {
      reqInputRef.current?.focus();
    }
  }, [requirements]);

  useEffect(() => {
    stagedImagesRef.current = stagedImages;
  }, [stagedImages]);

  useEffect(() => {
    return () => {
      generation.current++;
      for (const item of stagedImagesRef.current) {
        URL.revokeObjectURL(item.previewUrl);
      }
    };
  }, []);

  useEffect(() => {
    if (!createdResult) return;
    publishedCardRef.current?.focus();
    publishedCardRef.current?.scrollIntoView?.({ behavior: "smooth", block: "nearest" });
  }, [createdResult]);

  function resetComposerFields() {
    generation.current++;
    setProposal(null);
    setAiExpanding(false);
    setGeneratingPixelArt(false);
    const empty = createEmptyComposerState();
    setTitle(empty.title);
    setDescription(empty.description);
    setDeliverable(empty.deliverable);
    setTagsText(empty.tagsText);
    setVisibility(empty.visibility);
    setBountyDollars(empty.bountyDollars);
    setRequirements(empty.requirements);
    setNewReqTitle(empty.newReqTitle);
    setStagedImages((prev) => {
      for (const item of prev) URL.revokeObjectURL(item.previewUrl);
      return [];
    });
    setStagedImageError(null);
    setAiPrompt("");
    setAiExpandError(null);
    setAiUndoSnapshot(null);
    setArt(null);
    setPixelArtStyleHint("");
    setFieldErrors({});
    setError(null);
  }

  const aiBlockedForPrivate = visibility === "PRIVATE" && !aiAllowPrivateProjects;
  const aiLockedBehindPro = aiRequirePro && !isProActive;

  async function handleExpandWithAi() {
    setAiExpandError(null);
    if (aiBlockedForPrivate) {
      setAiExpandError("AI spec expansion is disabled for Private projects on this deployment.");
      return;
    }
    const seedPrompt = aiPrompt.trim();
    const hasSeed =
      seedPrompt.length >= 6 ||
      title.trim().length >= 4 ||
      description.trim().length >= 10 ||
      requirements.length > 0;
    if (!hasSeed) {
      setAiExpandError("Enter a short idea, rough bulleted list, or title/description first (6+ chars).");
      return;
    }

    if (newReqTitle.trim()) {
      setAiExpandError("Add or clear the unfinished checklist item first.");
      return;
    }
    const epoch = generation.current;
    setAiExpanding(true);
    try {
      const res = await fetch("/api/ai/expand-spec", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          prompt: seedPrompt,
          title: title.trim() || undefined,
          description: description.trim() || undefined,
          deliverable: deliverable.trim() || undefined,
          tags: parseTagsInput(tagsText),
          requirements: requirements.map(({ title, priority }) => ({ title, priority })),
          visibility,
        }),
      });
      const json = (await res.json().catch(() => null)) as {
        draft?: {
          title: string;
          description: string;
          deliverable: string;
          tags: string[];
          requirements: RequirementDraftInput[];
        };
        quota?: { remaining: number; limit: number };
        error?: string;
      } | null;

      if (epoch !== generation.current) return;
      if (typeof json?.quota?.remaining === "number") {
        setSpecQuotaRemaining(json.quota.remaining);
      }

      if (!res.ok || !json?.draft) {
        setAiExpandError(json?.error ?? "Could not expand spec right now.");
        return;
      }

      const fields = mergeSuggestion(draft, json.draft);
      const currentDesc = draft.description.trim();
      const generatedDesc = json.draft.description.trim();
      const expandedDescription =
        currentDesc.length > 0 && generatedDesc.length >= 10 && generatedDesc !== currentDesc
          ? json.draft.description
          : undefined;
      setIncludeExpandedDescription(false);
      setProposal({ key: currentKey, fields, expandedDescription });
      setLiveAnnouncement("Review the suggested additions before applying them.");
    } catch {
      if (epoch === generation.current) setAiExpandError("Unable to get suggestions. Your draft is unchanged.");
    } finally {
      if (epoch === generation.current) setAiExpanding(false);
    }
  }

  function replaceFields(fields: DraftFields) {
    setTitle(fields.title);
    setDescription(fields.description);
    setDeliverable(fields.deliverable);
    setTagsText(fields.tagsText);
    setRequirements(fields.requirements);
    setFieldErrors({});
    setError(null);
    setProposal(null);
    setIncludeExpandedDescription(false);
  }

  function handleUndoAiExpand() {
    if (!aiUndoSnapshot || aiUndoSnapshot.key !== currentKey) return;
    replaceFields(aiUndoSnapshot.fields);
    setAiUndoSnapshot(null);
    setLiveAnnouncement("Restored your previous draft before AI expansion.");
  }

  function applySuggestion() {
    if (!proposal || proposal.key !== currentKey || submittingRef.current) return;
    const nextFields =
      includeExpandedDescription && proposal.expandedDescription
        ? { ...proposal.fields, description: proposal.expandedDescription }
        : proposal.fields;
    setAiUndoSnapshot({ key: draftKey(nextFields), fields: draft });
    replaceFields(nextFields);
    setLiveAnnouncement("Added suggestions to your draft. Review them before publishing.");
  }

  async function handleGeneratePixelArt() {
    setStagedImageError(null);
    if (aiBlockedForPrivate) {
      setStagedImageError("AI 8-bit art generation is disabled for Private projects on this deployment.");
      return;
    }
    if (stagedImages.length >= MAX_STAGED_IMAGES) {
      setStagedImageError(`You can attach up to ${MAX_STAGED_IMAGES} images per project.`);
      return;
    }
    if (title.trim().length < 3 && description.trim().length < 10) {
      setStagedImageError("Add a project title or description first so we know what 8-bit art to draw.");
      return;
    }

    const epoch = generation.current;
    setGeneratingPixelArt(true);
    try {
      const res = await fetch("/api/ai/pixel-art", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          title: title.trim(),
          description: description.trim().slice(0, 600),
          styleHint: pixelArtStyleHint.trim() || undefined,
          visibility,
        }),
      });
      const json = (await res.json().catch(() => null)) as {
        image?: {
          dataUrl: string;
          mimeType: string;
          byteSize: number;
          filename: string;
          altText: string;
        };
        quota?: { remaining: number; limit: number };
        error?: string;
      } | null;

      if (epoch !== generation.current) return;
      if (typeof json?.quota?.remaining === "number") {
        setPixelQuotaRemaining(json.quota.remaining);
      }

      if (!res.ok || !json?.image) {
        setStagedImageError(json?.error ?? "Could not generate 8-bit art right now.");
        return;
      }

      const commaIdx = json.image.dataUrl.indexOf(",");
      if (commaIdx < 0) {
        setStagedImageError("Received malformed 8-bit image data.");
        return;
      }
      const binaryStr = atob(json.image.dataUrl.slice(commaIdx + 1));
      const bytes = new Uint8Array(binaryStr.length);
      for (let i = 0; i < binaryStr.length; i++) {
        bytes[i] = binaryStr.charCodeAt(i);
      }
      const file = new File([bytes], json.image.filename, { type: json.image.mimeType });
      setArt({ key: artKey, file, altText: json.image.altText });
      setLiveAnnouncement("Review the illustration before adding it.");
    } catch {
      if (epoch === generation.current) setStagedImageError("Network error while generating 8-bit art.");
    } finally {
      if (epoch === generation.current) setGeneratingPixelArt(false);
    }
  }

  function handleStageImageFile(e: React.ChangeEvent<HTMLInputElement>) {
    setStagedImageError(null);
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    if (stagedImages.length >= MAX_STAGED_IMAGES) {
      setStagedImageError(`You can attach up to ${MAX_STAGED_IMAGES} images per project.`);
      return;
    }
    if (!ALLOWED_IMAGE_TYPES.has(file.type)) {
      setStagedImageError("Only PNG, JPEG, WebP, and GIF images are allowed (SVG is rejected).");
      return;
    }
    if (file.size === 0 || file.size > MAX_STAGED_IMAGE_BYTES) {
      setStagedImageError("Each image must be non-empty and 5 MB or smaller.");
      return;
    }
    const defaultAlt = file.name
      .replace(/\.[^.]+$/, "")
      .replace(/[_-]+/g, " ")
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, 120);
    setStagedImages((prev) => [
      ...prev,
      {
        id: `${Date.now()}-${Math.random().toString(16).slice(2)}`,
        file,
        previewUrl: URL.createObjectURL(file),
        altText: defaultAlt.length >= 3 ? defaultAlt : "Project mockup or diagram",
      },
    ]);
  }

  function removeStagedImage(id: string) {
    setStagedImages((prev) => {
      const target = prev.find((item) => item.id === id);
      if (target) URL.revokeObjectURL(target.previewUrl);
      return prev.filter((item) => item.id !== id);
    });
  }

  function handleStartAnother() {
    setCreatedResult(null);
    resetComposerFields();
    setTimeout(() => titleInputRef.current?.focus(), 0);
  }

  function handleAddRequirement() {
    const trimmed = newReqTitle.trim();
    if (trimmed.length < 3) {
      setError("Each requirement item must be at least 3 characters.");
      setFieldErrors((prev) => ({ ...prev, requirements: true }));
      reqInputRef.current?.focus();
      return;
    }
    setError(null);
    setFieldErrors((prev) => ({ ...prev, requirements: false }));
    setRequirements((prev) => [...prev, { title: trimmed, priority: "MUST_HAVE" }]);
    setNewReqTitle("");
    setLiveAnnouncement(`Added must-have requirement: ${trimmed}`);
    reqInputRef.current?.focus();
  }

  function togglePriority(index: number) {
    pendingFocusRef.current = resolveRequirementFocusTarget("toggle", index, requirements.length);
    setRequirements((prev) =>
      prev.map((item, idx) => {
        if (idx !== index) return item;
        const nextPriority = item.priority === "MUST_HAVE" ? "NICE_TO_HAVE" : "MUST_HAVE";
        setLiveAnnouncement(
          `Changed "${item.title}" to ${nextPriority === "MUST_HAVE" ? "must-have" : "nice-to-have"}.`,
        );
        return { ...item, priority: nextPriority };
      }),
    );
  }

  function moveRequirement(index: number, direction: -1 | 1) {
    const newIndex = index + direction;
    if (newIndex < 0 || newIndex >= requirements.length) return;
    pendingFocusRef.current = resolveRequirementFocusTarget(
      direction < 0 ? "move-up" : "move-down",
      newIndex,
      requirements.length,
    );
    setRequirements((prev) => {
      const next = reorderRequirements(prev, index, direction);
      if (prev[index]) {
        setLiveAnnouncement(`Moved "${prev[index].title}" ${direction < 0 ? "up" : "down"}.`);
      }
      return next;
    });
  }

  function removeRequirement(index: number) {
    const removed = requirements[index];
    pendingFocusRef.current = resolveRequirementFocusTarget("remove", index, requirements.length - 1);
    setRequirements((prev) => prev.filter((_, idx) => idx !== index));
    if (removed) {
      setLiveAnnouncement(`Removed requirement: ${removed.title}`);
    }
  }

  async function submitForm() {
    if (
      aiExpanding || generatingPixelArt || !!proposal || !!art || submittingRef.current ||
      !shouldAllowComposerSubmit({ submitting, hasCreatedResult: Boolean(createdResult) })
    ) {
      return;
    }

    setError(null);
    setFieldErrors({});

    if (!isAuthenticated && !draftStorageEnabled) {
      onPublished?.();
      router.push("/signin?returnTo=/projects/new");
      return;
    }

    // Flush any typed requirement text left in the input so users never lose it.
    const mergedRequirements = flushPendingRequirement(requirements, newReqTitle);
    if (mergedRequirements.length !== requirements.length) {
      setRequirements(mergedRequirements);
      setNewReqTitle("");
    }

    const effectiveBountyCents =
      billingEnabled && (!isAuthenticated || canOfferBounty)
        ? Math.max(0, Math.round(bountyDollars * 100))
        : 0;

    const payload = {
      title,
      description,
      deliverable,
      ...(acceptanceChecks.trim() ? { acceptanceChecks: acceptanceChecks.trim() } : {}),
      tags: parseTagsInput(tagsText),
      visibility,
      bountyAmountCents: effectiveBountyCents,
      requirements: mergedRequirements,
    };

    const validation = validateCreateProjectInput(payload);
    if (!validation.ok) {
      const nextFields: Record<string, boolean> = {};
      for (const msg of validation.errors) {
        if (/title/i.test(msg)) nextFields.title = true;
        if (/description/i.test(msg)) nextFields.description = true;
        if (/deliverable/i.test(msg)) nextFields.deliverable = true;
        if (/requirement/i.test(msg)) nextFields.requirements = true;
      }
      setFieldErrors(nextFields);
      setError(validation.errors.join(" "));
      return;
    }

    // Draft-first UX: if not signed in, preserve draft and send user to sign in and review (never auto-publish).
    if (!isAuthenticated) {
      try {
        saveRequirementDraft(validation.data);
      } catch {
        setError("Your browser blocked draft storage. Copy your work before signing in.");
        return;
      }
      onPublished?.();
      router.push("/signin?returnTo=/projects/new&draft=1");
      return;
    }

    submittingRef.current = true;
    setSubmitting(true);
    try {
      const res = await fetch("/api/projects", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(validation.data),
      });
      const json = (await res.json()) as {
        project?: { slug?: string };
        checkoutUrl?: string | null;
        error?: string;
        errors?: string[];
      };

      if (!res.ok) {
        setError(json.error ?? json.errors?.join(" ") ?? "Could not publish project.");
        return;
      }

      const publishedSlug = json.project?.slug?.trim();
      if (!publishedSlug) {
        setError("Project was created, but no project link was returned. Refresh Explore to locate it.");
        return;
      }

      // Upload any staged project images before navigating so feed & detail display them immediately
      let imageUploadWarning: string | null = null;
      if (stagedImages.length > 0) {
        const failedMessages: string[] = [];
        for (const staged of stagedImages) {
          const fd = new FormData();
          fd.append("file", staged.file);
          fd.append("altText", staged.altText.trim() || "Project visual attachment");
          const imgRes = await fetch(`/api/projects/${encodeURIComponent(publishedSlug)}/images`, {
            method: "POST",
            body: fd,
          }).catch(() => null);
          if (!imgRes) {
            failedMessages.push(`${staged.file.name}: connection interrupted`);
          } else if (!imgRes.ok) {
            const imgJson = (await imgRes.json().catch(() => ({}))) as { error?: string };
            failedMessages.push(`${staged.file.name}: ${imgJson.error ?? "upload failed"}`);
          }
        }
        if (failedMessages.length > 0) {
          imageUploadWarning = `Project published, but some images could not be attached: ${failedMessages.join("; ")}`;
        }
      }

      const projectPath = buildPublishedProjectPath(publishedSlug);
      const published: PublishedProjectResult = {
        slug: publishedSlug,
        title: validation.data.title,
        visibility: validation.data.visibility,
        projectPath,
        checkoutUrl: json.checkoutUrl ?? null,
        imageUploadWarning,
      };

      if (draftStorageEnabled) {
        try {
          clearRequirementDraft();
        } catch {
          // Publication succeeded even if this tab blocks storage access.
        }
      }
      resetComposerFields();
      setRestoredDraft(false);
      setBountyResetNotice(null);
      setCreatedResult(published);
      setLiveAnnouncement(
        shouldAutoNavigateAfterPublish(published) && !imageUploadWarning
          ? `Published "${published.title}". Opening your new project.`
          : `Published "${published.title}". Ready to open project.`,
      );

      if (shouldAutoNavigateAfterPublish(published) && !imageUploadWarning) {
        onPublished?.();
        router.push(projectPath);
      }
    } catch {
      setError("Network error while publishing requirements.");
    } finally {
      submittingRef.current = false;
      setSubmitting(false);
    }
  }

  function handleFormSubmit(e: React.FormEvent) {
    e.preventDefault();
    void submitForm();
  }

  function handleFormKeyDown(e: React.KeyboardEvent<HTMLFormElement>) {
    if (
      (e.metaKey || e.ctrlKey) &&
      e.key === "Enter" &&
      shouldAllowComposerSubmit({ submitting, hasCreatedResult: Boolean(createdResult) })
    ) {
      e.preventDefault();
      void submitForm();
    }
  }

  if (createdResult) {
    return (
      <div
        ref={publishedCardRef}
        tabIndex={-1}
        role="status"
        aria-live="polite"
        className="space-y-5 rounded-2xl border border-emerald-400/45 bg-[#111725] p-6 shadow-2xl focus:outline-none focus:ring-2 focus:ring-emerald-400/60"
      >
        <div className="flex flex-wrap items-center gap-2">
          <span className="rounded-full border border-emerald-400/40 bg-emerald-400/15 px-2.5 py-0.5 font-mono text-xs font-semibold text-emerald-300">
            PUBLISHED
          </span>
          <span
            className={`rounded-full px-2.5 py-0.5 font-mono text-[11px] font-semibold ${
              createdResult.visibility === "PRIVATE"
                ? "border border-slate-700 bg-slate-900 text-slate-300"
                : "border border-sky-400/30 bg-sky-400/10 text-sky-300"
            }`}
          >
            {createdResult.visibility === "PRIVATE" ? "PRIVATE · INVITE-ONLY" : "PUBLIC"}
          </span>
        </div>

        <div className="space-y-1.5">
          <h2 className="text-xl font-bold text-slate-100">Requirements Published</h2>
          <p className="text-sm text-slate-300">{createdResult.title}</p>
          <p className="font-mono text-xs text-slate-400">
            Project URL:{" "}
            <Link href={createdResult.projectPath} className="text-sky-300 underline hover:text-sky-200">
              {createdResult.projectPath}
            </Link>
          </p>
        </div>

        {createdResult.imageUploadWarning && (
          <div
            role="alert"
            className="rounded-lg border border-amber-400/40 bg-amber-400/10 px-3 py-2 text-xs text-amber-200"
          >
            {createdResult.imageUploadWarning}
          </div>
        )}

        {shouldAutoNavigateAfterPublish(createdResult) && !createdResult.imageUploadWarning && (
          <p className="text-xs text-slate-400">
            Opening your new project page… If it does not open automatically, click Open Project below.
          </p>
        )}

        <div className="flex flex-wrap items-center gap-3 border-t border-slate-800 pt-4">
          {createdResult.checkoutUrl && (
            <a
              href={createdResult.checkoutUrl}
              className="rounded-lg bg-amber-400 px-4 py-2 text-sm font-bold text-slate-950"
            >
              Complete Reward Escrow Checkout →
            </a>
          )}
          <Link
            href={createdResult.projectPath}
            className="rounded-lg bg-gradient-to-r from-sky-400 to-emerald-400 px-4 py-2 text-sm font-bold text-slate-950"
          >
            Open Project →
          </Link>
          <button
            type="button"
            onClick={handleStartAnother}
            className="rounded-lg border border-slate-700 bg-slate-900 px-4 py-2 text-xs font-semibold text-slate-200 hover:border-sky-400/50"
          >
            Create Another Project
          </button>
        </div>
      </div>
    );
  }

  const readinessSteps = [
    title.trim().length >= 4,
    description.trim().length >= 10,
    requirements.length > 0 || newReqTitle.trim().length >= 3,
    deliverable.trim().length >= 4,
  ];
  const readyCount = readinessSteps.filter(Boolean).length;
  const readinessLabel =
    readyCount === 4
      ? "✨ Ready to publish"
      : readyCount === 0
        ? "0/4 steps · Fill in the details below"
        : `${readyCount}/4 steps ready`;

  return (
    <form
      onSubmit={handleFormSubmit}
      onKeyDown={handleFormKeyDown}
      noValidate
      aria-labelledby={inModal ? "composer-modal-title" : "quick-add-heading"}
      className={
        inModal
          ? "composer-form-inline space-y-4 pt-1"
          : "rounded-2xl border border-sky-400/25 bg-[#111725] p-6 shadow-2xl"
      }
    >
      {!inModal && (
        <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
          <h2 id="quick-add-heading" className="text-lg font-bold text-slate-100">
            Post Requirements
          </h2>
          <span className="font-mono text-xs text-slate-400">
            Public by default · Or make private and invite specific people
          </span>
        </div>
      )}

      <div className="composer-readiness mb-3 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-800 bg-[#0d111a] px-3 py-2">
        <div className="flex items-center gap-1.5" aria-hidden="true">
          {readinessSteps.map((done, idx) => (
            <span
              key={idx}
              className={`composer-pip h-2 w-6 rounded-full transition-all ${
                done ? "is-done bg-emerald-400" : "bg-slate-700"
              }`}
            />
          ))}
        </div>
        <span
          className={`font-mono text-[11px] font-semibold ${
            readyCount === 4 ? "text-emerald-300" : "text-slate-400"
          }`}
        >
          {readinessLabel}
        </span>
      </div>

      {/* Screen-reader live region for requirement additions, toggles, and reorders */}
      <div aria-live="polite" aria-atomic="true" className="sr-only">
        {liveAnnouncement}
      </div>

      {restoredDraft && (
        <div
          role="status"
          className="mb-4 rounded-lg border border-emerald-400/30 bg-emerald-400/10 px-3 py-2 text-xs text-emerald-300"
        >
          Your saved requirements draft was restored after sign-in (nothing was published automatically). Review your
          visibility setting ({visibility === "PRIVATE" ? "Private · Invite-Only" : "Public"}) and click Publish
          Requirements when ready.
        </div>
      )}

      {bountyResetNotice && (
        <div
          role="status"
          className="mb-4 rounded-lg border border-amber-400/35 bg-amber-400/10 px-3 py-2 text-xs text-amber-200"
        >
          {bountyResetNotice}
        </div>
      )}

      {error && (
        <div
          role="alert"
          className="mb-4 rounded-lg border border-rose-400/40 bg-rose-400/10 px-3 py-2 text-sm text-rose-200"
        >
          {error}
        </div>
      )}

      {aiSpecAssistEnabled && isAuthenticated && (
        aiLockedBehindPro ? (
          <section
            aria-label="Pro AI Spec Assistant"
            className="mb-4 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-sky-400/25 bg-sky-400/5 px-3.5 py-3 text-xs"
          >
            <div className="space-y-0.5">
              <div className="inline-flex items-center gap-1.5 font-semibold text-sky-200">
                <Sparkles size={14} aria-hidden="true" />
                <span>AI Spec Assistant{aiPixelArtEnabled ? " & 8-Bit Art" : ""} · Pro Perk</span>
              </div>
              <p className="text-[11px] text-slate-400">
                Turn short bulleted ideas into full Markdown specs ({aiSpecMonthlyLimit} per rolling 30 days
                {aiPixelArtEnabled ? ` + ${aiPixelArtMonthlyLimit} retro 8-bit images per rolling 30 days` : ""}) with Pro ({proAnnualPriceLabel}), subject to shared daily limits.
              </p>
            </div>
            <Link
              href="/account"
              className="inline-flex shrink-0 items-center gap-1 rounded-lg border border-sky-400/40 bg-sky-400/15 px-3 py-1.5 text-xs font-semibold text-sky-200 transition hover:border-sky-400/70"
            >
              Upgrade to Pro →
            </Link>
          </section>
        ) : (
        <section
          aria-label="AI Spec Assistant"
          className="mb-4 space-y-2.5 rounded-xl border border-sky-400/30 bg-sky-400/5 p-3.5"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="inline-flex items-center gap-2 text-xs font-semibold text-sky-200">
              <span className="inline-flex items-center gap-1.5">
                <Sparkles size={14} aria-hidden="true" />
                <span>AI Spec Assistant (Optional)</span>
              </span>
              <span className="rounded-full border border-sky-400/30 bg-sky-400/10 px-2 py-0.5 font-mono text-[10px] text-sky-300">
                {specQuotaRemaining !== null
                  ? `${specQuotaRemaining}/${aiSpecMonthlyLimit} left in rolling 30 days`
                  : `${aiSpecMonthlyLimit} per rolling 30 days included`}
              </span>
            </div>
            {aiUndoSnapshot?.key === currentKey && !proposal && !submitting && !aiExpanding && (
              <button
                type="button"
                onClick={handleUndoAiExpand}
                className="inline-flex items-center gap-1 rounded-md border border-slate-700 bg-slate-900 px-2 py-0.5 text-[11px] font-semibold text-slate-200 hover:border-sky-400/50"
              >
                <RotateCcw size={11} aria-hidden="true" />
                Undo AI Fill
              </button>
            )}
          </div>
          <p className="text-[11px] leading-relaxed text-slate-400">
            Sends your prompt and draft fields to our configured AI provider. Inputs and outputs may be reviewed or used for training. Omit personal, sensitive, or confidential
            data. AI can invent or miss requirements — review for accuracy before publishing. Successful requests count
            toward your rolling allowance even if discarded.{" "}
            <a
              href="/privacy"
              target="_blank"
              rel="noopener noreferrer"
              className="text-sky-300 underline hover:text-sky-200"
            >
              Privacy details ↗
            </a>
          </p>
          {proposal && (
            <section
              aria-label="Suggested additions"
              className="space-y-3 rounded-xl border border-sky-400/35 bg-[#0d111a] p-3.5 text-xs text-slate-200"
            >
              {proposal.key !== currentKey ? (
                <p className="text-amber-200">
                  Your draft changed while reviewing. Discard these suggestions to generate fresh ones.
                </p>
              ) : (
                <>
                  <div className="font-mono text-[11px] font-semibold uppercase tracking-wider text-sky-300">
                    Review suggested additions before applying
                  </div>
                  <div className="space-y-2">
                    {([
                      ["title", "Title"],
                      ["description", "Description"],
                      ["deliverable", "Deliverable"],
                      ["tagsText", "Tags"],
                    ] as const).map(([k, label]) =>
                      draft[k] !== proposal.fields[k] ? (
                        <div key={k} className="rounded-lg border border-slate-800 bg-[#07090e] p-2.5">
                          <div className="mb-1 font-mono text-[10px] font-semibold uppercase tracking-wider text-slate-400">
                            {label}
                          </div>
                          <p className="whitespace-pre-wrap break-words text-slate-200">{proposal.fields[k]}</p>
                        </div>
                      ) : null,
                    )}
                    {proposal.expandedDescription && (
                      <div className="space-y-2 rounded-lg border border-sky-400/25 bg-[#07090e] p-2.5">
                        <label className="flex cursor-pointer items-center gap-2 font-medium text-sky-200">
                          <input
                            type="checkbox"
                            checked={includeExpandedDescription}
                            onChange={(e) => setIncludeExpandedDescription(e.target.checked)}
                            className="h-3.5 w-3.5 rounded border-slate-600 bg-slate-900 accent-sky-400"
                          />
                          <span>Also replace existing description with expanded Markdown</span>
                        </label>
                        <p className="max-h-36 overflow-y-auto whitespace-pre-wrap break-words text-[11px] leading-relaxed text-slate-300">
                          {proposal.expandedDescription}
                        </p>
                      </div>
                    )}
                    {proposal.fields.requirements.length > requirements.length && (
                      <div className="rounded-lg border border-slate-800 bg-[#07090e] p-2.5">
                        <div className="mb-1.5 font-mono text-[10px] font-semibold uppercase tracking-wider text-slate-400">
                          New Checklist Items ({proposal.fields.requirements.length - requirements.length})
                        </div>
                        <ul className="space-y-1">
                          {proposal.fields.requirements.slice(requirements.length).map((item) => (
                            <li key={item.title} className="flex items-start gap-2 text-slate-200">
                              <span
                                className={`mt-0.5 shrink-0 rounded-full px-1.5 py-0.5 font-mono text-[9px] font-bold ${
                                  item.priority === "MUST_HAVE"
                                    ? "border border-sky-400/40 bg-sky-400/15 text-sky-300"
                                    : "border border-slate-700 bg-slate-800 text-slate-400"
                                }`}
                              >
                                {item.priority === "MUST_HAVE" ? "MUST" : "NICE"}
                              </span>
                              <span>{item.title}</span>
                            </li>
                          ))}
                        </ul>
                      </div>
                    )}
                  </div>
                </>
              )}
              <div className="flex flex-wrap items-center gap-2 pt-1">
                {proposal.key === currentKey && (
                  <button
                    type="button"
                    onClick={applySuggestion}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-gradient-to-r from-sky-400 to-emerald-400 px-3 py-1.5 text-xs font-bold text-slate-950 transition hover:brightness-105"
                  >
                    Apply additions
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => {
                    setProposal(null);
                    setIncludeExpandedDescription(false);
                  }}
                  className="rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs font-semibold text-slate-300 hover:border-slate-500 hover:text-slate-100"
                >
                  Discard suggestions
                </button>
              </div>
            </section>
          )}
          <label htmlFor="ai-spec-prompt" className="block text-[11px] leading-relaxed text-slate-300">
            Start from a short idea or bullet list — or leave this blank to build on the fields below. AI drafts a
            suggested <strong className="font-semibold text-slate-100">title, Markdown description, checklist, deliverable, and tags</strong>{" "}
            for you to review and edit before anything is posted.
          </label>
          <textarea
            id="ai-spec-prompt"
            value={aiPrompt}
            onChange={(e) => setAiPrompt(e.target.value)}
            rows={2}
            maxLength={2500}
            disabled={submitting || !!proposal || aiExpanding || aiBlockedForPrivate}
            placeholder="e.g. CLI tool to sync Obsidian notes to Notion — two-way markdown sync, conflict preview, dry-run mode"
            className="w-full rounded-lg border border-slate-700 bg-[#07090e] px-3 py-2 text-xs text-slate-100 focus:border-sky-400 focus:outline-none disabled:opacity-50"
          />
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-[11px] text-slate-400">
              {aiBlockedForPrivate
                ? "Disabled while Visibility is Private on this deployment."
                : "Optional — fills empty fields below (with an option to replace your description) and never auto-publishes."}
            </span>
            <button
              type="button"
              onClick={handleExpandWithAi}
              disabled={submitting || !!proposal || aiExpanding || aiBlockedForPrivate}
              className="inline-flex items-center gap-1.5 rounded-lg border border-sky-400/40 bg-sky-400/15 px-3 py-1.5 text-xs font-semibold text-sky-200 transition hover:border-sky-400/70 disabled:opacity-50"
            >
              <Sparkles size={13} aria-hidden="true" />
              <span>
                {aiExpanding
                  ? "Drafting spec..."
                  : title.trim() || description.trim() || requirements.length > 0
                    ? "Expand Draft with AI"
                    : "Draft Full Spec with AI"}
              </span>
            </button>
          </div>
          {aiExpandError && (
            <p role="alert" className="text-xs text-rose-300">
              {aiExpandError}
            </p>
          )}
        </section>
        )
      )}

      <div className="space-y-4">
        <div>
          <label htmlFor="req-title" className="mb-1 flex items-center justify-between text-xs font-semibold text-slate-300">
            <span>Project Title *</span>
            <span id="req-title-hint" className="font-mono text-[11px] font-normal text-slate-500">
              Min 4 chars · {title.trim().length}/140
            </span>
          </label>
          <input
            ref={titleInputRef}
            id="req-title"
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            required
            maxLength={140}
            aria-invalid={Boolean(fieldErrors.title)}
            aria-describedby="req-title-hint"
            placeholder="What needs to be built?"
            className="w-full rounded-lg border border-slate-700 bg-[#07090e] px-3 py-2 text-sm text-slate-100 focus:border-sky-400 focus:outline-none"
          />
        </div>

        <div>
          <label htmlFor="req-desc" className="mb-1 flex items-center justify-between text-xs font-semibold text-slate-300">
            <span>Problem Context &amp; Description *</span>
            <span id="req-desc-hint" className="font-mono text-[11px] font-normal text-slate-500">
              Min 10 chars
            </span>
          </label>
          <textarea
            id="req-desc"
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            required
            rows={3}
            aria-invalid={Boolean(fieldErrors.description)}
            aria-describedby="req-desc-hint"
            placeholder="Describe who needs this and what problem it solves..."
            className="w-full rounded-lg border border-slate-700 bg-[#07090e] px-3 py-2 text-sm text-slate-100 focus:border-sky-400 focus:outline-none"
          />
        </div>

        <div>
          <label htmlFor="req-item-input" className="mb-1 flex items-center justify-between text-xs font-semibold text-slate-300">
            <span>Itemized Requirements * ({requirements.length})</span>
            <span id="req-item-hint" className="font-mono text-[11px] font-normal text-slate-500">
              Press Enter to add · Click MUST/NICE to toggle
            </span>
          </label>
          <div className="flex gap-2">
            <input
              ref={reqInputRef}
              id="req-item-input"
              value={newReqTitle}
              onChange={(e) => setNewReqTitle(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  handleAddRequirement();
                }
              }}
              aria-invalid={Boolean(fieldErrors.requirements)}
              aria-describedby="req-item-hint"
              placeholder="Type a requirement (3+ chars) and press Enter..."
              className="flex-1 rounded-lg border border-slate-700 bg-[#07090e] px-3 py-2 text-sm text-slate-100 focus:border-sky-400 focus:outline-none"
            />
            <button
              type="button"
              onClick={handleAddRequirement}
              className="rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-xs font-semibold text-slate-100 hover:border-sky-400/50"
            >
              + Add
            </button>
          </div>

          {requirements.length === 0 ? (
            <p className="mt-2 text-xs text-slate-500">
              No requirements added yet. Type one above and press Enter.
            </p>
          ) : (
            <ul ref={reqListRef} className="mt-2 space-y-1.5" aria-label="Added requirements">
              {requirements.map((item, idx) => (
                <li
                  key={`${item.title}-${idx}`}
                  className="flex items-center justify-between gap-2 rounded-lg border border-slate-800 bg-[#07090e] px-3 py-1.5 text-sm"
                >
                  <div className="flex min-w-0 items-center gap-2">
                    <button
                      type="button"
                      data-req-control={`toggle-${idx}`}
                      onClick={() => togglePriority(idx)}
                      aria-label={`Toggle priority for ${item.title}, currently ${
                        item.priority === "MUST_HAVE" ? "must have" : "nice to have"
                      }`}
                      className={`shrink-0 rounded-full px-2 py-0.5 font-mono text-[11px] font-bold ${
                        item.priority === "MUST_HAVE"
                          ? "border border-sky-400/40 bg-sky-400/15 text-sky-300"
                          : "border border-slate-700 bg-slate-800 text-slate-400"
                      }`}
                    >
                      {item.priority === "MUST_HAVE" ? "MUST" : "NICE"}
                    </button>
                    <span className="truncate text-slate-200">{item.title}</span>
                  </div>
                  <div className="flex shrink-0 items-center gap-1 text-xs">
                    <button
                      type="button"
                      data-req-control={`move-up-${idx}`}
                      onClick={() => moveRequirement(idx, -1)}
                      disabled={idx === 0}
                      aria-label={`Move "${item.title}" up`}
                      className="rounded px-1.5 py-0.5 text-slate-400 hover:text-slate-100 disabled:opacity-30"
                    >
                      ↑
                    </button>
                    <button
                      type="button"
                      data-req-control={`move-down-${idx}`}
                      onClick={() => moveRequirement(idx, 1)}
                      disabled={idx === requirements.length - 1}
                      aria-label={`Move "${item.title}" down`}
                      className="rounded px-1.5 py-0.5 text-slate-400 hover:text-slate-100 disabled:opacity-30"
                    >
                      ↓
                    </button>
                    <button
                      type="button"
                      data-req-control={`remove-${idx}`}
                      onClick={() => removeRequirement(idx)}
                      aria-label={`Remove requirement: ${item.title}`}
                      className="rounded px-1.5 py-0.5 text-slate-500 hover:text-rose-400"
                    >
                      ✕
                    </button>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </div>

        <div className="grid gap-3 sm:grid-cols-2">
          <div>
            <label htmlFor="req-deliverable" className="mb-1 block text-xs font-semibold text-slate-300">
              Desired Deliverable *
            </label>
            <input
              id="req-deliverable"
              value={deliverable}
              onChange={(e) => setDeliverable(e.target.value)}
              required
              aria-invalid={Boolean(fieldErrors.deliverable)}
              placeholder="e.g. Open-source repo + Docker image"
              className="w-full rounded-lg border border-slate-700 bg-[#07090e] px-3 py-2 text-sm text-slate-100 focus:border-sky-400 focus:outline-none"
            />
          </div>

          <div>
            <label htmlFor="req-tags" className="mb-1 flex items-center justify-between text-xs font-semibold text-slate-300">
              <span>Tags (Optional)</span>
              <span id="req-tags-hint" className="font-mono text-[11px] font-normal text-slate-500">
                Comma-separated
              </span>
            </label>
            <input
              id="req-tags"
              value={tagsText}
              onChange={(e) => setTagsText(e.target.value)}
              aria-describedby="req-tags-hint"
              placeholder="devtools, docker, ai"
              className="w-full rounded-lg border border-slate-700 bg-[#07090e] px-3 py-2 text-sm text-slate-100 focus:border-sky-400 focus:outline-none"
            />
          </div>
        </div>

        <div className="space-y-2 rounded-xl border border-slate-800 bg-[#0d111a] p-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <label htmlFor="req-acceptance-checks" className="text-xs font-semibold text-slate-300">
              Executable Acceptance Checks (Optional)
            </label>
            <button
              type="button"
              aria-expanded={showAcceptanceChecks}
              onClick={() => setShowAcceptanceChecks((open) => !open)}
              className="font-mono text-[11px] font-semibold text-sky-300 hover:underline"
            >
              {showAcceptanceChecks ? "Hide" : "Add local/CI check commands"}
            </button>
          </div>
          {showAcceptanceChecks && (
            <div className="space-y-1.5">
              <textarea
                id="req-acceptance-checks"
                rows={3}
                maxLength={4000}
                value={acceptanceChecks}
                onChange={(e) => setAcceptanceChecks(e.target.value)}
                placeholder={"REQ-1: npm test -- --grep offline\nREQ-2: node ./cli.js --help"}
                className="w-full rounded-lg border border-slate-700 bg-[#07090e] px-3 py-2 font-mono text-xs text-slate-100 focus:border-sky-400 focus:outline-none"
              />
              <p className="text-[11px] text-slate-500">
                One check per line (e.g. <code>REQ-1: command</code>). Never executed on GetReqs—exported into a downloadable local/CI runner for builders.
              </p>
            </div>
          )}
        </div>

        <div className="grid gap-3 sm:grid-cols-2">
          <div>
            <label htmlFor="req-visibility" className="mb-1 block text-xs font-semibold text-slate-300">
              Visibility
            </label>
            <select
              id="req-visibility"
              value={visibility}
              onChange={(e) => setVisibility(e.target.value as ProjectVisibility)}
              className="w-full rounded-lg border border-slate-700 bg-[#07090e] px-3 py-2 text-sm text-slate-100"
            >
              <option value="PUBLIC">Public — Anyone can browse and vote</option>
              <option value="PRIVATE">Private — Only people you invite</option>
            </select>
          </div>

          {billingEnabled && (
            <div>
              <label htmlFor="req-bounty" className="mb-1 block text-xs font-semibold text-slate-300">
                {formatComposerBountyLabel(isMockBilling)}
              </label>
              <select
                id="req-bounty"
                value={bountyDollars}
                onChange={(e) => setBountyDollars(Number(e.target.value))}
                aria-describedby="req-bounty-hint"
                className="w-full rounded-lg border border-slate-700 bg-[#07090e] px-3 py-2 text-sm text-slate-100"
              >
                <option value={0}>$0 — Open / Unpaid</option>
                <option value={250} disabled={isAuthenticated && !canOfferBounty}>
                  {isMockBilling ? "$250 — Official Account (Simulated Mock)" : "$250 — Official Account"}
                </option>
                <option value={1000} disabled={isAuthenticated && !canOfferBounty}>
                  {isMockBilling ? "$1,000 — Official Account (Simulated Mock)" : "$1,000 — Official Account"}
                </option>
                <option value={2500} disabled={isAuthenticated && !canOfferBounty}>
                  {isMockBilling ? "$2,500 — Official Account (Simulated Mock)" : "$2,500 — Official Account"}
                </option>
              </select>
              <p id="req-bounty-hint" className="mt-1 text-[11px] text-amber-300/90">
                {formatComposerBountyHint({ isAuthenticated, canOfferBounty, isMockBilling })}
              </p>
            </div>
          )}
        </div>

        <div className="space-y-2 rounded-xl border border-slate-800 bg-[#0d111a] p-3.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <label htmlFor="req-image-file" className="text-xs font-semibold text-slate-300">
              Project Images (Optional · PNG/JPEG/WebP/GIF, max 5 MB)
            </label>
            {uploadsEnabled && (
              <span className="font-mono text-[11px] text-slate-500">
                {stagedImages.length}/{MAX_STAGED_IMAGES} staged
              </span>
            )}
          </div>

          {!uploadsEnabled ? (
            <p className="text-xs text-slate-400">
              Image uploads are not yet enabled on this deployment (requires object storage configuration). You can
              add images later once storage is enabled.
            </p>
          ) : isAuthenticated ? (
            <>
              <input
                id="req-image-file"
                type="file"
                accept="image/png,image/jpeg,image/webp,image/gif"
                onChange={handleStageImageFile}
                disabled={generatingPixelArt || submitting || stagedImages.length >= MAX_STAGED_IMAGES}
                className="w-full rounded-lg border border-slate-700 bg-[#07090e] px-2.5 py-1.5 text-xs text-slate-200"
              />
              {aiPixelArtEnabled && (
                aiLockedBehindPro ? (
                  <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-emerald-400/20 bg-emerald-400/5 px-3 py-2 text-[11px] text-slate-300">
                    <span>
                      Retro 8-bit art generation ({aiPixelArtMonthlyLimit} per rolling 30 days) is included with Pro ({proAnnualPriceLabel}), subject to shared daily limits.
                    </span>
                    <Link href="/account" className="font-semibold text-emerald-300 hover:underline">
                      Upgrade to Pro →
                    </Link>
                  </div>
                ) : (
                <div className="space-y-2 pt-1">
                  {art && (
                    <section
                      aria-label="Generated 8-bit art preview"
                      className="space-y-2.5 rounded-xl border border-emerald-400/35 bg-[#0d111a] p-3 text-xs text-slate-200"
                    >
                      <div className="font-mono text-[11px] font-semibold uppercase tracking-wider text-emerald-300">
                        Review 8-bit illustration before staging
                      </div>
                      {art.key === artKey && stagedImages.length < MAX_STAGED_IMAGES ? (
                        <div className="flex flex-wrap items-start gap-3">
                          <ArtPreview file={art.file} alt={art.altText} />
                          <div className="min-w-0 flex-1 space-y-2">
                            <p className="text-[11px] text-slate-400">
                              <span className="font-semibold text-slate-300">Alt text:</span> {art.altText}
                            </p>
                            <div className="flex flex-wrap items-center gap-2">
                              <button
                                type="button"
                                onClick={() => {
                                  const item = {
                                    id: crypto.randomUUID(),
                                    file: art.file,
                                    previewUrl: URL.createObjectURL(art.file),
                                    altText: art.altText,
                                    pixelated: true,
                                  };
                                  setStagedImages((prev) => [...prev, item]);
                                  setArt(null);
                                }}
                                className="inline-flex items-center gap-1.5 rounded-lg bg-gradient-to-r from-emerald-400 to-sky-400 px-3 py-1.5 text-xs font-bold text-slate-950 transition hover:brightness-105"
                              >
                                Add illustration
                              </button>
                              <button
                                type="button"
                                onClick={() => setArt(null)}
                                className="rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs font-semibold text-slate-300 hover:border-slate-500 hover:text-slate-100"
                              >
                                Discard illustration
                              </button>
                            </div>
                          </div>
                        </div>
                      ) : (
                        <div className="space-y-2">
                          <p className="text-amber-200">
                            Check your draft and attachment limit before adding this image.
                          </p>
                          <button
                            type="button"
                            onClick={() => setArt(null)}
                            className="rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs font-semibold text-slate-300 hover:border-slate-500 hover:text-slate-100"
                          >
                            Discard illustration
                          </button>
                        </div>
                      )}
                    </section>
                  )}
                  <p className="text-[11px] leading-relaxed text-slate-400">
                    Sends your title, first 600 context characters, and style hint to our configured AI provider. Omit
                    personal, sensitive, or confidential data. Inputs and outputs may be reviewed or used for training. Check artwork and rights before publishing. Successful
                    requests count toward your rolling allowance even if discarded.{" "}
                    <a
                      href="/privacy"
                      target="_blank"
                      rel="noopener noreferrer"
                      className="text-sky-300 underline hover:text-sky-200"
                    >
                      Privacy details ↗
                    </a>
                  </p>
                  <div className="flex flex-wrap items-center gap-2">
                    <input
                      id="ai-pixel-art-hint"
                      type="text"
                      value={pixelArtStyleHint}
                      onChange={(e) => setPixelArtStyleHint(e.target.value)}
                      maxLength={160}
                      disabled={!!art || submitting || generatingPixelArt || aiBlockedForPrivate || stagedImages.length >= MAX_STAGED_IMAGES}
                      placeholder="Optional 8-bit style hint (e.g. retro terminal, neon cyan)..."
                      className="min-w-0 flex-1 rounded-lg border border-slate-700 bg-[#07090e] px-2.5 py-1.5 text-xs text-slate-100 focus:border-emerald-400 focus:outline-none disabled:opacity-50"
                    />
                    <button
                      type="button"
                      onClick={handleGeneratePixelArt}
                      disabled={!!art || submitting || generatingPixelArt || aiBlockedForPrivate || stagedImages.length >= MAX_STAGED_IMAGES}
                      className="inline-flex shrink-0 items-center gap-1.5 rounded-lg border border-emerald-400/40 bg-emerald-400/10 px-3 py-1.5 text-xs font-semibold text-emerald-300 transition hover:border-emerald-400/70 disabled:opacity-50"
                    >
                      <Sparkles size={13} aria-hidden="true" />
                      <span>{generatingPixelArt ? "Drawing 8-bit art..." : "Generate 8-Bit Art"}</span>
                    </button>
                  </div>
                  <p className="font-mono text-[10px] text-slate-500">
                    {pixelQuotaRemaining !== null
                      ? `${pixelQuotaRemaining}/${aiPixelArtMonthlyLimit} 8-bit generations left in rolling 30 days`
                      : `${aiPixelArtMonthlyLimit} per rolling 30 days included · available to review`}
                  </p>
                </div>
                )
              )}
              {stagedImageError && (
                <p role="alert" className="text-xs text-rose-300">
                  {stagedImageError}
                </p>
              )}
              {stagedImages.length > 0 && (
                <ul className="space-y-2 pt-1" aria-label="Staged project images">
                  {stagedImages.map((img) => (
                    <li
                      key={img.id}
                      className="flex flex-wrap items-center gap-2.5 rounded-lg border border-slate-800 bg-[#07090e] p-2"
                    >
                      <img
                        src={img.previewUrl}
                        alt={img.altText || "Staged project image"}
                        className={`h-12 w-16 shrink-0 rounded object-cover ${img.pixelated ? "[image-rendering:pixelated]" : ""}`}
                      />
                      <input
                        type="text"
                        value={img.altText}
                        onChange={(e) =>
                          setStagedImages((prev) =>
                            prev.map((item) => (item.id === img.id ? { ...item, altText: e.target.value } : item)),
                          )
                        }
                        aria-label={`Alt text for ${img.file.name}`}
                        maxLength={200}
                        placeholder="Describe this image for accessibility..."
                        className="min-w-0 flex-1 rounded-md border border-slate-700 bg-[#0d111a] px-2.5 py-1 text-xs text-slate-100"
                      />
                      <button
                        type="button"
                        onClick={() => removeStagedImage(img.id)}
                        aria-label={`Remove staged image ${img.file.name}`}
                        className="rounded px-2 py-1 text-xs text-slate-400 hover:text-rose-300"
                      >
                        ✕
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </>
          ) : (
            <p className="text-xs text-slate-400">
              Sign in first to attach screenshots, wireframes, or mockups (you can also add images right after
              publishing).
            </p>
          )}
        </div>
      </div>

      <div className="mt-6 flex flex-wrap items-center justify-between gap-3 border-t border-slate-800 pt-4">
        <span className="text-xs text-slate-400">
          {isAuthenticated
            ? "Signed in — press Ctrl/Cmd+Enter or click Publish."
            : draftStorageEnabled
              ? "Continue to save a draft in this tab, then review it after signing in."
              : "Sign in to post requirements."}
        </span>
        <button
          type="submit"
          disabled={submitting || aiExpanding || generatingPixelArt || !!proposal || !!art}
          className="rounded-lg bg-gradient-to-r from-sky-400 to-emerald-400 px-5 py-2 text-sm font-bold text-slate-950 disabled:opacity-60"
        >
          {submitting
            ? "Publishing..."
            : isAuthenticated
              ? "Publish Requirements"
              : draftStorageEnabled
                ? "Save Draft & Sign in to Review"
                : "Sign In"}
        </button>
      </div>
    </form>
  );
}

function ArtPreview({ file, alt }: { file: File; alt: string }) {
  const image = useRef<HTMLImageElement>(null);
  useEffect(() => {
    const url = URL.createObjectURL(file);
    if (image.current) image.current.src = url;
    return () => URL.revokeObjectURL(url);
  }, [file]);
  return (
    <img
      ref={image}
      alt={alt}
      className="h-32 w-32 shrink-0 rounded-lg border border-slate-700/80 bg-[#07090e] object-contain [image-rendering:pixelated]"
    />
  );
}
