# Requirements Platform

[![View the GetReqs specification and accepted solution](https://getreqs.io/projects/structured-requirements-board-with-equal-1-account-voting-and-sp-678354/badge.svg)](https://getreqs.io/projects/structured-requirements-board-with-equal-1-account-voting-and-sp-678354)

A self-contained Next.js application for publishing project requirements, voting, proposing solutions against individual criteria and recording acceptance. The same code supports private projects, account preferences, saved filters, watchlist export, moderation and optional membership features. This repository includes all source needed by the application.

## License and release status

The first-party platform is available under the [MIT License](LICENSE). You can run, modify, sell and redistribute it for any purpose. Include the copyright and permission notice in copies or substantial portions. [Third-party software](THIRD_PARTY.md) retains its own terms. The package’s `private` flag prevents accidental npm publication.

**Runtime qualification is deferred.** The instructions below describe the intended setup. A fresh install, database migrations, full test suite, production build and browser workflows still need verification for this revision.

[GetReqs](https://getreqs.io) is the live site powered by this platform. You can also self-host independently.

Once you’ve agreed on requirements, RocketResearch’s [Intention Ally](https://compair.sh) can help you spot where Codex or Claude Code may have strayed from your instructions. Self-hosting requires no connection to either service.

## Try a fresh installation

Use Node 22.18.0 or a compatible newer 22.x, pnpm 11.5.0 and a new disposable PostgreSQL database. The SQL targets PostgreSQL and uses PL/pgSQL. Give the installer its own isolated database and schema. Do not point the examples at shared, existing or production data. The migration lineage and function names here are **fresh-install-only**. Forks with existing data must retain their own migration history and plan an independent transition.

1. Start in a clean checkout without inherited service or provider settings. Supply a fresh isolated database connection through DATABASE_URL and a local-only random AUTH_SECRET via your development environment. Keep both outside Git. Set the following non-secret variables in the same shell.

```sh
export PLATFORM_MODE=self-hosted APP_NAME=Requirements
export APP_URL=http://127.0.0.1:3000 AUTH_URL=http://127.0.0.1:3000
export AUTH_DEV_LOGIN=true REQUIRE_AUTH_TO_BROWSE=true
export BILLING_PROVIDER=disabled LIVE_BILLING_ENABLED=false IMAGE_UPLOADS_ENABLED=false
export NEXT_TELEMETRY_DISABLED=1
pnpm install --frozen-lockfile
pnpm db:generate
pnpm db:deploy
```

2. For this loopback-only demo, run the following in a SQL client connected to the new test database. Development login allows impersonation of an existing email. Keep this mode isolated and never expose it over a network.

```sql
INSERT INTO "User" ("id","email","name","emailVerified","updatedAt") VALUES
  ('fixture-requester','requester@example.invalid','Requester',now(),now()),
  ('fixture-builder','builder@example.invalid','Builder',now(),now());
```

3. Run `pnpm dev` and visit http://127.0.0.1:3000/signin. Use the requester email, create a project, then use a separate session as the builder to submit a solution. Return to the requester to accept it. Stop the development server before building.
4. Run `pnpm test` and `pnpm typecheck` serially. For raw migration and concurrency checks, run `node scripts/qualify-local-postgres.mjs --pg-bin /absolute/postgresql/bin` as a non-root user with a local PostgreSQL toolchain. It creates a separate cluster using Unix sockets. This exercise does not establish Prisma deployment history.
5. Set AUTH_DEV_LOGIN=false. Run `pnpm build` to create standalone output. For a local production-mode rehearsal, copy `public` into `.next/standalone/` and `.next/static` into `.next/standalone/.next/`, then run `HOSTNAME=127.0.0.1 PORT=3000 node .next/standalone/server.js`. To sign in and obtain healthy status in production configure an actual supported identity provider in an authorized environment. No provider credentials are bundled.

## Configure an installation

- Keep PLATFORM_MODE explicit. The historical hosted default uses simulated billing in development. Use self-hosted and BILLING_PROVIDER=disabled for an independent workspace. Live charges, webhooks and payouts are unavailable. Image uploads default off. Keep them off until storage, privacy and recovery are verified.
- Use HTTPS with matching APP_URL and AUTH_URL. Review proxy trust, database privileges and private response caching. Configure AUTH_GOOGLE_ID and AUTH_GOOGLE_SECRET for Google with callback /api/auth/callback/google. See src/lib/config.ts for other SSO providers and readiness checks. Keep credentials in an external secret store. Never use development login with customer data.
- The feed requires sign-in outside anonymous preview. REQUIRE_AUTH_TO_BROWSE also protects public detail pages. Review unrestricted invite links before use. Hosted production defaults to restricted access. REQCORE_ACCESS_MODE=restricted-beta requires Google and an explicit BETA_ALLOWED_EMAILS list. The optional self-enroll-beta mode requires a trusted ingress, separate REQCORE_ORIGIN_KEY and REQCORE_NOTICE_KEY, Google sign-in and enrollment checks. The edge and notification transports are operator responsibilities. A deliberate public mode is separate.
- Customize src/lib/site.ts, APP_NAME, src/app/privacy and src/app/moderation with your operator, contact, retention and reporting terms before opening registration. The generic copy describes application behavior. Review provider-specific disclosures independently. Keep private configuration out of client imports.
- Extend src/lib/entitlements.ts for access decisions, src/lib/feed-query.ts for filtering, src/lib/auth-policy.ts for identity policy and src/lib/moderation-notices.ts for the protected queue integration. Keep route enforcement and UI tests together. For a fork, pin an exact source revision and layer your own branding through explicit files. Preserve license notices.
- Check /api/health, then verify actual sign-in, isolated sessions, invitation revocation, reports, expiry and restore. Health checks alone cannot establish authorization, delivery or data durability.

## Self-enrollment invitation and data changes

Self-enrollment requires the operator to supply and approve their own terms at /terms. Leave REQCORE_APPROVED_BETA_TERMS_VERSION unset until the text and version are approved. Self-enrolled members must reaccept when the version changes. The hosted cohort and ordinary self-hosted modes retain separate admission policies.

In self-enrollment, issue a single-use code with the private project owner form. Send the sign-in path and code privately. The recipient joins with the intended verified Google address and reviews the code in Account before accepting. Codes expire in 72 hours. Access defaults to 14 days after acceptance. Reissuing supersedes a pending code for that project and address. Revoking one invitation does not retract other access rights or saved copies. An AUTH_SECRET change invalidates pending codes. Do not log requests, codes or profile data.

Migration 12 adds pending records and lifecycle protections. Removing a member, changing their email or transferring ownership retires affected grants. Detaching a previously bound recipient retires and redacts the row. Across all modes, direct deletion of a user with dependent work can now fail to prevent accidental data loss. Review the new trigger and applicable retention policy before adoption. The migration does not decide how to dispose of shared work or historical unbound records. Applications need rights to read, insert and delete pending records and to lock pending invitation, user and project rows. PostgreSQL row locking requires UPDATE on at least one column of each locked table. Verify these rights with the application role before opening writes. Expired pending records are cleaned opportunistically during issuance. Arrange separate bounded cleanup if a fixed retention deadline applies.

In an authorized disconnected non-root environment with generated Prisma Client, no ambient app settings or .env files, and the matching local PostgreSQL toolchain, run `node scripts/qualify-invitations.mjs --pg-bin /absolute/postgresql/bin`. This creates its own disposable socket-only test cluster. The production provider and browser still require separate qualification.

### Upgrading recipient identity protection

Apply migration 13 after migration 12 with all writers stopped. Back up and rehearse restoration first. Previous pending codes require reissue. Existing accepted grants keep their normal revocation and expiry checks. Do not roll back to a client that ignores recipient bindings. Require the new binding table, triggers and matching client in the migration and readiness checks. Grant scoped access to read and insert bindings and retire their user reference. Identity administration also needs rights to revoke sessions and enrollment. Keep application SQL clients at READ COMMITTED with UTC timestamps.

A new code binds to an existing account, or to the first account created through self-enrollment for that address. Verification and current enrollment are still required. A failed registration or ambiguous address can require a new code. Account removal, email changes and deletion retire the binding without telling the sender whether an account exists. Only pending invitation metadata persists until cleanup. Never reuse an identity for another person. Email changes require fresh verification, enrollment and login. Drain active requests before identity maintenance. An unbound code targets the first self-enrollment registration. Manual address assignment and imports do not count as registration. Before either operation, stop issuance and retire codes targeting the affected addresses under the same address key, or wait the full 72 hours with issuance paused. Never change emails under live traffic. Review historic unbound rights separately before changing access modes.

Local email resets cover changes recorded in this database. They cannot detect an upstream mailbox reassignment or a changed provider profile between sign-ins. For reported changes, fence the account and revoke provider access and local sessions before re-verification. An interrupted provider link can leave an unlinked account. Verify ownership through a previously established channel, inspect the account, links and dependencies in isolation, and resolve the orphan under a reviewed recovery procedure before reissuing. Never auto-link by matching email alone.

## Optional email approval for another browser

Leave PASSWORDLESS_EMAIL_ENABLED unset to disable this sign-in method. Enabling it requires HTTPS, a strong AUTH_SECRET (at least 32 characters), EMAIL_AUTH_ENABLED=true and an operational transactional mailer. Turn off link tracking and rewriting. Verify that your mail client preserves fragments. Do not log request bodies, cookies or email links.

Only existing verified email/password members with the USER role and no linked provider qualify. Existing membership and removal rules apply. The approval link expires in ten minutes. It opens a review page without changing state. Compare the public label to the initiating tab, approve only a request you started and select Finish sign-in in that same tab. Never forward an approval email. Losing the tab requires a new request. Starting another request in the same browser replaces the temporary cookie.

This is an alternative to a password and depends on the security of the mailbox. It does not provide multi-factor or phishing-resistant authentication. Use SSO instead where required. Disabling the flag stops initiation, approval and redemption. A previously issued session follows normal revocation and expiry rules.

### Optional AI suggestions

Generation is off by default. Leave `AI_SPEC_ASSIST_ENABLED`, `AI_PIXEL_ART_ENABLED` and
`AI_ALLOW_PRIVATE_PROJECTS` unset or false. The hosted release can run without model credentials.
For a local demonstration use the mock provider with synthetic input outside production.

Before enabling either tool, review the processor, contract, permitted inputs, retention, training
policy and budget. A draft's visibility is supplied by the composer. The private-draft check
cannot detect confidential text pasted into a public draft. The processor receives the fields
listed beside each action before publication. Suggestions may contain factual errors, omissions,
unsafe instructions or material you have no right to use. Review every addition and illustration.
Successful generations count even when discarded.

- Select `AI_SPEC_PROVIDER` and `AI_SPEC_MODEL`. Native adapters use their own key (OPENAI_API_KEY,
  ANTHROPIC_API_KEY, GEMINI_API_KEY or AZURE_OPENAI_API_KEY) or a feature-specific AI_SPEC_API_KEY.
  Gemini uses the Gemini Developer API. Anthropic uses its direct API. Vertex AI and Bedrock are
  unsupported. Azure needs AZURE_OPENAI_ENDPOINT and the deployment name as the model.
  Check API version and model compatibility separately for text and image generation. No cloud
  credit coverage or live provider compatibility is implied.
- For art, opt in separately with uploads enabled. Omit the image provider and image overrides to
  use the text adapter for a locally rendered pixel grid, or select AI_IMAGE_PROVIDER and AI_IMAGE_MODEL.
  For openai-compatible endpoints explicitly pair AI_SPEC_BASE_URL with AI_SPEC_API_KEY or
  AI_IMAGE_BASE_URL with AI_IMAGE_API_KEY. Use a vetted HTTPS gateway and identify its operator
  in your notice. Remove legacy AI_BASE_URL. Shared AI_API_KEY and GOOGLE_API_KEY are ignored.
- For a single verified Pro pilot, keep the pixel-grid configuration for covers, set
  `AI_PILOT_EMAIL` and supply a dedicated spending-capped OpenRouter key in
  `AI_AVATAR_API_KEY` on the server. This opts avatar generation into FLUX 3 Klein
  via Black Forest Labs only, one 768px PNG per request with an $0.008 image price ceiling.
  Keep private generation and zero-training claims off. Review provider terms and disclosures
  first. A failed conversion can still cost money. Removing the key restores the existing
  drawing renderer. The fixed 16-color themes share the existing art allowance.
- Pro gating defaults on. AI_SPEC_MONTHLY_LIMIT and AI_PIXEL_ART_MONTHLY_LIMIT default to 12 and 2
  per account per rolling 30 days. AI_SPEC_DAILY_ATTEMPTS and AI_ART_DAILY_ATTEMPTS default to 24
  and 6 per database per rolling 24 hours (1–60, invalid daily caps disable the feature).
  Provider failures count toward daily and abuse limits. An ordinary failed call releases its
  account reservation. A process crash or unavailable database may leave a reservation until expiry.
  These request counts cannot enforce a dollar budget. Set independent provider spending controls
  and verify pricing before enabling. Limit checks require the shared counter and AUTH_SECRET in production.

For a single-account pilot, set AI_PILOT_EMAIL in server secrets to one verified Pro account.
This always disables generation on drafts marked private and forces active Pro checks.
An empty value denies all accounts. Hosted mode on Render also denies all accounts if the
address is missing. Never place the address or model credentials in public client variables.
When using free Gemini, restrict use to non-sensitive examples without personal information.
Prompts and responses may be reviewed and used for training. Check applicable region and age
restrictions before enabling. The text-based pixel grid uses the same text adapter as specs.

### Profile art
Instant 8-bit emblems are drawn locally. AI avatars use the pixel-grid adapter and share
the project art allowance. For each request a user may select a non-personal handle,
display name or bio, edit the preview and confirm that the content is safe to send.
The server requires explicit confirmation bound to the active processor policy before
using the preview text. Changing providers invalidates pending consent. Do not include
personal, sensitive or confidential data. Saved avatars can appear publicly.

### Optional solution discovery

The guided interview, manual comparison and JSON import work without a provider.
Catalog search sends search terms to this server. AI follow-up questions use the configured
spec provider and share its allowance. External discovery is off by default.

To opt in to Google Search, use a server-side Gemini key with billing enabled, set
`AI_DISCOVERY_ENABLED=true` and `AI_DISCOVERY_PROVIDER=gemini-grounding`.
Set `AI_DISCOVERY_MODEL` to a supported model or use the configured Gemini spec model.
The adapter accepts a dedicated `AI_DISCOVERY_API_KEY`, a configured Gemini spec key,
or `GEMINI_API_KEY`. Never put keys in browser settings. Review
[pricing](https://ai.google.dev/gemini-api/docs/pricing) and
[use restrictions](https://ai.google.dev/gemini-api/terms) before enabling.

The defaults are 8 successful searches per account per rolling 30 days
(`AI_DISCOVERY_MONTHLY_LIMIT`) and 12 attempts per deployment per rolling day
(`AI_DISCOVERY_DAILY_ATTEMPTS`). These limit app requests, not provider costs.
A request may run multiple queries. Failed searches release the monthly reservation.
Google Search is unavailable for private projects. Show the answer, sources and Search
suggestions together only to the requester. Do not import these results into the matrix.
