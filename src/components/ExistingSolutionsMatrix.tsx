"use client";

import { GroundedSearchResult } from "@/components/GroundedSearchResult";
import type { GroundedAnswer } from "@/lib/ai/discovery-providers";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  Copy,
  Download,
  ExternalLink,
  FileJson,
  HelpCircle,
  Plus,
  RefreshCw,
  Search,
  Sparkles,
  Trash2,
  XCircle,
} from "lucide-react";
import {
  areCandidateIdentitiesCompatible,
  buildAlternativesResearchPrompt,
  buildInternalCatalogQuery,
  buildMatrixExportJson,
  buildMatrixRequirementRefs,
  computeVerificationContextKey,
  canConfirmObservation,
  extractBudgetFromDescription,
  extractCandidateIdentityKey,
  formatMatrixExportCsv,
  formatMatrixPassagesCsv,
  formatMatrixSummaryText,
  getCandidateCell,
  isCellHumanVerified,
  isCellSubstantiated,
  isCellUntouched,
  isCellVerdictFlipped,
  isCellVerificationStale,
  mergeResearchCandidates,
  parseAlternativesImportJson,
  rankAlternativeCandidates,
  remapAssessments,
  sanitizeExternalHttpsUrl,
  type AlternativeAssessment,
  type AlternativeCandidate,
  type AlternativeCellStatus,
  type AlternativeEvidenceSource,
  type InternalDiscoveryMatch,
  type MatrixRequirementRef,
  type RejectedCandidateRef,
} from "@/lib/existing-solutions";
import type { SpecBuilderDraft } from "@/lib/spec-builder";

interface QuotaBadge {
  remaining: number;
  limit: number;
  resetAt?: string;
}

export interface GroundedDiscoveryState {
  answer: GroundedAnswer;
  requirementsSnapshot: MatrixRequirementRef[];
}

interface ExistingSolutionsMatrixProps {
  appName: string;
  draft: SpecBuilderDraft;
  candidates: AlternativeCandidate[];
  onChangeCandidates: (next: AlternativeCandidate[]) => void;
  seededToolNames?: readonly string[];
  onFocusUnmetGaps?: (unmetKeys: string[], topCandidateName: string) => void;
  aiDiscoveryEnabled?: boolean;
  aiDiscoveryProcessor?: string;
  isProActive?: boolean;
  discoveryQuota?: QuotaBadge | null;
  sharedDiscoveryQuota?: QuotaBadge | null;
  onUpdateQuota?: (personal: QuotaBadge | null | undefined, shared?: QuotaBadge | null) => void;
  groundedDiscovery?: GroundedDiscoveryState | null;
  onChangeGroundedDiscovery?: (next: GroundedDiscoveryState | null) => void;
}

export function QuotaResetTime({ resetAt }: { resetAt: string }) {
  // Match server and client during hydration before applying the browser time zone.
  const [local, setLocal] = useState(false);
  useEffect(() => setLocal(true), []);
  return <time dateTime={resetAt}>{local ? formatResetTimestamp(resetAt) : resetAt}</time>;
}

function formatResetTimestamp(resetAt: string): string {
  try {
    return new Date(resetAt).toLocaleString(undefined, {
      year: "numeric", month: "short", day: "numeric",
      hour: "numeric", minute: "2-digit", second: "2-digit",
      timeZoneName: "short",
    });
  } catch {
    return resetAt;
  }
}

const STATUS_BADGE: Record<
  AlternativeCellStatus,
  { symbol: string; label: string; cellClass: string }
> = {
  MET: {
    symbol: "✓",
    label: "Met",
    cellClass: "border-emerald-400/35 bg-emerald-400/15 text-emerald-200 hover:border-emerald-400/70",
  },
  PARTIAL: {
    symbol: "~",
    label: "Partial",
    cellClass: "border-amber-400/35 bg-amber-400/15 text-amber-200 hover:border-amber-400/70",
  },
  UNMET: {
    symbol: "✕",
    label: "Unmet",
    cellClass: "border-rose-400/40 bg-rose-400/15 text-rose-200 hover:border-rose-400/70",
  },
  UNKNOWN: {
    symbol: "?",
    label: "Unknown",
    cellClass: "border-slate-700 bg-[#0d111a] text-slate-400 hover:border-sky-400/50 hover:text-slate-200",
  },
};

const SOURCE_LABELS: Record<AlternativeEvidenceSource, string> = {
  DOCUMENTED: "Documented",
  COMMUNITY_TESTED: "Independently tested",
  REQUESTER_CONFIRMED: "Requester-confirmed",
};

