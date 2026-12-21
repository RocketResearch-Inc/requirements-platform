/**
 * Pure theme-mode helpers for Requirements dark/light/system styling.
 *
 * Defaults to `"system"` so the UI automatically follows the user's OS
 * `prefers-color-scheme` setting unless explicitly overridden to `"light"` or `"dark"`.
 */

export type ThemeMode = "system" | "light" | "dark";

export const defaultThemeMode: ThemeMode = "system";
export const themeStorageKey = "reqcore-theme-mode";

export const themeModes: Record<ThemeMode, string> = {
  system: "System",
  light: "Light",
  dark: "Dark",
};

export function parseThemeMode(raw: string | null | undefined): ThemeMode {
  if (raw === "light" || raw === "dark" || raw === "system") {
    return raw;
  }
  return defaultThemeMode;
}

export function resolveEffectiveTheme(mode: ThemeMode, systemPrefersDark: boolean): "light" | "dark" {
  if (mode === "light") return "light";
  if (mode === "dark") return "dark";
  return systemPrefersDark ? "dark" : "light";
}

/**
 * Tiny synchronous init script executed in `<head>` to prevent flash-of-wrong-theme
 * before React hydration. Leaves `data-theme` unset for `"system"` so CSS
 * `@media (prefers-color-scheme: dark)` drives the default seamlessly.
 */
export const THEME_INIT_SCRIPT = `(function(){try{var m=localStorage.getItem(${JSON.stringify(
  themeStorageKey,
)});if(m==="light"||m==="dark"){document.documentElement.dataset.theme=m;}else{delete document.documentElement.dataset.theme;}}catch(e){}})();`;
