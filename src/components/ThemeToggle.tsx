"use client";

import { useEffect, useState } from "react";
import { Monitor, Moon, Sun } from "lucide-react";
import {
  defaultThemeMode,
  parseThemeMode,
  themeModes,
  themeStorageKey,
  type ThemeMode,
} from "@/lib/theme-mode";

function applyThemeAttribute(mode: ThemeMode) {
  const root = document.documentElement;
  if (mode === "light" || mode === "dark") {
    root.dataset.theme = mode;
  } else {
    delete root.dataset.theme;
  }
}

const MODE_ORDER: ThemeMode[] = ["system", "light", "dark"];

export function ThemeToggle() {
  const [mode, setMode] = useState<ThemeMode>(defaultThemeMode);

  useEffect(() => {
    function syncFromStorage() {
      try {
        const stored = parseThemeMode(localStorage.getItem(themeStorageKey));
        setMode(stored);
        applyThemeAttribute(stored);
      } catch {
        setMode(defaultThemeMode);
      }
    }
    syncFromStorage();
    const onStorage = (event: StorageEvent) => {
      if (event.key === themeStorageKey || event.key === null) syncFromStorage();
    };
    window.addEventListener("storage", onStorage);
    return () => window.removeEventListener("storage", onStorage);
  }, []);

  function selectMode(next: ThemeMode) {
    setMode(next);
    applyThemeAttribute(next);
    try {
      if (next === defaultThemeMode) {
        localStorage.removeItem(themeStorageKey);
      } else {
        localStorage.setItem(themeStorageKey, next);
      }
    } catch {
      // Ignore storage quota / privacy mode errors; current session still updates.
    }
  }

  return (
    <div
      role="group"
      aria-label="Color theme"
      className="theme-toggle inline-flex items-center rounded-full border border-slate-700/80 bg-slate-900/80 p-0.5"
    >
      {MODE_ORDER.map((option) => {
        const active = mode === option;
        const Icon = option === "system" ? Monitor : option === "light" ? Sun : Moon;
        const label = themeModes[option];
        return (
          <button
            key={option}
            type="button"
            onClick={() => selectMode(option)}
            aria-pressed={active}
            aria-label={`${label} theme`}
            title={`${label} theme`}
            data-theme-choice={option}
            className={`theme-toggle-btn inline-flex items-center gap-1 rounded-full px-2 py-1 text-xs font-medium transition ${
              active ? "is-active bg-sky-400/20 text-sky-200" : "text-slate-400 hover:text-slate-100"
            }`}
          >
            <Icon size={14} aria-hidden="true" />
            <span className="sr-only sm:not-sr-only sm:inline">{label}</span>
          </button>
        );
      })}
    </div>
  );
}
