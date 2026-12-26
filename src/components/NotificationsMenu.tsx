"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { Bell, CheckCheck } from "lucide-react";
import type { NotificationItem } from "@/lib/notifications-service";

interface NotificationsMenuProps {
  userId: string;
}

function seenStorageKey(userId: string) {
  return `reqcore-notif-seen-${userId}`;
}

function formatRelativeTime(iso: string): string {
  const deltaSec = Math.max(0, Math.floor((Date.now() - Date.parse(iso)) / 1000));
  if (deltaSec < 60) return "just now";
  if (deltaSec < 3600) return `${Math.floor(deltaSec / 60)}m ago`;
  if (deltaSec < 86400) return `${Math.floor(deltaSec / 3600)}h ago`;
  return `${Math.floor(deltaSec / 86400)}d ago`;
}

export function NotificationsMenu({ userId }: NotificationsMenuProps) {
  const [open, setOpen] = useState(false);
  const [items, setItems] = useState<NotificationItem[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [lastSeenMs, setLastSeenMs] = useState<number>(0);
  const containerRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    try {
      const saved = Number(localStorage.getItem(seenStorageKey(userId)) ?? "0");
      if (Number.isFinite(saved) && saved > 0) setLastSeenMs(saved);
    } catch {
      // Ignore storage failures
    }

    let cancelled = false;
    fetch("/api/account/notifications", { credentials: "same-origin" })
      .then((res) => (res.ok ? res.json() : null))
      .then((json: { notifications?: NotificationItem[] } | null) => {
        if (!cancelled && json?.notifications) {
          setItems(json.notifications);
          setLoaded(true);
        }
      })
      .catch(() => {
        if (!cancelled) setLoaded(true);
      });
    return () => {
      cancelled = true;
    };
  }, [userId]);

  useEffect(() => {
    if (!open) return;
    function onKeyDown(e: KeyboardEvent) {
      if (e.key === "Escape") setOpen(false);
    }
    function onPointerDown(e: MouseEvent) {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    }
    document.addEventListener("keydown", onKeyDown);
    document.addEventListener("mousedown", onPointerDown);
    return () => {
      document.removeEventListener("keydown", onKeyDown);
      document.removeEventListener("mousedown", onPointerDown);
    };
  }, [open]);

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
          className="notifications-popover absolute right-0 top-10 z-50 w-80 max-w-[calc(100vw-2rem)] rounded-2xl border border-slate-700 bg-[#111725] p-3 shadow-2xl"
        >
          <div className="mb-2 flex items-center justify-between border-b border-slate-800 pb-2">
            <span className="font-mono text-xs font-semibold uppercase tracking-wider text-slate-300">
              Notifications
            </span>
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
          </div>

          {!loaded ? (
            <p className="py-4 text-center text-xs text-slate-400">Loading activity…</p>
          ) : items.length === 0 ? (
            <p className="py-4 text-center text-xs text-slate-400">
              No notifications yet. Proposals, reviews, and private project invites will appear here.
            </p>
          ) : (
            <ul className="max-h-80 space-y-1.5 overflow-y-auto pr-0.5">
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
