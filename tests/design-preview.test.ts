import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import {
  defaultLook,
  isLoopback,
  looks,
  lookSummaries,
  parseLook,
  previewEnabled,
} from "../src/lib/design-preview.ts";
import {
  THEME_INIT_SCRIPT,
  defaultThemeMode,
  parseThemeMode,
  resolveEffectiveTheme,
} from "../src/lib/theme-mode.ts";

const ROOT = process.cwd();
const read = (rel: string) => fs.readFileSync(path.join(ROOT, rel), "utf8");

test("local preview requires explicit opt-in even on loopback", () => {
  for (const host of ["127.0.0.1", "[::1]", "localhost"]) {
    const url = `http://${host}:55840`;
    assert.equal(previewEnabled(url, "0"), false);
    assert.equal(previewEnabled(url, ""), false);
    assert.equal(previewEnabled(url, "1"), true);
  }
  for (const host of ["localhost.example.com", "127.0.0.1.example.com", "example.org", "0.0.0.0", ""]) {
    assert.equal(isLoopback(host), false);
    if (host) assert.equal(previewEnabled(`https://${host}`, "1"), false);
  }
});

test("Town Square is the primary default look while preserving all other 6 selectable looks", () => {
  assert.equal(defaultLook, "townsquare");
  const expectedIds = ["townsquare", "baseline", "ledger", "market", "studio", "bulletin", "nightdesk"];
  for (const id of expectedIds) {
    assert.ok(Object.hasOwn(looks, id), `Expected look "${id}" to be registered`);
    assert.equal(parseLook(id), id);
    assert.ok(lookSummaries[id as keyof typeof lookSummaries].length > 5);
  }
  for (const value of [null, "", "constructor", "__proto__", "obsolete"]) {
    assert.equal(parseLook(value), "townsquare");
  }
});

test("both composer surfaces disable tab draft storage for restricted beta", () => {
  const layout = read("src/app/layout.tsx");
  const newProject = read("src/app/projects/new/page.tsx");
  const modal = read("src/components/ComposerModal.tsx");
  const composer = read("src/components/QuickAddComposer.tsx");

  assert.match(layout, /<ComposerModalHost\s+draftStorageEnabled=\{!config\.restrictedBeta\}/);
  assert.match(newProject, /<QuickAddComposer\s+draftStorageEnabled=\{!config\.restrictedBeta\}/);
  assert.match(modal, /draftStorageEnabled=\{draftStorageEnabled\}/);
  assert.match(composer, /if \(!draftStorageEnabled\) return;[\s\S]*?loadRequirementDraft\(\)/);
  assert.match(composer, /if \(!isAuthenticated && !draftStorageEnabled\) \{[\s\S]*?router\.push\("\/signin\?returnTo=\/projects\/new"\);\s+return;[\s\S]*?saveRequirementDraft\(/);
});

test("layout defaults to Town Square + Requirements branding, Explore home, popup composer, and system dark/light theme", () => {
  const layout = read("src/app/layout.tsx");
  const profileSettings = read("src/components/ProfileSettingsPanel.tsx");
  const home = read("src/app/page.tsx");
  const prodCss = read("src/app/townsquare.css");
  const previewCss = read("src/app/design-preview.css");
  const explore = read("src/components/ExploreFeed.tsx");
  const modal = read("src/components/ComposerModal.tsx");
  const detail = read("src/app/projects/[slug]/page.tsx");

  assert.match(layout, /data-look=\{defaultLook\}/);
  assert.match(layout, /\{site\.tagline\}/);
  assert.doesNotMatch(layout, /<ThemeToggle \/>/);
  assert.doesNotMatch(layout, /beta-notice-banner/);
  assert.match(profileSettings, /<ThemeToggle \/>/);
  assert.match(layout, /<ComposerModalHost/);
  assert.match(layout, /THEME_INIT_SCRIPT/);
  assert.match(layout, /SYSTEM_DEFAULT_THEME_SCRIPT/);
  assert.match(home, /<ExploreFeed/);

  // Verbose intro block removed; streamlined post kicker and "Reward" wording used instead of "Bounties"
  assert.doesNotMatch(explore, /Community Ranked/);
  assert.doesNotMatch(explore, /Vote for the projects you need or propose a solution/);
  assert.doesNotMatch(explore, /Paid Bounties|Mock Bounties/);
  assert.match(explore, /With Rewards/);
  assert.match(explore, /className="community-rail"/);
  assert.match(explore, /className="post-kicker/);

  // Popup composer modal uses blurred backdrop and accessible dialog semantics
  assert.match(modal, /role="dialog"/);
  assert.match(modal, /aria-modal="true"/);
  assert.match(prodCss, /backdrop-filter:\s*blur\(/);

  // Production CSS ships Town Square + system-default dark/light mode only; preview CSS retains all 6 alternate looks
  assert.match(prodCss, /@media \(prefers-color-scheme: dark\)/);
  assert.match(prodCss, /\[data-look="townsquare"\]\[data-theme="dark"\]/);
  assert.match(prodCss, /\[data-look="townsquare"\]\[data-theme="light"\]/);
  for (const unused of ["ledger", "market", "studio", "bulletin", "nightdesk"]) {
    assert.doesNotMatch(prodCss, new RegExp(`\\[data-look="${unused}"\\]`), `Production CSS should not include ${unused}`);
  }
  for (const id of ["ledger", "market", "studio", "townsquare", "bulletin", "nightdesk"]) {
    assert.match(previewCss, new RegExp(`\\[data-look="${id}"\\]`), `Missing preview CSS rules for ${id}`);
  }
  assert.match(detail, /className="detail-crumb"/);

  // Theme mode helpers default to system and resolve cleanly
  assert.equal(defaultThemeMode, "system");
  assert.equal(parseThemeMode(null), "system");
  assert.equal(parseThemeMode("invalid"), "system");
  assert.equal(parseThemeMode("light"), "light");
  assert.equal(parseThemeMode("dark"), "dark");
  assert.equal(resolveEffectiveTheme("system", true), "dark");
  assert.equal(resolveEffectiveTheme("system", false), "light");
  assert.equal(resolveEffectiveTheme("light", true), "light");
  assert.equal(resolveEffectiveTheme("dark", false), "dark");
  assert.match(THEME_INIT_SCRIPT, /reqcore-theme-mode/);
});
