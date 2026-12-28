"use client";

import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import { Bell, CheckCheck, RefreshCw, X } from "lucide-react";
import type { NotificationItem } from "@/lib/notifications-service";
import { formatRelativeTime } from "@/lib/time-format";

interface NotificationsMenuProps {
  userId: string;
}

const FOCUS_REFRESH_COOLDOWN_MS = 15_000;
const OPEN_REFRESH_COOLDOWN_MS = 3_000;

function seenStorageKey(userId: string) {
  return `reqcore-notif-seen-${userId}`;
}

export function NotificationsMenu({ userId }: NotificationsMenuProps) {
  const [open, setOpen] = useState(false);
  const [items, setItems] = useState<NotificationItem[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [lastSeenMs, setLastSeenMs] = useState<number>(0);
  const [mobileTopPx, setMobileTopPx] = useState<number>(72);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const buttonRef = useRef<HTMLButtonElement | null>(null);
  const inFlightRef = useRef(false);
  const lastFetchMsRef = useRef(0);
  const mountedRef = useRef(true);

  const fetchNotifications = useCallback((minCooldownMs: number) => {
    const nowMs = Date.now();
    if (inFlightRef.current) return;
    if (minCooldownMs > 0 && lastFetchMsRef.current > 0 && nowMs - lastFetchMsRef.current < minCooldownMs) {
      return;
    }

    inFlightRef.current = true;
    setRefreshing(true);
    fetch("/api/account/notifications", { credentials: "same-origin", cache: "no-store" })
      .then((res) => (res.ok ? res.json() : null))
      .then((json: { notifications?: NotificationItem[] } | null) => {
        if (!mountedRef.current) return;
        lastFetchMsRef.current = Date.now();
        if (json?.notifications) {
          setItems(json.notifications);
        }
        setLoaded(true);
      })
      .catch(() => {
        if (!mountedRef.current) return;
        setLoaded(true);
      })
      .finally(() => {
        inFlightRef.current = false;
        if (mountedRef.current) setRefreshing(false);
      });
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    try {
      const saved = Number(localStorage.getItem(seenStorageKey(userId)) ?? "0");
      if (Number.isFinite(saved) && saved > 0) setLastSeenMs(saved);
    } catch {
      // Ignore storage failures
    }

    lastFetchMsRef.current = 0;
    fetchNotifications(0);

    function onWindowFocus() {
      fetchNotifications(FOCUS_REFRESH_COOLDOWN_MS);
    }
    function onVisibilityChange() {
      if (document.visibilityState === "visible") {
        fetchNotifications(FOCUS_REFRESH_COOLDOWN_MS);
      }
    }

    window.addEventListener("focus", onWindowFocus);
    document.addEventListener("visibilitychange", onVisibilityChange);
    return () => {
      mountedRef.current = false;
      window.removeEventListener("focus", onWindowFocus);
      document.removeEventListener("visibilitychange", onVisibilityChange);
    };
  }, [userId, fetchNotifications]);

  useEffect(() => {
    if (!open) return;
    fetchNotifications(OPEN_REFRESH_COOLDOWN_MS);
    function syncAnchor() {
      const rect = buttonRef.current?.getBoundingClientRect();
      if (!rect) return;
      const headerTop = buttonRef.current?.closest("header")?.getBoundingClientRect().top ?? 0;
      const nextTop = Math.max(48, Math.min(Math.round(rect.bottom - headerTop + 8), Math.max(48, window.innerHeight - 220)));
      setMobileTopPx(nextTop);
    }
    syncAnchor();

    function onKeyDown(e: KeyboardEvent) {
      if (e.key === "Escape") setOpen(false);
    }
    function onPointerDown(e: Event) {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    }
    window.addEventListener("resize", syncAnchor);
    document.addEventListener("keydown", onKeyDown);
    document.addEventListener("pointerdown", onPointerDown);
    return () => {
      window.removeEventListener("resize", syncAnchor);
      document.removeEventListener("keydown", onKeyDown);
      document.removeEventListener("pointerdown", onPointerDown);
    };
  }, [open, fetchNotifications]);

  const unreadCount = items.filter((item) => Date.parse(item.createdAt) > lastSeenMs).length;

  function markAllRead() {
    const nowMs = Date.now();
    setLastSeenMs(nowMs);
    try {
      localStorage.setItem(seenStorageKey(userId), String(nowMs));
    } catch {
      // Ignore storage errors
    }
  }

  return (
    <div ref={containerRef} className="relative">
      <button
        ref={buttonRef}
        type="button"
        onClick={() => setOpen((prev) => !prev)}
        aria-expanded={open}
        aria-haspopup="dialog"
        aria-label={unreadCount > 0 ? `Notifications (${unreadCount} unread)` : "Notifications"}
        className="relative inline-flex h-8 w-8 items-center justify-center rounded-full border border-slate-700 bg-slate-900 text-slate-300 transition hover:border-sky-400/50 hover:text-sky-200"
      >
        <Bell size={15} aria-hidden="true" />
        {unreadCount > 0 && (
          <span
            aria-hidden="true"
            className="absolute -right-1 -top-1 grid min-h-4 min-w-4 place-items-center rounded-full bg-sky-400 px-1 font-mono text-[10px] font-extrabold text-slate-950"
          >
            {unreadCount > 9 ? "9+" : unreadCount}
          </span>
        )}
      </button>

      {open && (
        <div
          role="dialog"
          aria-label="Recent notifications"
          style={{ ["--notif-mobile-top" as string]: `${mobileTopPx}px` }}
          className="notifications-popover fixed left-3 right-3 top-[var(--notif-mobile-top,72px)] z-50 max-h-[calc(100vh-6rem)] rounded-2xl border border-slate-700 bg-[#111725] p-3 shadow-2xl sm:absolute sm:left-auto sm:right-0 sm:top-10 sm:w-80 sm:max-w-[calc(100vw-2rem)]"
        >
          <div className="mb-2 flex items-center justify-between gap-2 border-b border-slate-800 pb-2">
            <span className="font-mono text-xs font-semibold uppercase tracking-wider text-slate-300">
              Notifications
            </span>
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={() => fetchNotifications(0)}
                disabled={refreshing}
                aria-label="Refresh notifications"
                title="Refresh notifications"
                className="inline-flex h-6 w-6 items-center justify-center rounded-md text-slate-400 transition hover:text-sky-300 disabled:opacity-50"
              >
                <RefreshCw size={13} className={refreshing ? "animate-spin" : ""} aria-hidden="true" />
              </button>
              {unreadCount > 0 && (
                <button
                  type="button"
                  onClick={markAllRead}
                  className="inline-flex items-center gap-1 text-[11px] font-medium text-sky-300 hover:underline"
                >
                  <CheckCheck size={13} aria-hidden="true" />
                  Mark read
                </button>
              )}
              <button
                type="button"
                onClick={() => setOpen(false)}
                aria-label="Close notifications"
                className="inline-flex h-6 w-6 items-center justify-center rounded-md text-slate-400 hover:text-slate-100"
              >
                <X size={14} aria-hidden="true" />
              </button>
            </div>
          </div>

          {!loaded ? (
            <p className="py-4 text-center text-xs text-slate-400">Loading activity…</p>
          ) : items.length === 0 ? (
            <p className="py-4 text-center text-xs text-slate-400">
              No notifications yet. Proposals, reviews, and private project invites will appear here.
            </p>
          ) : (
            <ul className="max-h-[min(20rem,calc(100vh-11rem))] space-y-1.5 overflow-y-auto pr-0.5">
              {items.map((item) => {
                const unread = Date.parse(item.createdAt) > lastSeenMs;
                return (
                  <li key={item.id}>
                    <Link
                      href={item.href}
                      onClick={() => {
                        markAllRead();
                        setOpen(false);
                      }}
                      className={`block rounded-xl border px-3 py-2 text-xs transition hover:border-sky-400/50 ${
                        unread
                          ? "border-sky-400/30 bg-sky-400/10 text-slate-100"
                          : "border-slate-800 bg-[#0d111a] text-slate-300"
                      }`}
                    >
                      <div className="flex items-start justify-between gap-2">
                        <span className="font-semibold leading-snug">{item.title}</span>
                        <span className="shrink-0 font-mono text-[10px] text-slate-500">
                          {formatRelativeTime(item.createdAt)}
                        </span>
                      </div>
                      <p className="mt-0.5 line-clamp-2 text-[11px] text-slate-400">{item.detail}</p>
                    </Link>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      )}
    </div>
  );
}
