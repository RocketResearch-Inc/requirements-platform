import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { resolveRequirementFocusTarget } from "../src/lib/draft-storage.ts";

const ROOT = resolve(import.meta.dirname, "..");

describe("App and quick-add accessibility", () => {
  it("includes focus rings and reduced motion support in app styles", () => {
    const css = readFileSync(resolve(ROOT, "src/app/globals.css"), "utf8");
    assert.match(css, /:focus-visible/);
    assert.match(css, /prefers-reduced-motion:\s*reduce/);
  });

  it("ensures Next.js layout and QuickAddComposer include skip link, ARIA live feedback, tags, and keyboard reordering", () => {
    const layout = readFileSync(resolve(ROOT, "src/app/layout.tsx"), "utf8");
    const composer = readFileSync(resolve(ROOT, "src/components/QuickAddComposer.tsx"), "utf8");

    assert.match(layout, /href="#main-content"/);
    assert.match(layout, /id="main-content"/);

    assert.match(composer, /role="alert"/);
    assert.match(composer, /aria-live="polite"/);
    assert.match(composer, /aria-invalid=/);
    assert.match(composer, /aria-describedby=/);
    assert.match(composer, /id="req-tags"/);
    assert.match(composer, /reorderRequirements/);
    assert.match(composer, /resolveRequirementFocusTarget/);
    assert.match(composer, /parseTagsInput/);
    assert.match(composer, /metaKey \|\| e\.ctrlKey/);
  });

  it("restores focus after QuickAddComposer keyboard actions", () => {
    assert.deepEqual(resolveRequirementFocusTarget("move-up", 2, 4), {
      kind: "button",
      control: "move-up",
      index: 2,
    });
    assert.deepEqual(resolveRequirementFocusTarget("move-up", 0, 4), {
      kind: "button",
      control: "move-down",
      index: 0,
    });
    assert.deepEqual(resolveRequirementFocusTarget("move-down", 3, 4), {
      kind: "button",
      control: "move-up",
      index: 3,
    });
    assert.deepEqual(resolveRequirementFocusTarget("toggle", 1, 4), {
      kind: "button",
      control: "toggle",
      index: 1,
    });
    assert.deepEqual(resolveRequirementFocusTarget("remove", 3, 3), {
      kind: "button",
      control: "remove",
      index: 2,
    });
    assert.deepEqual(resolveRequirementFocusTarget("remove", 0, 0), { kind: "input" });
  });
});
