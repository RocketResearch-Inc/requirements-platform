import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import {
  SOLUTION_WITHDRAWN_EVENT,
  formatAcceptButtonLabel,
  formatAcceptNotice,
  formatBountyDetailLabel,
  formatBountyListLabel,
  formatComposerBountyHint,
  formatComposerBountyLabel,
  isSimulatedBounty,
  shouldClearSubmissionBanner,
} from "../src/lib/bounty-display.ts";
import {
  buildPublishedProjectPath,
  createEmptyComposerState,
  shouldAllowComposerSubmit,
  shouldAutoNavigateAfterPublish,
} from "../src/lib/draft-storage.ts";

const ROOT = process.cwd();
const read = (rel: string) => fs.readFileSync(path.join(ROOT, rel), "utf8");

test("mock bounties are clearly labeled as simulated across list, detail, and accept controls", () => {
  const mockFunded = { amountCents: 150_000, status: "FUNDED" as const, provider: "MOCK" as const };
  const mockReleased = { amountCents: 250_000, status: "RELEASED" as const, provider: "MOCK" as const };

  assert.equal(isSimulatedBounty(mockFunded), true);

  const listLabel = formatBountyListLabel(mockFunded);
  assert.match(listLabel, /\$1,500/);
  assert.match(listLabel, /Simulated/i);
  assert.match(listLabel, /Mock/i);

  const detailFunded = formatBountyDetailLabel(mockFunded);
  assert.equal(detailFunded, "$1,500 Simulated Reward (Mock · FUNDED)");

  const detailReleased = formatBountyDetailLabel(mockReleased);
  assert.equal(detailReleased, "$2,500 Simulated Reward (Mock · RELEASED)");

  const acceptBtn = formatAcceptButtonLabel({ hasFundedBounty: true, bountyProvider: "MOCK" });
  assert.match(acceptBtn, /Simulated Mock/i);

  const acceptNotice = formatAcceptNotice({
    bountyPayoutStatus: "PAUSED_PENDING_INTEGRATION",
    bountyProvider: "MOCK",
  });
  assert.match(acceptNotice, /simulated local mock billing/i);

  assert.match(formatComposerBountyLabel(true), /Simulated Mock/i);
  assert.match(
    formatComposerBountyHint({ isAuthenticated: true, canOfferBounty: true, isMockBilling: true }),
    /simulated mock billing/i,
  );
});

test("real STRIPE bounties are never labeled as mock or simulated", () => {
  const stripeFunded = { amountCents: 150_000, status: "FUNDED" as const, provider: "STRIPE" as const };
  const stripeReleased = { amountCents: 500_000, status: "RELEASED" as const, provider: "STRIPE" as const };

  assert.equal(isSimulatedBounty(stripeFunded), false);

  const listLabel = formatBountyListLabel(stripeFunded);
  assert.equal(listLabel, "$1,500 Reward");
  assert.doesNotMatch(listLabel, /mock|simulated|bounty/i);

  const detailFunded = formatBountyDetailLabel(stripeFunded);
  assert.equal(detailFunded, "$1,500 Reward (FUNDED)");
  assert.doesNotMatch(detailFunded, /mock|simulated|bounty/i);

  const detailReleased = formatBountyDetailLabel(stripeReleased);
  assert.equal(detailReleased, "$5,000 Reward (RELEASED)");
  assert.doesNotMatch(detailReleased, /mock|simulated|bounty/i);

  const acceptBtn = formatAcceptButtonLabel({ hasFundedBounty: true, bountyProvider: "STRIPE" });
  assert.equal(acceptBtn, "Accept Solution (Payout Paused)");
  assert.doesNotMatch(acceptBtn, /mock|simulated/i);

  const acceptNotice = formatAcceptNotice({
    bountyPayoutStatus: "PAUSED_PENDING_INTEGRATION",
    bountyProvider: "STRIPE",
  });
  assert.doesNotMatch(acceptNotice, /mock|simulated/i);

  const composerLabel = formatComposerBountyLabel(false);
  assert.doesNotMatch(composerLabel, /mock|simulated/i);
  const composerHint = formatComposerBountyHint({
    isAuthenticated: true,
    canOfferBounty: true,
    isMockBilling: false,
  });
  assert.doesNotMatch(composerHint, /mock|simulated/i);

  // Free user hint still enforces paid Official Account rule without gating privacy
  const freeHint = formatComposerBountyHint({
    isAuthenticated: true,
    canOfferBounty: false,
    isMockBilling: true,
  });
  assert.match(freeHint, /Official Account/i);
  assert.match(freeHint, /private projects remain free/i);
});

test("stale proposal submission banner clears on withdrawal event or status transition", () => {
  assert.equal(
    shouldClearSubmissionBanner({
      currentlyShown: true,
      withdrawnEventReceived: true,
    }),
    true,
  );
  assert.equal(
    shouldClearSubmissionBanner({
      currentlyShown: true,
      previousViewerSolutionStatus: "SUBMITTED",
      nextViewerSolutionStatus: "WITHDRAWN",
    }),
    true,
  );
  assert.equal(
    shouldClearSubmissionBanner({
      currentlyShown: true,
      previousViewerSolutionStatus: "WITHDRAWN",
      nextViewerSolutionStatus: "WITHDRAWN",
    }),
    false,
  );
  assert.equal(
    shouldClearSubmissionBanner({
      currentlyShown: true,
      previousViewerSolutionStatus: "WITHDRAWN",
      nextViewerSolutionStatus: "SUBMITTED",
    }),
    false,
  );
  assert.equal(
    shouldClearSubmissionBanner({
      currentlyShown: false,
      withdrawnEventReceived: true,
    }),
    false,
  );
});

