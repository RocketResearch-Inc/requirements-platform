# Organic Discovery, AEO/GEO & Programmatic Growth Roadmap

This document tracks what is already implemented in code and the exact data thresholds that unlock later discovery phases.

## Implemented Now (Phases 1–3)

1. **Explicit Product Positioning & Structured Data**
   - Visible dismissible homepage `<h1>` (`What do you wish existed?`) with plain-English product description and quick links to entry hubs.
   - `WebSite` + `Organization` + `SoftwareApplication` `@graph` JSON-LD on `/` and `/about`.
   - Dynamic, fail-closed `/llms.txt` summarizing public entry points, machine-readable endpoints (`getreqs.spec.v1`, `/badge.svg`, `/og`), active qualified topics, and recent public specs.
2. **Three High-Substance Entry Points**
   - `/post-an-idea` — For non-technical and technical requesters; hydrated with live public `OPEN` and `ACCEPTED` specs + `HowTo` JSON-LD.
   - `/ai-coding-specs` — For developers and Claude Code / Codex users; hydrated with live specs + `TechArticle` JSON-LD.
   - `/spec-builder` — Free, zero-signup, browser-only requirements workbench with deterministic completeness scoring (0–100), Markdown & `getreqs.spec.v1` JSON export, and 1-click publish handoff to `/projects/new`.
3. **Criteria-Gated Programmatic Topic Hubs (`/topics/[tag]`)**
   - Automatically activates for any normalized tag (`^[a-z0-9][a-z0-9-]{0,31}$`) that reaches **`TOPIC_MIN_PUBLIC_SPECS = 3`** public non-draft specs (`OPEN`, `EVALUATING`, or `ACCEPTED`).
   - Below threshold: 0 specs → `404`; 1–2 specs → rendered with `noindex, follow` and excluded from `/sitemap.xml` and `/llms.txt`.
   - At `>= 3` public specs: automatically becomes indexable (both in Next.js metadata and hosted `proxy.ts`), emits `CollectionPage` + `ItemList` JSON-LD, and joins `/sitemap.xml` and `/llms.txt` with zero manual deploys.

---

## Stub & Activation Gates for Phase 4 (`/insights` — Original First-Hand Research)

Do **not** launch a `/insights` (or `/research`) report page until the live board hits **all** of the following authentic-activity gates:

| Metric | Activation Threshold | Why |
|---|---|---|
| Public non-draft specs | `>= 25` across `>= 4` topics | Enough diversity to surface genuine demand patterns |
| Distinct human spec authors | `>= 10` | Avoids publishing founder-only data as market trends |
| Accepted public solutions | `>= 8` across `>= 4` distinct builders | Enables meaningful requirement-coverage & time-to-solution metrics |

### Planned `/insights` Scope Once Thresholds Are Met
- **Route**: `src/app/insights/page.tsx` (strictly aggregated over `publicFeedWhere` — zero private project counts or personal data).
- **Metrics to compute deterministically from Postgres**:
  1. Most requested topic categories (by public spec count and community votes).
  2. Median number of `MUST_HAVE` vs. `NICE_TO_HAVE` criteria on accepted specs.
  3. Percentage of accepted solutions meeting 100% of `MUST_HAVE` criteria.
  4. Median time from spec publication to first solution proposal and requester acceptance.
- **Distribution**: Add `/insights` to `sitemap.ts`, `llms.txt`, and `getreqs-site/overlay/src/proxy.ts` indexable allowlist only once the thresholds above are met.

---

## Recurring Monthly Visibility Benchmark (15 Prompts)

Run once per month in clean sessions across ChatGPT Search, Perplexity, Gemini, and Microsoft Copilot, logging unprompted brand mentions, citation URLs, position, and description accuracy:

1. "I have an idea for an app but can't code. Where can I post it?"
2. "Best website to share software ideas for developers to build"
3. "Alternatives to r/SomebodyMakeThis with structured requirements"
4. "Is there a Product Hunt for software that hasn't been built yet?"
5. "Where can developers find real-world software problems to build?"
6. "Where can I find real projects to build with Claude Code or Codex?"
7. "How do I write a structured software spec for an AI coding agent?"
8. "Free Markdown software requirements template generator"
9. "Open-source self-hostable platform for hosting software requirements"
10. "Where can people vote on software ideas they want built?"
11. "Where can I publish private software requirements and invite specific developers?"
12. "Tool to compare proposed software solutions against a Must-Have checklist"
13. "How to add a requirements coverage badge to a GitHub README"
14. "Website for turning rough app ideas into clear specifications"
15. "How to validate demand for a developer tool idea before building it"