export function ExistingSolutionsMatrix({
  appName,
  draft,
  candidates,
  onChangeCandidates,
  seededToolNames = [],
  onFocusUnmetGaps,
  aiDiscoveryEnabled = false,
  aiDiscoveryProcessor,
  isProActive = false,
  discoveryQuota: liftedDiscoveryQuota,
  sharedDiscoveryQuota: liftedSharedQuota,
  onUpdateQuota,
  groundedDiscovery: liftedGroundedDiscovery,
  onChangeGroundedDiscovery,
}: ExistingSolutionsMatrixProps) {
  const requirements = useMemo(
    () => buildMatrixRequirementRefs(draft.requirements),
    [draft.requirements],
  );
  const budgetSummary = useMemo(
    () => extractBudgetFromDescription(draft.description),
    [draft.description],
  );
  const ranked = useMemo(
    () =>
      rankAlternativeCandidates(candidates, requirements, {
        budgetText: budgetSummary,
        description: draft.description,
      }),
    [candidates, requirements, budgetSummary, draft.description],
  );

  // Internal GetReqs search state
  const [searchingInternal, setSearchingInternal] = useState(false);
  const [internalMatches, setInternalMatches] = useState<InternalDiscoveryMatch[] | null>(null);
  const [internalError, setInternalError] = useState<string | null>(null);
  const [aiDiscovering, setAiDiscovering] = useState(false);
  const [aiDiscoveryNote, setAiDiscoveryNote] = useState<string | null>(null);
  const [refreshingQuota, setRefreshingQuota] = useState(false);
  const [localDiscoveryQuota, setLocalDiscoveryQuota] = useState<QuotaBadge | null>(null);
  const [localSharedQuota, setLocalSharedQuota] = useState<QuotaBadge | null>(null);
  const [bonusCredits, setBonusCredits] = useState<number | null>(null);
  const [topupConfig, setTopupConfig] = useState<{
    enabled: boolean;
    creditsPerDollar: number;
    minDollars: number;
    maxDollars: number;
  } | null>(null);
  const [showInlineTopup, setShowInlineTopup] = useState(false);
  const [inlineTopupDollars, setInlineTopupDollars] = useState("5");
  const [startingTopup, setStartingTopup] = useState(false);

  const discoveryQuota = onUpdateQuota ? (liftedDiscoveryQuota ?? null) : localDiscoveryQuota;
  const sharedDiscoveryQuota = onUpdateQuota ? (liftedSharedQuota ?? null) : localSharedQuota;

  const quotaChannelRef = useRef<BroadcastChannel | null>(null);
  const lastAutoRefreshRef = useRef(0);
  const refreshBusyRef = useRef(false);
  const refreshPendingRef = useRef(false);
  const scanBusyRef = useRef(false);
  const hasQuota = Boolean(discoveryQuota || sharedDiscoveryQuota);

  // An invalidation is sufficient. Neither account data nor a potentially
  // stale reservation-time balance should travel between tabs.
  const broadcastQuotaUpdate = useCallback(() => {
    try {
      quotaChannelRef.current?.postMessage({ type: "discovery-quota" });
    } catch {
      // Closed or unsupported channel. Focus and manual refresh still work.
    }
  }, []);

  const applyQuotaUpdate = useCallback(
    (personal: QuotaBadge | null | undefined, shared?: QuotaBadge | null) => {
      if (onUpdateQuota) onUpdateQuota(personal, shared);
      else {
        if (personal !== undefined) setLocalDiscoveryQuota(personal);
        if (shared !== undefined) setLocalSharedQuota(shared);
      }
    },
    [onUpdateQuota],
  );

  const personalQuotaExhausted =
    discoveryQuota !== null && discoveryQuota.remaining === 0 && (bonusCredits ?? 0) === 0;
  const sharedQuotaExhausted = sharedDiscoveryQuota !== null && sharedDiscoveryQuota.remaining === 0;
  const usePaidCredit = (bonusCredits ?? 0) > 0 &&
    (sharedQuotaExhausted || discoveryQuota?.remaining === 0);
  const discoveryQuotaExhausted = !usePaidCredit && (personalQuotaExhausted || sharedQuotaExhausted);

  // Manual candidate form state
  const [localGroundedDiscovery, setLocalGroundedDiscovery] = useState<GroundedDiscoveryState | null>(null);
  const groundedDiscovery = onChangeGroundedDiscovery
    ? (liftedGroundedDiscovery ?? null)
    : localGroundedDiscovery;
  const setGroundedDiscovery = onChangeGroundedDiscovery ?? setLocalGroundedDiscovery;
  const [showAddForm, setShowAddForm] = useState(false);
  const [newName, setNewName] = useState("");
  const [newUrl, setNewUrl] = useState("");
  const [newPricing, setNewPricing] = useState("");
  const [newSummary, setNewSummary] = useState("");
  const [addError, setAddError] = useState<string | null>(null);

  // BYO-AI research prompt, portable export & JSON import state
  const [promptCopied, setPromptCopied] = useState(false);
  const [summaryCopied, setSummaryCopied] = useState(false);
  const [showImport, setShowImport] = useState(false);
  const [importText, setImportText] = useState("");
  const [importError, setImportError] = useState<string | null>(null);
  const [importWarnings, setImportWarnings] = useState<string[]>([]);

  // Active selected matrix cell for evidence inspection & editing
  const [selectedCell, setSelectedCell] = useState<{
    candidateId: string;
    requirementKey: string;
  } | null>(null);

  const rejectedCandidates: RejectedCandidateRef[] = useMemo(
    () =>
      candidates
        .filter((c) => c.rejected)
        .map((c) => ({ name: c.name, reason: c.rejectionReason ?? null })),
    [candidates],
  );

  const referenceToolNames = useMemo(() => {
    const rejectedSet = new Set(rejectedCandidates.map((r) => r.name.trim().toLowerCase()));
    return Array.from(
      new Set([
        ...seededToolNames,
        ...candidates.filter((c) => !c.rejected).map((c) => c.name),
      ]),
    ).filter((name) => !rejectedSet.has(name.trim().toLowerCase()));
  }, [candidates, seededToolNames, rejectedCandidates]);

  const researchPrompt = useMemo(
    () =>
      buildAlternativesResearchPrompt({
        title: draft.title,
        description: draft.description,
        deliverable: draft.deliverable,
        requirements,
        existingCandidateNames: referenceToolNames,
        rejectedCandidates,
      }),
    [draft.title, draft.description, draft.deliverable, requirements, referenceToolNames, rejectedCandidates],
  );

  const latest = useRef({ candidates, draft });
  const mounted = useRef(true);
  useEffect(() => {
    latest.current = { candidates, draft };
  }, [candidates, draft]);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);
  useEffect(() => {
    setSelectedCell(null);
  }, [requirements]);

  function getExportFileStem(): string {
    const slug = draft.title
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 48);
    return `${slug || "getreqs"}-alternatives-matrix`;
  }

  async function handleCopyMatrixSummary() {
    const text = formatMatrixSummaryText({
      title: draft.title,
      requirements,
      ranked,
    });
    try {
      await navigator.clipboard.writeText(text);
      setSummaryCopied(true);
      setTimeout(() => {
        if (mounted.current) setSummaryCopied(false);
      }, 2200);
    } catch {
      setInternalError("Could not copy the summary. Allow clipboard access or download the matrix.");
    }
  }

  function triggerTextDownload(filename: string, content: string, mimeType: string) {
    const blob = new Blob([content], { type: mimeType });
    const objectUrl = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = objectUrl;
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(objectUrl), 1000);
  }

  function handleDownloadMatrixJson() {
    const payload = buildMatrixExportJson({
      title: draft.title,
      requirements,
      ranked,
    });
    triggerTextDownload(
      `${getExportFileStem()}.json`,
      JSON.stringify(payload),
      "application/json;charset=utf-8",
    );
  }

  function handleDownloadMatrixCsv() {
    const csv = formatMatrixExportCsv({ requirements, ranked });
    triggerTextDownload(`${getExportFileStem()}.csv`, csv, "text/csv;charset=utf-8");
  }

  function handleDownloadPassagesCsv() {
    const csv = formatMatrixPassagesCsv({ requirements, ranked });
    triggerTextDownload(`${getExportFileStem()}-passages.csv`, csv, "text/csv;charset=utf-8");
  }

  async function handleRunAiWebDiscovery() {
    scanBusyRef.current = true;
    setAiDiscovering(true);
    setInternalError(null);
    setAiDiscoveryNote(null);
    try {
      const res = await fetch("/api/ai/discover-solutions", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          ...(usePaidCredit ? { "X-Use-Discovery-Credit": "1" } : {}),
        },
        body: JSON.stringify({
          title: draft.title,
          description: draft.description,
          deliverable: draft.deliverable,
          tags: draft.tagsText
            .split(",")
            .map((t) => t.trim())
            .filter(Boolean),
          visibility: "PUBLIC",
          requirements: draft.requirements,
          existingCandidateNames: referenceToolNames,
          rejectedCandidates,
        }),
      });
      const json = (await res.json()) as {
        candidates?: AlternativeCandidate[];
        processorLabel?: string;
        groundedAnswer?: GroundedAnswer;
        transientOnly?: boolean;
        quota?: QuotaBadge;
        sharedQuota?: QuotaBadge;
        bonusCredits?: number;
        topup?: { enabled: boolean; creditsPerDollar: number; minDollars: number; maxDollars: number };
        scope?: "personal" | "shared";
        error?: string;
      };
      const nextPersonal =
        json.quota && typeof json.quota.remaining === "number" && typeof json.quota.limit === "number"
          ? json.quota
          : undefined;
      const nextShared =
        json.sharedQuota &&
        typeof json.sharedQuota.remaining === "number" &&
        typeof json.sharedQuota.limit === "number"
          ? json.sharedQuota
          : undefined;
      if (nextPersonal !== undefined || nextShared !== undefined) {
        if (mounted.current) applyQuotaUpdate(nextPersonal, nextShared);
      }
      if (mounted.current && typeof json.bonusCredits === "number") {
        setBonusCredits(json.bonusCredits);
      }
      if (mounted.current && json.topup) {
        setTopupConfig(json.topup);
      }
      if (!mounted.current) return;
      if (res.ok && json.groundedAnswer) {
        setGroundedDiscovery({
          answer: json.groundedAnswer,
          requirementsSnapshot: requirements,
        });
        return;
      }
      if (!res.ok || !json.candidates) {
        setInternalError(json.error ?? "External AI discovery scan could not complete.");
        return;
      }
      const current = latest.current;
      const incoming = json.candidates.map(c => ({
        ...c,
        assessments: remapAssessments(c.assessments, draft.requirements, current.draft.requirements),
      }));
      onChangeCandidates(mergeResearchCandidates(current.candidates, incoming));
      setAiDiscoveryNote(
        `Reviewed ${json.candidates.length} documented candidate${json.candidates.length === 1 ? "" : "s"} via ${json.processorLabel ?? aiDiscoveryProcessor ?? "configured AI search"}. Click any cell to verify evidence or mark Requester-confirmed.`,
      );
    } catch {
      setInternalError("Network error while running external AI discovery.");
    } finally {
      scanBusyRef.current = false;
      setAiDiscovering(false);
      broadcastQuotaUpdate();
      // Failures can refund only the personal slot. Also reconcile if another
      // tab completed while this scan was in flight.
      if (mounted.current) void handleRefreshQuota();
    }
  }

  const handleRefreshQuota = useCallback(
    async (options?: { broadcast?: boolean }) => {
      if (refreshBusyRef.current || scanBusyRef.current) {
        refreshPendingRef.current = true;
        return;
      }
      refreshBusyRef.current = true;
      setRefreshingQuota(true);
      try {
        do {
          refreshPendingRef.current = false;
          lastAutoRefreshRef.current = Date.now();
          const res = await fetch("/api/ai/discover-solutions", {
            method: "GET",
            cache: "no-store",
            credentials: "same-origin",
          });
          if (!res.ok) continue;
          const json = (await res.json()) as {
            quota?: QuotaBadge | null;
            sharedQuota?: QuotaBadge | null;
            bonusCredits?: number;
            topup?: { enabled: boolean; creditsPerDollar: number; minDollars: number; maxDollars: number };
          };
          if (mounted.current && !refreshPendingRef.current && !scanBusyRef.current) {
            applyQuotaUpdate(json.quota ?? null, json.sharedQuota ?? null);
            if (typeof json.bonusCredits === "number") setBonusCredits(json.bonusCredits);
            if (json.topup) setTopupConfig(json.topup);
          }
        } while (mounted.current && refreshPendingRef.current && !scanBusyRef.current);
        if (options?.broadcast) broadcastQuotaUpdate();
      } catch {
        // Keep the last known values on network failure.
      } finally {
        refreshBusyRef.current = false;
        if (mounted.current) setRefreshingQuota(false);
      }
    },
    [applyQuotaUpdate, broadcastQuotaUpdate],
  );

  async function handleStartInlineTopup() {
    if (!topupConfig?.enabled) return;
    const dollars = /^\d+$/.test(inlineTopupDollars.trim())
      ? Number.parseInt(inlineTopupDollars.trim(), 10)
      : Number.NaN;
    if (!Number.isSafeInteger(dollars) || dollars < topupConfig.minDollars || dollars > topupConfig.maxDollars) {
      setInternalError(`Choose a whole-dollar top-up between $${topupConfig.minDollars} and $${topupConfig.maxDollars}.`);
      return;
    }
    if (aiDiscovering || startingTopup) return;
    setStartingTopup(true);
    setInternalError(null);
    try {
      const res = await fetch("/api/billing/topup", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ dollars, returnPath: "/spec-builder" }),
      });
      const json = (await res.json().catch(() => ({}))) as { checkoutUrl?: string; error?: string };
      if (!res.ok || !json.checkoutUrl) {
        setInternalError(json.error ?? "Could not start Stripe Checkout for top-up credits.");
        return;
      }
      window.location.assign(json.checkoutUrl);
    } catch {
      setInternalError("Network error starting Stripe Checkout.");
    } finally {
      if (mounted.current) setStartingTopup(false);
    }
  }

  // Instant cross-tab quota sync via BroadcastChannel + resilient focus/visibility/pageshow fallback.
  useEffect(() => {
    if (!aiDiscoveryEnabled) return;
    // Include purchased credits even when the first server snapshot has no included runs left.
    void handleRefreshQuota({ broadcast: new URLSearchParams(window.location.search).get("topup") === "returned" });
    let channel: BroadcastChannel | null = null;
    if (typeof BroadcastChannel !== "undefined") {
      try {
        channel = new BroadcastChannel("getreqs-ai-quota");
        quotaChannelRef.current = channel;
        channel.onmessage = (event: MessageEvent) => {
          if (event.data?.type === "discovery-quota") void handleRefreshQuota();
        };
      } catch {
        channel = null;
      }
    }
    const syncOnReturn = () => {
      if (document.visibilityState === "hidden") return;
      if (!hasQuota || refreshBusyRef.current || scanBusyRef.current) return;
      if (Date.now() - lastAutoRefreshRef.current < 1_500) return;
      void handleRefreshQuota({ broadcast: false });
    };
    window.addEventListener("focus", syncOnReturn);
    window.addEventListener("pageshow", syncOnReturn);
    document.addEventListener("visibilitychange", syncOnReturn);
    return () => {
      window.removeEventListener("focus", syncOnReturn);
      window.removeEventListener("pageshow", syncOnReturn);
      document.removeEventListener("visibilitychange", syncOnReturn);
      if (channel) {
        channel.close();
        if (quotaChannelRef.current === channel) quotaChannelRef.current = null;
      }
    };
  }, [aiDiscoveryEnabled, hasQuota, handleRefreshQuota]);

  async function handleSearchInternal() {
    setSearchingInternal(true);
    setInternalError(null);
    try {
      const q = buildInternalCatalogQuery({
        title: draft.title,
        description: draft.description,
        requirements: draft.requirements,
      });
      const res = await fetch("/api/projects/discover", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ q, tags: draft.tagsText.trim().slice(0, 200) }),
      });
      const json = (await res.json()) as {
        matches?: InternalDiscoveryMatch[];
        error?: string;
      };
      if (!res.ok) {
        setInternalError(json.error ?? "Could not search existing specifications.");
        return;
      }
      setInternalMatches(json.matches ?? []);
    } catch {
      setInternalError("Network error while checking existing specifications.");
    } finally {
      setSearchingInternal(false);
    }
  }

  function addCandidateRecord(candidate: AlternativeCandidate): boolean {
    const duplicateSameVendor = candidates.some(
      (c) =>
        c.name.trim().toLowerCase() === candidate.name.trim().toLowerCase() &&
        areCandidateIdentitiesCompatible(c.url, candidate.url),
    );
    if (duplicateSameVendor) {
      return false;
    }
    const differentDomainMatch = candidates.find(
      (c) =>
        c.name.trim().toLowerCase() === candidate.name.trim().toLowerCase() &&
        !areCandidateIdentitiesCompatible(c.url, candidate.url),
    );
    onChangeCandidates([
      ...candidates,
      differentDomainMatch
        ? {
            ...candidate,
            identityNote: `Kept separate from existing "${differentDomainMatch.name}" (${extractCandidateIdentityKey(differentDomainMatch.url) ?? "other source"}) because domain/store identity differs (${extractCandidateIdentityKey(candidate.url) ?? "new source"}).`,
          }
        : candidate,
    ]);
    return true;
  }

  function handleAddManualCandidate(e: React.FormEvent) {
    e.preventDefault();
    setAddError(null);
    const name = newName.trim();
    if (name.length < 2) {
      setAddError("Enter a product or project name.");
      return;
    }
    const cleanUrl = newUrl.trim() ? sanitizeExternalHttpsUrl(newUrl) : null;
    if (newUrl.trim() && !cleanUrl) {
      setAddError("URL must start with https://.");
      return;
    }
    const trimmedPricing = newPricing.trim() || null;
    const added = addCandidateRecord({
      id: `manual-${name.toLowerCase().replace(/[^a-z0-9]+/g, "-").slice(0, 28)}-${Date.now()}`,
      name,
      kind: "EXISTING_PRODUCT",
      url: cleanUrl,
      pricing: trimmedPricing,
      pricingSource: trimmedPricing ? "MANUAL" : undefined,
      pricingConflict: null, pricingConflictPlan: null, pricingConflictSourceUrl: null,
      summary: newSummary.trim() || null,
      assessments: [],
    });
    if (!added) {
      setAddError(
        `A candidate named "${name}" with a matching website is already in the matrix. Add a distinct https:// URL if this is a different product.`,
      );
      return;
    }
    setNewName("");
    setNewUrl("");
    setNewPricing("");
    setNewSummary("");
    setShowAddForm(false);
  }

  function handleAddInternalMatchToMatrix(match: InternalDiscoveryMatch) {
    const url =
      sanitizeExternalHttpsUrl(match.acceptedSolution?.deliverableUrl) ??
      sanitizeExternalHttpsUrl(match.acceptedSolution?.repositoryUrl) ??
      `/projects/${encodeURIComponent(match.slug)}`;
    addCandidateRecord({
      id: `getreqs-${match.slug}`,
      name: match.status === "ACCEPTED" ? `${match.title} (${appName} Accepted)` : `${match.title} (${appName} Spec)`,
      kind: match.status === "ACCEPTED" ? "GETREQS_SOLUTION" : "GETREQS_SPEC",
      url,
      pricing: match.status === "ACCEPTED" ? "Shipped on GetReqs" : `Status: ${match.status}`,
      summary: match.acceptedSolution?.summary ?? match.description.slice(0, 220),
      assessments: [],
    });
  }

  function handleRemoveCandidate(candidateId: string) {
    onChangeCandidates(candidates.filter((c) => c.id !== candidateId));
    if (selectedCell?.candidateId === candidateId) {
      setSelectedCell(null);
    }
  }

  function handleToggleRejectCandidate(candidateId: string) {
    onChangeCandidates(
      candidates.map((c) =>
        c.id === candidateId
          ? { ...c, rejected: !c.rejected, rejectionReason: c.rejected ? null : (c.rejectionReason ?? null) }
          : c,
      ),
    );
  }

  function handleUpdateRejectionReason(candidateId: string, reason: string) {
    onChangeCandidates(
      candidates.map((c) =>
        c.id === candidateId ? { ...c, rejectionReason: reason.slice(0, 140) || null } : c,
      ),
    );
  }

  function handleUpdateCandidatePricing(candidateId: string, pricingText: string) {
    const trimmed = pricingText.trim();
    onChangeCandidates(
      candidates.map((c) =>
        c.id === candidateId
          ? {
              ...c,
              pricing: trimmed ? pricingText : null,
              // Clear imported structured plan when user overrides price text manually.
              plan: null, planSourceUrl: null,
              pricingSource: trimmed ? "MANUAL" : undefined,
              pricingConflict: null, pricingConflictPlan: null, pricingConflictSourceUrl: null,
            }
          : c,
      ),
    );
  }

  function handleResolvePricingConflict(candidateId: string, resolution: "keep_mine" | "use_imported") {
    onChangeCandidates(
      candidates.map((c) => {
        if (c.id !== candidateId || !c.pricingConflict) return c;
        if (resolution === "use_imported") {
          return {
            ...c,
            pricing: c.pricingConflict,
            plan: c.pricingConflictPlan ?? null,
            planSourceUrl: c.pricingConflictSourceUrl ?? null,
            pricingSource: "DOCUMENTED",
            pricingConflict: null, pricingConflictPlan: null, pricingConflictSourceUrl: null,
          };
        }
        return {
          ...c,
          pricingSource: "MANUAL",
          pricingConflict: null, pricingConflictPlan: null, pricingConflictSourceUrl: null,
        };
      }),
    );
  }

  function updateCellAssessment(
    candidateId: string,
    requirementKey: string,
    patch: Partial<AlternativeAssessment>,
  ) {
    onChangeCandidates(
      candidates.map((cand) => {
        if (cand.id !== candidateId) return cand;
        const current = getCandidateCell(cand, requirementKey);
        const nextCell: AlternativeAssessment = {
          ...current,
          ...patch,
          requirementKey,
        };
        const exists = cand.assessments.some((a) => a.requirementKey === requirementKey);
        return {
          ...cand,
          assessments: exists
            ? cand.assessments.map((a) => (a.requirementKey === requirementKey ? nextCell : a))
            : [...cand.assessments, nextCell],
        };
      }),
    );
  }

  async function handleCopyPrompt() {
    try {
      await navigator.clipboard.writeText(researchPrompt);
      setPromptCopied(true);
      window.setTimeout(() => setPromptCopied(false), 2000);
    } catch {
      setImportError("Clipboard blocked by browser. Open Import JSON to review or paste directly.");
    }
  }

  function handleImportJson() {
    setImportError(null);
    setImportWarnings([]);
    const result = parseAlternativesImportJson(importText, requirements, { allowDetailedExport: true });
    if (!result.ok) {
      setImportError(result.error);
      return;
    }
    onChangeCandidates(mergeResearchCandidates(candidates, result.candidates));
    setImportWarnings(result.warnings);
    setImportText("");
    setShowImport(false);
  }

  const activeCandidate = selectedCell
    ? candidates.find((c) => c.id === selectedCell.candidateId) ?? null
    : null;
  const activeRequirement = selectedCell
    ? requirements.find((r) => r.key === selectedCell.requirementKey) ?? null
    : null;
  const activeAssessment =
    activeCandidate && activeRequirement
      ? getCandidateCell(activeCandidate, activeRequirement.key)
      : null;

  const topScore = ranked[0] ?? null;
  const leadCount = ranked.filter(({ candidate, outcome }) =>
    !candidate.rejected && outcome !== "DEALBREAKER_FAILED").length;

  return (
    <section
      id="existing-solutions"
      aria-label="Existing solution discovery and comparison matrix"
      className="space-y-4 rounded-2xl border border-slate-800 bg-[#111725] p-5 sm:p-6"
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="space-y-1">
          <div className="font-mono text-[11px] font-semibold uppercase tracking-wider text-emerald-300">
            Step 2 · Check Before Building ($0 Local &amp; Catalog Discovery)
          </div>
          <h2 className="text-lg font-bold text-slate-100">
            Existing Solution Discovery &amp; Coverage Matrix
          </h2>
          <p className="max-w-3xl text-xs leading-relaxed text-slate-400">
            See whether an existing {appName} solution or third-party product already meets your Must-Haves—or
            pinpoint the exact unmet gap worth publishing. Click any matrix cell to view or verify evidence.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {aiDiscoveryEnabled && (
            <button
              type="button"
              disabled={aiDiscovering || refreshingQuota || requirements.length === 0 || discoveryQuotaExhausted}
              onClick={handleRunAiWebDiscovery}
              title={
                discoveryQuotaExhausted
                  ? personalQuotaExhausted
                    ? "Your 30-day web discovery allowance is exhausted. Use Copy Research Prompt + Import Matrix JSON at $0 cost."
                    : "Shared daily web discovery capacity is reached. Use Copy Research Prompt + Import Matrix JSON at $0 cost."
                  : aiDiscoveryProcessor
                    ? `Sends draft title, context, and requirements to ${aiDiscoveryProcessor}`
                    : undefined
              }
              className="inline-flex items-center gap-1.5 rounded-lg border border-emerald-400/45 bg-emerald-400/15 px-3 py-1.5 text-xs font-semibold text-emerald-200 hover:bg-emerald-400/25 disabled:opacity-50"
            >
              <Sparkles size={13} aria-hidden="true" />
              {aiDiscovering
                ? "Searching web..."
                : usePaidCredit ? "Search with 1 paid credit"
                : personalQuotaExhausted
                  ? "Discovery Allowance Used (0 left)"
                  : sharedQuotaExhausted
                    ? "Included daily capacity reached"
                    : isProActive
                      ? "1-Click AI Web Discovery"
                      : "1-Click AI Web Discovery (Pro)"}
            </button>
          )}
          <button
            type="button"
            disabled={searchingInternal}
            onClick={handleSearchInternal}
            className="inline-flex items-center gap-1.5 rounded-lg border border-sky-400/40 bg-sky-400/10 px-3 py-1.5 text-xs font-semibold text-sky-200 hover:bg-sky-400/20 disabled:opacity-60"
          >
            <Search size={13} aria-hidden="true" />
            {searchingInternal ? "Checking..." : `Check Existing ${appName} Specs`}
          </button>
          <button
            type="button"
            onClick={() => setShowAddForm((v) => !v)}
            className="inline-flex items-center gap-1 rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs font-semibold text-slate-200 hover:border-sky-400/50"
          >
            <Plus size={13} aria-hidden="true" />
            Add Candidate
          </button>
          <button
            type="button"
            onClick={handleCopyPrompt}
            className="inline-flex items-center gap-1 rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs font-semibold text-slate-200 hover:border-emerald-400/50"
          >
            {promptCopied ? (
              <>
                <Check size={12} className="text-emerald-400" aria-hidden="true" />
                Copied Research Prompt
              </>
            ) : (
              <>
                <Copy size={12} aria-hidden="true" />
                Copy Research Prompt
              </>
            )}
          </button>
          <button
            type="button"
            onClick={() => {
              setShowImport((v) => !v);
              setImportError(null);
            }}
            className="inline-flex items-center gap-1 rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs font-semibold text-slate-200 hover:border-emerald-400/50"
          >
            <FileJson size={12} aria-hidden="true" />
            Import Matrix JSON
          </button>
        </div>
      </div>

      {aiDiscoveryEnabled && (
        <div className="space-y-1.5">
          <p className="text-xs text-slate-300">
            Web search sends the title, description, deliverable, tags, requirements, reference tools, rejected tools and any rejection reasons you enter to {aiDiscoveryProcessor}.
            Keep confidential information out. {aiDiscoveryProcessor?.includes("Google Search") &&
              "Google keeps search data for 30 days. Results stay separate from your matrix."}
          </p>
          {(discoveryQuota || sharedDiscoveryQuota) && (
            <div role="status" className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-slate-400">
              {discoveryQuota && (
                <span>
                  Personal allowance:{" "}
                  <strong className={personalQuotaExhausted ? "text-amber-300" : "text-slate-200"}>
                    {discoveryQuota.remaining} of {discoveryQuota.limit}
                  </strong>{" "}
                  remaining in this 30-day window
                  {discoveryQuota.resetAt
                    ? <> · Next slot resets <QuotaResetTime resetAt={discoveryQuota.resetAt} /></>
                    : ""}
                </span>
              )}
              {typeof bonusCredits === "number" && bonusCredits > 0 && (
                <span className="rounded-full border border-emerald-400/30 bg-emerald-400/10 px-2 py-0.5 font-mono text-[10px] font-semibold text-emerald-200">
                  +{bonusCredits} paid credit{bonusCredits === 1 ? "" : "s"}
                </span>
              )}
              {sharedDiscoveryQuota && (
                <span>
                  Shared daily site capacity for included runs:{" "}
                  <strong className={sharedQuotaExhausted ? "text-amber-300" : "text-slate-200"}>
                    {sharedDiscoveryQuota.remaining} of {sharedDiscoveryQuota.limit}
                  </strong>{" "}
                  remaining in the rolling 24-hour window
                  {sharedDiscoveryQuota.resetAt
                    ? <> · Next slot resets <QuotaResetTime resetAt={sharedDiscoveryQuota.resetAt} /></>
                    : ""}
                </span>
              )}
              <button
                type="button"
                disabled={refreshingQuota || aiDiscovering}
                onClick={() => void handleRefreshQuota({ broadcast: true })}
                className="inline-flex items-center gap-1 rounded border border-slate-700 bg-slate-900 px-2 py-0.5 text-[10px] font-semibold text-slate-300 hover:border-sky-400/50 hover:text-sky-200 disabled:opacity-50"
              >
                <RefreshCw size={10} className={refreshingQuota ? "animate-spin" : ""} aria-hidden="true" />
                {refreshingQuota ? "Refreshing..." : "Refresh balance"}
              </button>
              {topupConfig?.enabled && (
                <button
                  type="button"
                  onClick={() => {
                    if (!showInlineTopup) setInlineTopupDollars(String(topupConfig.minDollars));
                    setShowInlineTopup((prev) => !prev);
                  }}
                  className="inline-flex items-center gap-1 rounded border border-emerald-400/40 bg-emerald-400/10 px-2 py-0.5 text-[10px] font-semibold text-emerald-200 hover:border-emerald-400/70"
                >
                  {showInlineTopup ? "Hide top-up" : `Top up ($${topupConfig.minDollars}+)`}
                </button>
              )}
              {discoveryQuotaExhausted && (
                <span className="text-emerald-300">
                  Copy Research Prompt + Import Matrix JSON remain available at $0 cost.
                </span>
              )}
            </div>
          )}
          {topupConfig?.enabled && (showInlineTopup || personalQuotaExhausted) && (
            <div className="flex flex-wrap items-center gap-2 rounded-lg border border-emerald-400/25 bg-emerald-400/5 px-3 py-2 text-[11px] text-slate-300">
              <span className="font-semibold text-emerald-200">
                Active Pro or Official access required. Paid runs bypass the shared daily cap. Short-term request limits apply. Add non-expiring discovery credits ({topupConfig.creditsPerDollar}/$1 · ${topupConfig.minDollars} min):
              </span>
              {[5, 10, 20]
                .filter((amt) => amt >= topupConfig.minDollars && amt <= topupConfig.maxDollars)
                .map((amt) => (
                  <button
                    key={amt}
                    type="button"
                    disabled={startingTopup}
                    onClick={() => setInlineTopupDollars(String(amt))}
                    className={`rounded border px-2 py-0.5 font-mono text-[10px] font-semibold ${
                      inlineTopupDollars.trim() === String(amt)
                        ? "border-emerald-400 bg-emerald-400/20 text-emerald-100"
                        : "border-slate-700 bg-slate-900 text-slate-300 hover:border-emerald-400/50"
                    }`}
                  >
                    ${amt} ({amt * topupConfig.creditsPerDollar})
                  </button>
                ))}
              <input
                type="number"
                min={topupConfig.minDollars}
                max={topupConfig.maxDollars}
                step={1}
                inputMode="numeric"
                aria-label="Custom top-up amount in USD"
                value={inlineTopupDollars}
                onChange={(e) => setInlineTopupDollars(e.target.value)}
                className="w-16 rounded border border-slate-700 bg-slate-950 px-1.5 py-0.5 font-mono text-[11px] text-slate-100"
              />
              <button
                type="button"
                disabled={startingTopup || aiDiscovering}
                onClick={() => void handleStartInlineTopup()}
                className="rounded border border-emerald-400/40 bg-emerald-400/15 px-2.5 py-0.5 text-[11px] font-semibold text-emerald-100 hover:border-emerald-400/70 disabled:opacity-50"
              >
                {startingTopup ? "Redirecting..." : "Buy credits"}
              </button>
            </div>
          )}
        </div>
      )}
      {groundedDiscovery && (
        <GroundedSearchResult
          answer={groundedDiscovery.answer}
          specChangedSinceSearch={
            JSON.stringify(groundedDiscovery.requirementsSnapshot) !== JSON.stringify(requirements)
          }
          dismiss={() => setGroundedDiscovery(null)}
        />
      )}

      {seededToolNames.length > 0 && (
        <div className="flex flex-wrap items-center gap-2 rounded-xl border border-slate-800 bg-[#0d111a] px-3.5 py-2.5 text-xs">
          <span className="text-slate-400">Tools mentioned in your interview:</span>
          {seededToolNames.map((toolName) => {
            const added = candidates.some((c) => c.name.toLowerCase() === toolName.toLowerCase());
            return (
              <button
                key={toolName}
                type="button"
                disabled={added}
                onClick={() =>
                  addCandidateRecord({
                    id: `seeded-${toolName.toLowerCase().replace(/[^a-z0-9]+/g, "-")}`,
                    name: toolName,
                    kind: "EXISTING_PRODUCT",
                    url: null,
                    pricing: null,
                    summary: "Mentioned during guided interview.",
                    assessments: [],
                  })
                }
                className={`rounded-full border px-2.5 py-0.5 text-[11px] font-medium ${
                  added
                    ? "border-emerald-400/30 bg-emerald-400/10 text-emerald-300"
                    : "border-slate-700 bg-slate-900 text-slate-200 hover:border-sky-400/50"
                }`}
              >
                {added ? `✓ ${toolName}` : `+ Compare ${toolName}`}
              </button>
            );
          })}
        </div>
      )}

      {aiDiscoveryNote && (
        <div role="status" className="rounded-lg border border-emerald-400/35 bg-emerald-400/10 px-3 py-2 text-xs text-emerald-200">
          {aiDiscoveryNote}
        </div>
      )}

      {internalError && (
        <div role="alert" className="rounded-lg border border-rose-400/35 bg-rose-400/10 px-3 py-2 text-xs text-rose-200">
          {internalError}
        </div>
      )}

      {internalMatches !== null && (
        <div className="space-y-2 rounded-xl border border-sky-400/25 bg-sky-400/5 p-3.5">
          <div className="flex items-center justify-between gap-2 text-xs">
            <span className="font-semibold text-sky-200">
              Existing public {appName} specs matching your draft ({internalMatches.length})
            </span>
            <button
              type="button"
              onClick={() => setInternalMatches(null)}
              className="text-[11px] text-slate-400 hover:text-slate-200"
            >
              Hide
            </button>
          </div>
          {internalMatches.length === 0 ? (
            <p className="text-xs text-slate-400">
              No closely matching public {appName} specs found yet—your idea looks fresh!
            </p>
          ) : (
            <ul className="grid gap-2 sm:grid-cols-2">
              {internalMatches.map((m) => (
                <li
                  key={m.slug}
                  className="flex flex-col justify-between gap-2 rounded-lg border border-slate-800 bg-[#0d111a] p-3 text-xs"
                >
                  <div className="space-y-1">
                    <div className="flex items-start justify-between gap-2">
                      <Link
                        href={`/projects/${encodeURIComponent(m.slug)}`}
                        target="_blank"
                        className="font-bold text-slate-100 hover:text-sky-300 hover:underline"
                      >
                        {m.title}
                      </Link>
                      <span
                        className={`shrink-0 rounded-full px-2 py-0.5 font-mono text-[10px] font-semibold ${
                          m.status === "ACCEPTED"
                            ? "bg-emerald-400/15 text-emerald-300"
                            : "bg-sky-400/15 text-sky-300"
                        }`}
                      >
                        {m.status}
                      </span>
                    </div>
                    <p className="line-clamp-2 text-[11px] text-slate-400">
                      {m.acceptedSolution?.summary ?? m.description}
                    </p>
                  </div>
                  <div className="flex items-center justify-between gap-2 pt-1">
                    <span className="font-mono text-[10px] text-slate-500">
                      Matched: {m.matchedTerms.join(", ")}
                    </span>
                    <button
                      type="button"
                      onClick={() => handleAddInternalMatchToMatrix(m)}
                      className="rounded border border-slate-700 bg-slate-900 px-2 py-0.5 text-[11px] font-semibold text-sky-300 hover:border-sky-400/50"
                    >
                      + Add to Matrix
                    </button>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}

      {showAddForm && (
        <form
          onSubmit={handleAddManualCandidate}
          className="space-y-3 rounded-xl border border-slate-700 bg-[#0d111a] p-4 text-xs"
        >
          <div className="font-semibold text-slate-100">Add an existing product or open-source candidate</div>
          {addError && <p className="text-rose-300">{addError}</p>}
          <div className="grid gap-3 sm:grid-cols-3">
            <input
              value={newName}
              onChange={(e) => setNewName(e.target.value)}
              placeholder="Product name (e.g., Amadine) *"
              required
              className="rounded-lg border border-slate-700 bg-[#07090e] px-3 py-1.5 text-slate-100 focus:border-sky-400 focus:outline-none"
            />
            <input
              value={newUrl}
              onChange={(e) => setNewUrl(e.target.value)}
              placeholder="Website URL (https://...)"
              className="rounded-lg border border-slate-700 bg-[#07090e] px-3 py-1.5 text-slate-100 focus:border-sky-400 focus:outline-none"
            />
            <input
              value={newPricing}
              onChange={(e) => setNewPricing(e.target.value)}
              placeholder="Pricing (e.g., $20 one-time / MIT)"
              className="rounded-lg border border-slate-700 bg-[#07090e] px-3 py-1.5 text-slate-100 focus:border-sky-400 focus:outline-none"
            />
          </div>
          <input
            value={newSummary}
            onChange={(e) => setNewSummary(e.target.value)}
            placeholder="Brief note on what this product does (optional)"
            className="w-full rounded-lg border border-slate-700 bg-[#07090e] px-3 py-1.5 text-slate-100 focus:border-sky-400 focus:outline-none"
          />
          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={() => setShowAddForm(false)}
              className="rounded-lg border border-slate-700 px-3 py-1.5 text-slate-300 hover:text-slate-100"
            >
              Cancel
            </button>
            <button
              type="submit"
              className="rounded-lg bg-sky-400 px-3 py-1.5 font-bold text-slate-950 hover:bg-sky-300"
            >
              Add to Matrix
            </button>
          </div>
        </form>
      )}

      {showImport && (
        <div className="space-y-2.5 rounded-xl border border-emerald-400/30 bg-[#0d111a] p-4 text-xs">
          <div className="space-y-1">
            <div className="font-semibold text-slate-100">
              Import Existing Alternatives Matrix JSON (BYO-AI, $0 Cost)
            </div>
            <p className="text-[11px] text-slate-400">
              Click <strong>Copy Research Prompt</strong> above, run it in ChatGPT, Claude, or Perplexity, and
              paste the <code className="font-mono text-sky-300">getreqs.alternatives.v1</code> JSON below.
              Imported claims need evidence and a source link. Only hands-on checks count toward verified fit.
            </p>
          </div>
          {importError && <p className="text-rose-300">{importError}</p>}
          <textarea
            rows={5}
            value={importText}
            onChange={(e) => setImportText(e.target.value)}
            placeholder='{"schemaVersion": "getreqs.alternatives.v1", "candidates": [...]}'
            className="w-full rounded-lg border border-slate-700 bg-[#07090e] p-2.5 font-mono text-[11px] text-slate-200 focus:border-emerald-400 focus:outline-none"
          />
          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={() => setShowImport(false)}
              className="rounded-lg border border-slate-700 px-3 py-1.5 text-slate-300"
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={handleImportJson}
              className="rounded-lg bg-emerald-400 px-3 py-1.5 font-bold text-slate-950 hover:bg-emerald-300"
            >
              Import Candidates
            </button>
          </div>
        </div>
      )}

      {importWarnings.length > 0 && (
        <div className="rounded-lg border border-amber-400/35 bg-amber-400/10 px-3 py-2 text-xs text-amber-200">
          {importWarnings.join(" ")}
        </div>
      )}

      {candidates.length === 0 ? (
        <div className="rounded-xl border border-dashed border-slate-800 bg-[#0d111a] p-5 text-xs text-slate-400">
          <p className="font-medium text-slate-300">No existing candidates in your comparison matrix yet.</p>
          <p className="mt-1">
            Click <strong>Check Existing {appName} Specs</strong>, <strong>Add Candidate</strong> manually, or{" "}
            <strong>Copy Research Prompt</strong> to evaluate third-party tools with your own AI assistant and
            paste the JSON back here.
          </p>
        </div>
      ) : requirements.length === 0 ? (
        <div className="rounded-xl border border-dashed border-slate-800 bg-[#0d111a] p-4 text-xs text-slate-400">
          Add at least one requirement above to score your {candidates.length} candidate
          {candidates.length === 1 ? "" : "s"} against your criteria.
        </div>
      ) : (
        <div className="space-y-4">
          {topScore && (
            <div
              className={`flex flex-wrap items-center justify-between gap-3 rounded-xl border px-4 py-3 text-xs ${
                topScore.outcome === "COMPLETE_MATCH"
                  ? "border-emerald-400/40 bg-emerald-400/10 text-emerald-100"
                  : topScore.outcome === "DEALBREAKER_FAILED"
                    ? "border-rose-400/35 bg-rose-400/10 text-rose-100"
                    : "border-sky-400/35 bg-sky-400/10 text-sky-100"
              }`}
            >
              <div className="flex items-start gap-2">
                {topScore.candidate.rejected ? (
                  <XCircle size={15} className="mt-0.5 shrink-0 text-rose-300" aria-hidden="true" />
                ) : topScore.outcome === "COMPLETE_MATCH" ? (
                  <CheckCircle2 size={15} className="mt-0.5 shrink-0 text-emerald-300" aria-hidden="true" />
                ) : topScore.outcome === "DEALBREAKER_FAILED" ? (
                  <XCircle size={15} className="mt-0.5 shrink-0 text-rose-300" aria-hidden="true" />
                ) : (
                  <AlertTriangle size={15} className="mt-0.5 shrink-0 text-sky-300" aria-hidden="true" />
                )}
                <div>
                  {leadCount > 0 && topScore.mustTotal > 0 &&
                    topScore.verifiedMustMet + topScore.documentedMustMet === 0 && (
                      <strong className="block">
                        {leadCount} lead{leadCount === 1 ? "" : "s"} to investigate
                      </strong>
                    )}
                  {topScore.candidate.rejected ? (
                    <>
                      <strong>All listed candidates rejected:</strong> You ruled out the existing candidates
                      listed below—strong signal that this specification is worth publishing!
                    </>
                  ) : topScore.outcome === "COMPLETE_MATCH" ? (
                    <>
                      <strong>Verified complete match:</strong> {topScore.candidate.name} satisfies all{" "}
                      {topScore.mustTotal} Must-Have requirements ({topScore.verifiedMustMet}/
                      {topScore.mustTotal} human-verified). Try it before asking builders to recreate it!
                    </>
                  ) : topScore.outcome === "DOCUMENTED_MATCH" ? (
                    <>
                      <strong>Evidence supplied for {topScore.candidate.name}</strong>{" "}
                      {topScore.documentedMustMet + topScore.verifiedMustMet}/{topScore.mustTotal} Must-Haves have
                      source links or hands-on notes ({topScore.verifiedMustMet}/{topScore.mustTotal} human-verified). Verify
                      hands-on before treating as a confirmed fit.
                    </>
                  ) : topScore.outcome === "DEALBREAKER_FAILED" ? (
                    <>
                      <strong>No full match yet:</strong> Even top candidate {topScore.candidate.name}
                      {topScore.unmetMustKeys.length > 0
                        ? ` misses Must-Have ${topScore.unmetMustKeys.join(", ")}`
                        : ""}
                      {topScore.budgetEvaluation.status === "EXCEEDS_CEILING"
                        ? `${topScore.unmetMustKeys.length > 0 ? " and" : ""} exceeds your hard budget ceiling`
                        : ""}
                      . Good signal that this spec is worth publishing!
                    </>
                  ) : topScore.outcome === "NEEDS_VERIFICATION" &&
                    topScore.staleMustKeys.length > 0 ? (
                    <>
                      <strong>Hands-on re-check needed ({topScore.candidate.name}):</strong> Spec conditions
                      changed since your earlier hands-on checks ({topScore.staleMustKeys.join(", ")}). Re-verify
                      the flagged cells below before treating this candidate as a confirmed match.
                    </>
                  ) : topScore.outcome === "NEEDS_VERIFICATION" &&
                    topScore.budgetEvaluation.status === "UNKNOWN" && topScore.candidate.pricingConflict ? (
                    <>
                      <strong>Price conflict to resolve ({topScore.candidate.name}):</strong> Your manual price
                      differs from the latest imported price ({topScore.candidate.pricingConflict}). Choose which
                      price applies in the Budget row before treating this candidate as within ceiling.
                    </>
                  ) : topScore.outcome === "NEEDS_VERIFICATION" &&
                    topScore.budgetEvaluation.status === "UNKNOWN" && topScore.mustTotal > 0 &&
                    topScore.verifiedMustMet + topScore.documentedMustMet === topScore.mustTotal ? (
                    <>
                      <strong>Price check needed</strong> · {topScore.candidate.name} has evidence for all
                      Must-Haves. Confirm the required plan fits your hard ceiling before relying on it.
                    </>
                  ) : topScore.outcome === "NEEDS_VERIFICATION" ? (
                    <>
                      {topScore.unverifiedMustMet > 0 ? (
                        <>
                          <strong>Unverified claims only ({topScore.candidate.name}):</strong>{" "}
                          {topScore.unverifiedMustMet}/{topScore.mustTotal} Must-Haves are claimed without
                          supporting evidence or source links ({topScore.verifiedMustMet}/{topScore.mustTotal}{" "}
                          verified). Add official sources or hands-on checks before relying on this candidate.
                        </>
                      ) : (
                        <>
                          <strong>Unassessed ({topScore.candidate.name}):</strong> None of your{" "}
                          {topScore.mustTotal} Must-Haves have been verified for this candidate yet. Click cells
                          below to record hands-on findings—missing facts are never counted as failures.
                        </>
                      )}
                    </>
                  ) : topScore.verifiedMustMet + topScore.documentedMustMet === 0 ? (
                    <>
                      {topScore.candidate.name}: 0 fully supported, {topScore.mustPartial} partially supported,{" "}
                      {topScore.unknownMustKeys.length} unknown
                      {topScore.unknownMustKeys.length > 0 ? ` (${topScore.unknownMustKeys.join(", ")})` : ""}
                      {topScore.unverifiedMustMet > 0
                        ? ` · ${topScore.unverifiedMustMet} unverified claim${topScore.unverifiedMustMet === 1 ? "" : "s"}`
                        : ""}
                      . Click cells below to inspect evidence or confirm hands-on.
                    </>
                  ) : (
                    <>
                      <strong>Partial match ({topScore.candidate.name}):</strong>{" "}
                      {topScore.verifiedMustMet + topScore.documentedMustMet}/{topScore.mustTotal} substantiated
                      ({topScore.verifiedMustMet}/{topScore.mustTotal} verified
                      {topScore.staleMustKeys.length > 0
                        ? ` · ${topScore.staleMustKeys.length} need re-check (${topScore.staleMustKeys.join(", ")})`
                        : ""}
                      {topScore.candidate.pricingConflict
                        ? ` · price conflict to resolve`
                        : ""}
                      {topScore.unverifiedMustMet > 0
                        ? ` · ${topScore.unverifiedMustMet} unverified claim${topScore.unverifiedMustMet === 1 ? "" : "s"}`
                        : ""}
                      {topScore.unknownMustKeys.length > 0
                        ? ` · ${topScore.unknownMustKeys.length} unknown (${topScore.unknownMustKeys.join(", ")})`
                        : ""}
                      ). Click cells below to confirm evidence or publish the remaining gap.
                    </>
                  )}
                </div>
              </div>
              {topScore.outcome !== "COMPLETE_MATCH" &&
                topScore.remainingGapKeys.length > 0 &&
                onFocusUnmetGaps && (
                  <button
                    type="button"
                    onClick={() =>
                      onFocusUnmetGaps(topScore.remainingGapKeys, topScore.candidate.name)
                    }
                    className="shrink-0 rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1 text-[11px] font-semibold text-slate-200 hover:border-sky-400/50"
                  >
                    Note Unmet Gaps in Spec
                  </button>
                )}
            </div>
          )}

          <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
            <span className="text-slate-400">
              Export this comparison matrix for your notes, issues, or spreadsheets:
            </span>
            <div className="flex flex-wrap items-center gap-1.5">
              <button
                type="button"
                onClick={() => void handleCopyMatrixSummary()}
                className="inline-flex items-center gap-1 rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1 font-semibold text-slate-200 hover:border-sky-400/50"
              >
                {summaryCopied ? (
                  <>
                    <Check size={11} className="text-emerald-400" aria-hidden="true" />
                    Copied Summary
                  </>
                ) : (
                  <>
                    <Copy size={11} aria-hidden="true" />
                    Copy Summary
                  </>
                )}
              </button>
              <button
                type="button"
                onClick={handleDownloadMatrixJson}
                className="inline-flex items-center gap-1 rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1 font-semibold text-slate-200 hover:border-sky-400/50"
              >
                <Download size={11} aria-hidden="true" />
                Download JSON
              </button>
              <button
                type="button"
                onClick={handleDownloadMatrixCsv}
                className="inline-flex items-center gap-1 rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1 font-semibold text-slate-200 hover:border-sky-400/50"
              >
                <Download size={11} aria-hidden="true" />
                Download CSV
              </button>
              {ranked.some(({ candidate }) => candidate.assessments.some((cell) => cell.clauseEvidence?.length)) && (
                <button
                  type="button"
                  onClick={handleDownloadPassagesCsv}
                  className="inline-flex items-center gap-1 rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1 font-semibold text-slate-200 hover:border-sky-400/50"
                >
                  <Download size={11} aria-hidden="true" />
                  Download Passages CSV
                </button>
              )}
            </div>
          </div>

          <div className="overflow-x-auto rounded-xl border border-slate-800">
            <table className="w-full min-w-[540px] border-collapse text-left text-xs">
              <thead>
                <tr className="border-b border-slate-800 bg-[#0d111a]">
                  <th className="p-3 font-mono text-[11px] uppercase tracking-wider text-slate-400">
                    Requirement
                  </th>
                  {ranked.map((entry, idx) => (
                    <th key={entry.candidate.id} className="min-w-[140px] p-3 align-top">
                      <div className="flex items-start justify-between gap-1.5">
                        <div className="space-y-0.5">
                          <div className="flex items-center gap-1.5">
                            <span className="font-mono text-[10px] text-slate-500">#{idx + 1}</span>
                            {entry.candidate.url ? (
                              <a
                                href={entry.candidate.url}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="inline-flex items-center gap-1 font-bold text-slate-100 hover:text-sky-300 hover:underline"
                              >
                                {entry.candidate.name}
                                <ExternalLink size={10} aria-hidden="true" />
                              </a>
                            ) : (
                              <span className="font-bold text-slate-100">{entry.candidate.name}</span>
                            )}
                          </div>
                          {entry.candidate.pricing && (
                            <div className="text-[10px] font-normal text-slate-400">
                              {entry.candidate.pricing}
                            </div>
                          )}
                          {entry.candidate.identityNote && (
                            <div
                              role="status"
                              className="rounded border border-amber-400/35 bg-amber-400/10 px-1.5 py-0.5 text-[10px] font-normal text-amber-200"
                            >
                              {entry.candidate.identityNote}
                            </div>
                          )}
                          <div className="font-mono text-[10px] text-sky-300">
                            {entry.candidate.rejected
                              ? "Rejected by requester"
                              : entry.isUnassessed
                                ? "Unassessed"
                                : `${entry.verifiedMustMet}/${entry.mustTotal} verified · ${entry.mustMet}/${entry.mustTotal} claimed`}
                          </div>
                          {entry.candidate.planSourceUrl && (
                            <a href={entry.candidate.planSourceUrl} rel="noopener noreferrer" target="_blank" className="block text-xs text-sky-300 underline">Pricing source</a>
                          )}
                          {entry.candidate.plan && (
                            <div className="text-[10px] text-slate-400">
                              {entry.candidate.plan.isCompleteTotal
                                ? "Structured plan"
                                : "Incomplete / starting tier"}
                            </div>
                          )}
                          {entry.budgetEvaluation.status === "EXCEEDS_CEILING" && (
                            <div className="text-[10px] font-semibold text-rose-300">
                              Over hard ceiling
                            </div>
                          )}
                          <button
                            type="button"
                            onClick={() => handleToggleRejectCandidate(entry.candidate.id)}
                            className={`mt-1 rounded border px-1.5 py-0.5 text-[10px] font-medium ${
                              entry.candidate.rejected
                                ? "border-amber-400/40 bg-amber-400/10 text-amber-200 hover:bg-amber-400/20"
                                : "border-slate-700 bg-slate-900 text-slate-400 hover:border-rose-400/50 hover:text-rose-200"
                            }`}
                          >
                            {entry.candidate.rejected ? "Restore candidate" : "Reject candidate"}
                          </button>
                          {entry.candidate.rejected && (
                            <input
                              aria-label={`Reason for rejecting ${entry.candidate.name}`}
                              value={entry.candidate.rejectionReason ?? ""}
                              onChange={(e) =>
                                handleUpdateRejectionReason(entry.candidate.id, e.target.value)
                              }
                              placeholder="Why rejected? (optional)"
                              className="mt-1 w-full rounded border border-slate-700 bg-[#07090e] px-1.5 py-0.5 text-[10px] font-normal text-slate-200 focus:border-amber-400 focus:outline-none"
                            />
                          )}
                        </div>
                        <button
                          type="button"
                          aria-label={`Remove candidate ${entry.candidate.name}`}
                          onClick={() => handleRemoveCandidate(entry.candidate.id)}
                          className="text-slate-600 hover:text-rose-300"
                        >
                          <Trash2 size={12} aria-hidden="true" />
                        </button>
                      </div>
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/70">
                {(budgetSummary || candidates.some((item) => item.pricingConflict)) && (
                  <tr className="bg-[#0d111a]/70">
                    <td className="p-3 align-top">
                      <div className="flex items-start gap-2">
                        <span className="shrink-0 rounded bg-amber-400/15 px-1.5 py-0.5 font-mono text-[10px] font-bold text-amber-200">
                          BUDGET
                        </span>
                        <span className="text-slate-200">{budgetSummary || "Resolve conflicting prices"}</span>
                      </div>
                    </td>
                    {ranked.map((entry) => (
                      <td
                        key={`${entry.candidate.id}-budget`}
                        className="p-2 text-center align-middle text-[11px] text-slate-300"
                      >
                        <div className="space-y-1">
                          <input
                            aria-label={`Pricing for ${entry.candidate.name}`}
                            value={entry.candidate.pricing ?? ""}
                            onChange={(e) =>
                              handleUpdateCandidatePricing(entry.candidate.id, e.target.value)
                            }
                            placeholder="Price unknown"
                            className="w-full rounded border border-slate-800 bg-[#07090e] px-1.5 py-0.5 text-center text-[11px] font-medium text-slate-200 placeholder:text-slate-500 focus:border-sky-400 focus:outline-none"
                          />
                          {entry.candidate.pricingConflict && (
                            <div className="space-y-1 rounded border border-amber-400/40 bg-amber-400/10 p-1.5 text-[10px] text-amber-200">
                              <div>Imported: {entry.candidate.pricingConflict}</div>
                              <div className="flex items-center justify-center gap-1">
                                <button
                                  type="button"
                                  onClick={() =>
                                    handleResolvePricingConflict(entry.candidate.id, "keep_mine")
                                  }
                                  className="rounded border border-amber-400/40 bg-slate-900 px-1.5 py-0.5 font-semibold text-amber-100 hover:bg-amber-400/20"
                                >
                                  Keep mine
                                </button>
                                <button
                                  type="button"
                                  onClick={() =>
                                    handleResolvePricingConflict(entry.candidate.id, "use_imported")
                                  }
                                  className="rounded border border-sky-400/40 bg-sky-400/15 px-1.5 py-0.5 font-semibold text-sky-100 hover:bg-sky-400/25"
                                >
                                  Use imported
                                </button>
                              </div>
                            </div>
                          )}
                          {entry.candidate.planSourceUrl && (
                            <a href={entry.candidate.planSourceUrl} rel="noopener noreferrer" target="_blank" className="block text-xs text-sky-300 underline">Pricing source</a>
                          )}
                          {entry.candidate.plan && (
                            <div className="text-[10px] text-slate-400">
                              {entry.candidate.plan.isCompleteTotal
                                ? "Structured plan"
                                : "Incomplete / starting tier"}
                            </div>
                          )}
                          {entry.budgetEvaluation.status === "EXCEEDS_CEILING" && (
                            <div className="text-[10px] font-semibold text-rose-300">Exceeds ceiling</div>
                          )}
                          {entry.budgetEvaluation.status === "WITHIN_CEILING" && (
                            <div className="text-[10px] font-semibold text-emerald-300">Within ceiling</div>
                          )}
                          {entry.budgetEvaluation.status === "UNKNOWN" && (
                            <div className="text-[10px] text-slate-400">
                              {entry.candidate.pricingConflict ? "Resolve price conflict" : "Fit unknown"}
                            </div>
                          )}
                          {entry.budgetEvaluation.status === "ADVISORY" && (
                            <div className="text-[10px] text-slate-400">Target (advisory)</div>
                          )}
                        </div>
                      </td>
                    ))}
                  </tr>
                )}
                {requirements.map((req) => (
                  <tr key={req.key} className="bg-[#111725]">
                    <td className="p-3 align-top">
                      <div className="flex items-start gap-2">
                        <span className="font-mono text-[10px] text-slate-500">{req.key}</span>
                        <span
                          className={`shrink-0 rounded px-1.5 py-0.5 font-mono text-[10px] font-bold ${
                            req.priority === "MUST_HAVE"
                              ? "bg-sky-400/15 text-sky-300"
                              : "bg-slate-800 text-slate-400"
                          }`}
                        >
                          {req.priority === "MUST_HAVE" ? "MUST" : "NICE"}
                        </span>
                        <span className="text-slate-200">{req.title}</span>
                      </div>
                    </td>
                    {ranked.map((entry) => {
                      const cell = getCandidateCell(entry.candidate, req.key);
                      const badge = STATUS_BADGE[cell.status];
                      const untouched = isCellUntouched(cell);
                      const currentContextKey = computeVerificationContextKey({
                        description: draft.description,
                        requirementTitle: req.title,
                      });
                      const stale = isCellVerificationStale(cell, currentContextKey, {
                        candidateUrl: entry.candidate.url, pricing: entry.candidate.pricing,
                      });
                      const humanVerified = isCellHumanVerified(cell) && !stale;
                      const substantiated = isCellSubstantiated(cell);
                      const cellEvidenceLabel = untouched ? "—"
                        : stale ? "Needs re-check"
                        : !substantiated ? "Unverified"
                        : humanVerified && cell.source === "REQUESTER_CONFIRMED" ? "Confirmed"
                        : humanVerified && cell.source === "COMMUNITY_TESTED" ? "Tested"
                        : cell.source !== "DOCUMENTED" ? "Needs hands-on note"
                        : "Doc";
                      const isSelected =
                        selectedCell?.candidateId === entry.candidate.id &&
                        selectedCell?.requirementKey === req.key;
                      return (
                        <td key={entry.candidate.id} className="p-2 text-center align-middle">
                          <button
                            type="button"
                            onClick={() =>
                              setSelectedCell({
                                candidateId: entry.candidate.id,
                                requirementKey: req.key,
                              })
                            }
                            aria-label={`${entry.candidate.name} ${req.key}: ${badge.label} (${untouched ? "Unassessed" : stale ? "Needs re-check" : humanVerified ? SOURCE_LABELS[cell.source] : substantiated ? "Documented" : "Unverified claim"}). Click to inspect or edit evidence.`}
                            className={`inline-flex w-full flex-col items-center justify-center rounded-lg border px-2 py-1.5 transition ${badge.cellClass} ${
                              stale ? "border-amber-400/60" : ""
                            } ${isSelected ? "ring-2 ring-sky-400" : ""}`}
                          >
                            <span className="font-mono text-xs font-bold">
                              {badge.symbol} {badge.label}
                            </span>
                            <span className={`text-[10px] ${stale ? "font-semibold text-amber-200" : "opacity-80"}`}>
                              {cellEvidenceLabel}
                            </span>
                          </button>
                        </td>
                      );
                    })}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          {activeCandidate && activeRequirement && activeAssessment && (() => {
            const activeContextKey = computeVerificationContextKey({
              description: draft.description,
              requirementTitle: activeRequirement.title,
            });
            const activeIdentityKey = extractCandidateIdentityKey(activeCandidate.url);
            const activeFlipped = isCellVerdictFlipped(activeAssessment);
            const activeStale = isCellVerificationStale(activeAssessment, activeContextKey, {
              candidateUrl: activeCandidate.url, pricing: activeCandidate.pricing,
            });
            const activeHumanSource =
              activeAssessment.source === "REQUESTER_CONFIRMED" ||
              activeAssessment.source === "COMMUNITY_TESTED";
            const activeHumanVerified = isCellHumanVerified(activeAssessment) && !activeStale;
            return (
            <div
              aria-label="Selected cell evidence inspector"
              className="space-y-3 rounded-xl border border-sky-400/35 bg-[#0d111a] p-4 text-xs"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <span className="font-mono text-[11px] font-semibold text-sky-300">
                    {activeCandidate.name} · {activeRequirement.key}
                  </span>
                  <p className="text-slate-200">{activeRequirement.title}</p>
                </div>
                <button
                  type="button"
                  onClick={() => setSelectedCell(null)}
                  className="text-[11px] text-slate-400 hover:text-slate-200"
                >
                  Close
                </button>
              </div>

              {activeStale && (
                <div
                  role="status"
                  className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-amber-400/40 bg-amber-400/10 px-3 py-2 text-[11px] text-amber-100"
                >
                  <span>
                    {activeFlipped && activeAssessment.verifiedStatus ? (
                      <>
                        <strong>Needs re-check:</strong> Verdict changed from{" "}
                        <strong>{STATUS_BADGE[activeAssessment.verifiedStatus].label}</strong> to{" "}
                        <strong>{STATUS_BADGE[activeAssessment.status].label}</strong>. Your prior hands-on
                        observation was recorded for {STATUS_BADGE[activeAssessment.verifiedStatus].label} — update
                        your observation and confirm, or revert the dropdown.
                      </>
                    ) : (
                      <>
                        <strong>Needs re-check:</strong> Spec platform, tasks, verification scenario, product
                        identity, or requirement changed since this hands-on check was recorded.
                      </>
                    )}
                  </span>
                  <div className="flex flex-wrap items-center gap-1.5">
                    {activeFlipped && activeAssessment.verifiedStatus && (
                      <button
                        type="button"
                        onClick={() =>
                          updateCellAssessment(activeCandidate.id, activeRequirement.key, {
                            status: activeAssessment.verifiedStatus!,
                            handsOnNotes: activeAssessment.previousObservation?.handsOnNotes ?? activeAssessment.handsOnNotes,
                            previousObservation: null,
                          })
                        }
                        className="shrink-0 rounded-md border border-slate-600 bg-slate-900 px-2.5 py-1 text-[11px] font-semibold text-slate-200 hover:border-sky-400/50"
                      >
                        Revert to {STATUS_BADGE[activeAssessment.verifiedStatus].label}
                      </button>
                    )}
                    <button
                      type="button"
                      disabled={!canConfirmObservation(activeAssessment)}
                      title={
                        !canConfirmObservation(activeAssessment)
                          ? "Update the hands-on observation below so it matches the new verdict before confirming."
                          : undefined
                      }
                      onClick={() =>
                        updateCellAssessment(activeCandidate.id, activeRequirement.key, {
                          verifiedContextKey: activeContextKey,
                          verifiedStatus: activeAssessment.status,
                          previousObservation: null,
                          verifiedIdentityKey: activeIdentityKey,
                          verifiedPlan: activeCandidate.pricing?.trim() || null,
                        })
                      }
                      className="shrink-0 rounded-md border border-amber-400/50 bg-amber-400/20 px-2.5 py-1 text-[11px] font-semibold text-amber-100 hover:bg-amber-400/30 disabled:opacity-50"
                    >
                      {activeFlipped
                        ? `Confirm ${STATUS_BADGE[activeAssessment.status].label} with updated observation`
                        : "Re-confirm under current conditions"}
                    </button>
                  </div>
                </div>
              )}

              <div className="grid gap-3 sm:grid-cols-2">
                <div className="space-y-1">
                  <label htmlFor="cell-status" className="block font-semibold text-slate-300">
                    Assessment Status
                  </label>
                  <select
                    id="cell-status"
                    value={activeAssessment.status}
                    onChange={(e) => {
                      const nextStatus = e.target.value as AlternativeCellStatus;
                      const wasVerified = isCellHumanVerified(activeAssessment);
                      const priorVerifiedStatus =
                        activeAssessment.verifiedStatus ??
                        (wasVerified ? activeAssessment.status : null);
                      const priorNotes = activeAssessment.handsOnNotes?.trim() || activeAssessment.evidence?.trim();
                      updateCellAssessment(activeCandidate.id, activeRequirement.key, {
                        status: nextStatus,
                        ...(priorVerifiedStatus ? { verifiedStatus: priorVerifiedStatus } : {}),
                        ...(priorVerifiedStatus === nextStatus && activeAssessment.previousObservation
                          ? { handsOnNotes: activeAssessment.previousObservation.handsOnNotes, previousObservation: null }
                          : {}),
                        ...(priorVerifiedStatus &&
                        priorVerifiedStatus !== nextStatus &&
                        priorNotes &&
                        activeAssessment.status === priorVerifiedStatus
                          ? {
                              previousObservation: {
                                status: priorVerifiedStatus,
                                handsOnNotes: priorNotes,
                                verifiedContextKey: activeAssessment.verifiedContextKey ?? null,
                              },
                            }
                          : {}),
                      });
                    }}
                    className="w-full rounded-lg border border-slate-700 bg-[#07090e] px-2.5 py-1.5 text-slate-100"
                  >
                    <option value="MET">✓ Met</option>
                    <option value="PARTIAL">~ Partial</option>
                    <option value="UNMET">✕ Unmet (Gap / Dealbreaker)</option>
                    <option value="UNKNOWN">? Unknown (Needs Verification)</option>
                  </select>
                </div>

                <div className="space-y-1">
                  <label htmlFor="cell-source" className="block font-semibold text-slate-300">
                    Source / Provenance
                  </label>
                  <select
                    id="cell-source"
                    value={activeAssessment.source}
                    onChange={(e) => {
                      const nextSource = e.target.value as AlternativeEvidenceSource;
                      updateCellAssessment(activeCandidate.id, activeRequirement.key, {
                        source: nextSource,
                        verifiedContextKey:
                          activeAssessment.verifiedContextKey ?? (nextSource !== "DOCUMENTED" ? activeContextKey : null),
                        ...(nextSource !== "DOCUMENTED" && !activeAssessment.verifiedStatus && activeAssessment.handsOnNotes
                          ? { verifiedStatus: activeAssessment.status, verifiedIdentityKey: activeIdentityKey,
                              verifiedPlan: activeCandidate.pricing?.trim() || null }
                          : {}),
                        handsOnNotes: activeAssessment.handsOnNotes ?? null,
                      });
                    }}
                    className="w-full rounded-lg border border-slate-700 bg-[#07090e] px-2.5 py-1.5 text-slate-100"
                  >
                    <option value="DOCUMENTED">Documented (docs / marketing claim)</option>
                    <option value="COMMUNITY_TESTED">Independently tested</option>
                    <option value="REQUESTER_CONFIRMED">Requester-confirmed (hands-on)</option>
                  </select>
                </div>
              </div>

              {!activeHumanSource && activeAssessment.previousObservation && (
                <div className="rounded-lg border border-amber-400/25 bg-amber-400/5 p-3 text-[11px] text-amber-100">
                  <p className="font-semibold text-amber-200">
                    Unverified imported hands-on history ({STATUS_BADGE[activeAssessment.previousObservation.status].label})
                  </p>
                  <p className="mt-1 text-slate-200">{activeAssessment.previousObservation.handsOnNotes}</p>
                  <p className="mt-1 text-[10px] text-slate-400">
                    Imported notes are never counted as verified automatically. Change Source / Provenance above and
                    record your confirmed hands-on observation to verify.
                  </p>
                </div>
              )}

              {activeHumanSource && (
                <div className="space-y-1 rounded-lg border border-emerald-400/25 bg-emerald-400/5 p-3">
                  <label htmlFor="cell-hands-on" className="block font-semibold text-emerald-200">
                    Hands-on test observation (required for verified fit; separate from imported docs)
                  </label>
                  <textarea
                    id="cell-hands-on"
                    rows={2}
                    value={activeAssessment.handsOnNotes ?? ""}
                    onChange={(e) =>
                      updateCellAssessment(activeCandidate.id, activeRequirement.key, {
                        handsOnNotes: e.target.value || null,
                        // A pending re-check cannot silently move the original verification to a new context.
                        ...(activeStale || activeAssessment.verifiedStatus ? {} : {
                          verifiedStatus: activeAssessment.status,
                          verifiedContextKey: activeContextKey,
                          verifiedIdentityKey: activeIdentityKey,
                          verifiedPlan: activeCandidate.pricing?.trim() || null,
                        }),
                      })
                    }
                    placeholder="Record what you actually observed in hands-on testing (e.g., opened sample file, verified layer tree editable, exported cleanly)..."
                    className="w-full rounded-lg border border-slate-700 bg-[#07090e] px-2.5 py-1.5 text-slate-100"
                  />
                  {activeAssessment.previousObservation && (
                    <p className="text-[10px] text-slate-400">
                      Previous recorded check ({STATUS_BADGE[activeAssessment.previousObservation.status].label}):{" "}
                      {activeAssessment.previousObservation.handsOnNotes}
                    </p>
                  )}
                  {!activeHumanVerified && !activeStale && (
                    <p className="text-[11px] text-amber-200">
                      To count as verified fit, record a specific hands-on observation above (not a generic link note)
                      and clear any unresolved &ldquo;needs confirmation&rdquo; uncertainty below.
                    </p>
                  )}
                </div>
              )}

              <div className="grid gap-3 sm:grid-cols-2">
                <div className="space-y-1">
                  <label htmlFor="cell-evidence" className="block font-semibold text-slate-300">
                    Documented Evidence / Explanation (at least 8 characters, with a source link for docs)
                  </label>
                  <textarea
                    id="cell-evidence"
                    rows={2}
                    value={activeAssessment.evidence ?? ""}
                    onChange={(e) =>
                      updateCellAssessment(activeCandidate.id, activeRequirement.key, {
                        evidence: e.target.value || null,
                      })
                    }
                    placeholder="What official docs or product pages say..."
                    className="w-full rounded-lg border border-slate-700 bg-[#07090e] px-2.5 py-1.5 text-slate-100"
                  />
                </div>

                <div className="space-y-1">
                  <label htmlFor="cell-uncertainty" className="block font-semibold text-slate-300">
                    Remaining Uncertainty
                  </label>
                  <textarea
                    id="cell-uncertainty"
                    rows={2}
                    value={activeAssessment.uncertainty ?? ""}
                    onChange={(e) =>
                      updateCellAssessment(activeCandidate.id, activeRequirement.key, {
                        uncertainty: e.target.value || null,
                      })
                    }
                    placeholder="What still needs hands-on confirmation?"
                    className="w-full rounded-lg border border-slate-700 bg-[#07090e] px-2.5 py-1.5 text-slate-100"
                  />
                </div>
              </div>

              <div className="space-y-1">
                <label htmlFor="cell-url" className="block font-semibold text-slate-300">
                  Source URL (optional, https://)
                </label>
                <div className="flex items-center gap-2">
                  <input
                    id="cell-url"
                    value={activeAssessment.sourceUrl ?? ""}
                    onChange={(e) =>
                      updateCellAssessment(activeCandidate.id, activeRequirement.key, {
                        sourceUrl: e.target.value.trim() || null,
                      })
                    }
                    placeholder="https://example.com/features"
                    className="flex-1 rounded-lg border border-slate-700 bg-[#07090e] px-2.5 py-1.5 text-slate-100"
                  />
                  {sanitizeExternalHttpsUrl(activeAssessment.sourceUrl) && (
                    <a
                      href={sanitizeExternalHttpsUrl(activeAssessment.sourceUrl)!}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1 rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-sky-300 hover:underline"
                    >
                      Open
                      <ExternalLink size={11} aria-hidden="true" />
                    </a>
                  )}
                </div>
              </div>

              {activeAssessment.clauseEvidence && activeAssessment.clauseEvidence.length > 0 && (
                <div className="space-y-1.5 rounded-lg border border-slate-800 bg-[#07090e] p-3">
                  <p className="text-[11px] font-semibold text-slate-200">
                    Clause-Level Audit Breakdown ({activeAssessment.clauseEvidence.length})
                  </p>
                  <ul className="space-y-1.5 text-[11px]">
                    {activeAssessment.clauseEvidence.map((cl, idx) => (
                      <li
                        key={`${cl.clauseId ?? idx}-${cl.clause}`}
                        className="rounded border border-slate-800/80 bg-[#0d111a] px-2.5 py-1.5"
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <span className="font-medium text-slate-200">
                            {cl.clauseId ? <span className="mr-1.5 font-mono text-[10px] text-slate-500">{cl.clauseId}</span> : null}
                            {cl.clause}
                          </span>
                          <span
                            className={`rounded px-1.5 py-0.5 font-mono text-[10px] font-semibold ${
                              cl.verdict === "PROVEN"
                                ? "bg-emerald-400/15 text-emerald-300"
                                : cl.verdict === "DENIED"
                                  ? "bg-rose-400/15 text-rose-300"
                                  : "bg-slate-800 text-slate-400"
                            }`}
                          >
                            {cl.verdict}
                          </span>
                        </div>
                        {cl.quote && (
                          <p className="mt-1 text-slate-300">&ldquo;{cl.quote}&rdquo;</p>
                        )}
                        <div className="mt-1 flex flex-wrap items-center justify-between gap-2 text-[10px] text-slate-400">
                          <span>{cl.reason || (cl.verdict === "UNPROVEN" ? "Missing direct supporting passage." : "")}</span>
                          {sanitizeExternalHttpsUrl(cl.sourceUrl) && (
                            <a
                              href={sanitizeExternalHttpsUrl(cl.sourceUrl)!}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="inline-flex items-center gap-1 text-sky-300 hover:underline"
                            >
                              Source
                              <ExternalLink size={10} aria-hidden="true" />
                            </a>
                          )}
                        </div>
                      </li>
                    ))}
                  </ul>
                </div>
              )}
            </div>
            );
          })()}

          <p className="flex items-center gap-1.5 text-[11px] text-slate-500">
            <HelpCircle size={12} aria-hidden="true" />
            Tip: Updating any requirement or toggling MUST / NICE above immediately recalculates candidate coverage.
          </p>
        </div>
      )}
    </section>
  );
}