test("QuickAddComposer post-publish helpers build safe paths, clear fields, and block duplicate submits", () => {
  assert.equal(buildPublishedProjectPath("my-private-spec"), "/projects/my-private-spec");
  assert.equal(buildPublishedProjectPath("spec with spaces"), "/projects/spec%20with%20spaces");

  const empty = createEmptyComposerState();
  assert.equal(empty.title, "");
  assert.equal(empty.description, "");
  assert.equal(empty.deliverable, "");
  assert.equal(empty.tagsText, "");
  assert.equal(empty.visibility, "PUBLIC");
  assert.equal(empty.bountyDollars, 0);
  assert.deepEqual(empty.requirements, []);
  assert.equal(empty.newReqTitle, "");

  assert.equal(shouldAllowComposerSubmit({ submitting: false, hasCreatedResult: false }), true);
  assert.equal(shouldAllowComposerSubmit({ submitting: true, hasCreatedResult: false }), false);
  assert.equal(shouldAllowComposerSubmit({ submitting: false, hasCreatedResult: true }), false);
  assert.equal(shouldAllowComposerSubmit({ submitting: true, hasCreatedResult: true }), false);

  assert.equal(shouldAutoNavigateAfterPublish({ slug: "my-spec", checkoutUrl: null }), true);
  assert.equal(
    shouldAutoNavigateAfterPublish({ slug: "my-spec", checkoutUrl: "https://checkout.example/session" }),
    false,
  );
  assert.equal(shouldAutoNavigateAfterPublish({ slug: "   ", checkoutUrl: null }), false);
});

test("pages, API routes, and components wire bounty.provider, withdrawal event, and post-publish UX", () => {
  const explore = read("src/components/ExploreFeed.tsx");
  const detail = read("src/app/projects/[slug]/page.tsx");
  const apiList = read("src/app/api/projects/route.ts");
  const apiDetail = read("src/app/api/projects/[slug]/route.ts");
  const layout = read("src/app/layout.tsx");
  const newPage = read("src/app/projects/new/page.tsx");
  const panel = read("src/components/SolutionsPanel.tsx");
  const proposalForm = read("src/components/SolutionProposalForm.tsx");
  const composer = read("src/components/QuickAddComposer.tsx");

  for (const [name, src] of [
    ["ExploreFeed.tsx", explore],
    ["projects/[slug]/page.tsx", detail],
    ["api/projects/route.ts", apiList],
    ["api/projects/[slug]/route.ts", apiDetail],
  ]) {
    assert.match(src, /provider:\s*true/, `${name} must select bounty.provider`);
  }

  assert.match(explore, /formatBountyListLabel/);
  assert.match(detail, /formatBountyDetailLabel/);
  assert.match(detail, /bountyProvider=\{record\.bounty\?\.provider \?\? null\}/);
  assert.match(detail, /viewerLatestSolutionStatus=\{viewerLatestSolutionStatus\}/);

  assert.match(layout, /isMockBilling=\{config\.billingProvider === "mock"\}/);
  assert.match(newPage, /isMockBilling=\{config\.billingProvider === "mock"\}/);

  assert.match(panel, /SOLUTION_WITHDRAWN_EVENT/);
  assert.match(panel, /window\.dispatchEvent\(new CustomEvent\(SOLUTION_WITHDRAWN_EVENT/);
  assert.match(panel, /formatAcceptButtonLabel/);
  assert.match(panel, /formatAcceptNotice/);

  assert.match(proposalForm, /SOLUTION_WITHDRAWN_EVENT/);
  assert.match(proposalForm, /shouldClearSubmissionBanner/);
  assert.match(proposalForm, /window\.addEventListener\(SOLUTION_WITHDRAWN_EVENT/);
  assert.equal(SOLUTION_WITHDRAWN_EVENT, "requirements:solution-withdrawn");

  // QuickAddComposer post-publish & duplicate-submission guard wiring
  assert.match(composer, /submittingRef\.current/);
  assert.match(composer, /shouldAllowComposerSubmit/);
  assert.match(composer, /resetComposerFields\(\)/);
  assert.match(composer, /buildPublishedProjectPath/);
  assert.match(composer, /router\.push\(projectPath\)/);
  assert.match(composer, /publishedCardRef\.current\?\.focus\(\)/);
  assert.match(composer, /publishedCardRef\.current\?\.scrollIntoView\?\./);
  assert.match(composer, /if \(createdResult\)/);
  assert.match(composer, /href=\{createdResult\.projectPath\}/);
  assert.match(composer, /Open Project →/);
  assert.match(composer, /Create Another Project/);
  // Unsigned CTA must promise draft-save & review, never auto-publish on sign-in
  assert.doesNotMatch(composer, /Sign in with SSO & Publish/);
  assert.match(composer, /Save Draft & Sign in to Review/);
  assert.match(composer, /nothing was published automatically/i);
});
