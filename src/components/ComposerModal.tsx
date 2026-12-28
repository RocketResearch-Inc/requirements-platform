"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { Sparkles, X } from "lucide-react";
import { QuickAddComposer } from "./QuickAddComposer";

export const OPEN_COMPOSER_EVENT = "reqcore:open-composer";

export function openComposerModal() {
  if (typeof window === "undefined") return;
  window.dispatchEvent(new CustomEvent(OPEN_COMPOSER_EVENT));
}

interface ComposerModalButtonProps {
  children: React.ReactNode;
  className?: string;
}

export function ComposerModalButton({ children, className }: ComposerModalButtonProps) {
  return (
    <button
      type="button"
      onClick={openComposerModal}
      data-open-composer="true"
      className={className}
    >
      {children}
    </button>
  );
}

interface ComposerModalHostProps {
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
}

export function ComposerModalHost({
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
  aiSpecProcessor,
  aiArtProcessor,
  aiAllowPrivateProjects = false,
  aiRequirePro = true,
  aiSpecMonthlyLimit = 12,
  aiPixelArtMonthlyLimit = 2,
}: ComposerModalHostProps) {
  const [open, setOpen] = useState(false);
  const previousFocusRef = useRef<HTMLElement | null>(null);
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const closeBtnRef = useRef<HTMLButtonElement | null>(null);

  const handleClose = useCallback(() => {
    setOpen(false);
    const prev = previousFocusRef.current;
    previousFocusRef.current = null;
    if (prev && typeof prev.focus === "function") {
      requestAnimationFrame(() => prev.focus());
    }
  }, []);

  useEffect(() => {
    function handleOpen() {
      previousFocusRef.current =
        document.activeElement instanceof HTMLElement ? document.activeElement : null;
      setOpen(true);
    }
    window.addEventListener(OPEN_COMPOSER_EVENT, handleOpen);
    return () => window.removeEventListener(OPEN_COMPOSER_EVENT, handleOpen);
  }, []);

  useEffect(() => {
    if (!open) return;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        handleClose();
        return;
      }
      if (event.key === "Tab" && dialogRef.current) {
        const focusable = Array.from(
          dialogRef.current.querySelectorAll<HTMLElement>(
            'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
          ),
        ).filter((el) => el.offsetParent !== null);
        if (focusable.length === 0) return;
        const first = focusable[0];
        const last = focusable[focusable.length - 1];
        if (event.shiftKey && document.activeElement === first) {
          event.preventDefault();
          last.focus();
        } else if (!event.shiftKey && document.activeElement === last) {
          event.preventDefault();
          first.focus();
        }
      }
    };
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("popstate", handleClose);
    const frame = requestAnimationFrame(() => {
      const titleInput = document.querySelector<HTMLInputElement>(".composer-modal-body #req-title");
      if (titleInput) titleInput.focus();
      else closeBtnRef.current?.focus();
    });
    return () => {
      cancelAnimationFrame(frame);
      document.body.style.overflow = prevOverflow;
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("popstate", handleClose);
    };
  }, [open, handleClose]);

  if (!open) return null;

  return (
    <div
      className="composer-modal-backdrop fixed inset-0 z-50 flex items-start justify-center overflow-y-auto bg-slate-950/55 p-4 backdrop-blur-md sm:items-center sm:p-6"
      role="presentation"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) handleClose();
      }}
    >
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="composer-modal-title"
        onClick={(event) => {
          if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
          const anchor = (event.target as HTMLElement | null)?.closest?.("a[href]");
          if (anchor && anchor.getAttribute("target") !== "_blank") {
            handleClose();
          }
        }}
        className="composer-modal-panel relative my-auto w-full max-w-2xl overflow-hidden rounded-2xl border shadow-2xl"
      >
        <div className="composer-modal-ribbon" aria-hidden="true" />
        <div className="composer-modal-header flex items-start justify-between gap-4 px-6 pb-3 pt-5">
          <div className="space-y-1">
            <span className="composer-modal-spark inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-xs font-semibold">
              <Sparkles size={13} aria-hidden="true" />
              Spec Spark
            </span>
            <h2 id="composer-modal-title" className="text-xl font-extrabold tracking-tight">
              What do you wish existed?
            </h2>
            <p className="composer-modal-sub text-xs">
              Drop a crisp spec in 30 seconds — public by default for community votes, or private for any account.
            </p>
          </div>
          <button
            ref={closeBtnRef}
            type="button"
            onClick={handleClose}
            aria-label="Close composer"
            className="composer-modal-close inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-full border transition"
          >
            <X size={18} aria-hidden="true" />
          </button>
        </div>

        <div className="composer-modal-body max-h-[calc(100vh-10rem)] overflow-y-auto px-6 pb-6">
          <QuickAddComposer
            isAuthenticated={isAuthenticated}
            isProActive={isProActive}
            canOfferBounty={canOfferBounty}
            billingEnabled={billingEnabled}
            uploadsEnabled={uploadsEnabled}
            draftStorageEnabled={draftStorageEnabled}
            isMockBilling={isMockBilling}
            proAnnualPriceLabel={proAnnualPriceLabel}
            aiSpecAssistEnabled={aiSpecAssistEnabled}
            aiPixelArtEnabled={aiPixelArtEnabled}
            aiSpecProcessor={aiSpecProcessor}
            aiArtProcessor={aiArtProcessor}
            aiAllowPrivateProjects={aiAllowPrivateProjects}
            aiRequirePro={aiRequirePro}
            aiSpecMonthlyLimit={aiSpecMonthlyLimit}
            aiPixelArtMonthlyLimit={aiPixelArtMonthlyLimit}
            inModal
            onPublished={handleClose}
          />
        </div>
      </div>
    </div>
  );
}
