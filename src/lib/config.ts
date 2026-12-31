import { site } from "./site.ts";
import { isBetaTermsApproved } from "./beta-terms.ts";
/**
 * Validated runtime configuration for Requirements.
 * Zero external dependencies so it runs cleanly in both Next.js and Node native tests.
 */

import { parseTrustedProxyMode, type TrustedProxyMode } from "./abuse-controls.ts";
import { avatarContextPolicy, loadAiAssistConfig, processorName } from "./ai/config.ts";
import { discoveryProcessorName, loadAiDiscoveryConfig } from "./ai/discovery-config.ts";

export type PlatformMode = "hosted" | "self-hosted";
export type BillingMode = "disabled" | "mock" | "stripe";
export type ImageStorageBackend = "local" | "r2";
export type SsoProviderId = "google" | "github" | "microsoft-entra-id" | "oidc" | "dev-credentials";

export interface PlatformConfig {
  platformMode: PlatformMode;
  appUrl: string;
  appName: string;
  /** Optional link to the official hosted platform shown in self-hosted mode (never invented). */
  officialHostedUrl: string | null;
  requireAuthToBrowse: boolean;
  allowedEmailDomains: string[];
  /** Shared protected-mode semantics for both beta enrollment paths. */
  restrictedBeta: boolean;
  selfEnrollBeta: boolean;
  /** Server-only, never include in readiness output, page props or error messages. */
  betaAllowedEmails: readonly string[];
  billingProvider: BillingMode;
  /** True when Stripe Pro Membership subscriptions & verified webhooks are configured and opted in. */
  liveBillingEnabled: boolean;
  /** True when hosted Pro Checkout + Customer Portal + Stripe SDK webhook are active. */
  proBillingEnabled: boolean;
  /** Display label for Pro annual membership (Stripe Checkout remains authoritative for final charge/tax). */
  proAnnualPriceLabel: string;
  /** Paid multi-party project rewards / Connect payouts remain gated off until separately authorized. */
  bountyPayoutsEnabled: boolean;
  platformFeeBps: number;
  authDevLogin: boolean;
  /** True when standard email+password registration/login with verified email is enabled. */
  emailAuthEnabled: boolean;
  enabledSsoProviders: SsoProviderId[];
  oidcDisplayName: string;
  /** Local filesystem directory for uploaded project images (kept outside public/). */
  uploadStorageDir: string;
  /** Storage backend for project images: local filesystem (self-hosted) or private Cloudflare R2. */
  imageStorageBackend: ImageStorageBackend;
  /** Feature gate to fail closed (503) when durable persistent storage is unavailable (e.g., Render Free ephemeral disk). */
  imageUploadsEnabled: boolean;
  /** Explicit opt-in allowing public read-only hosted previews without SSO configured (never enables dev login). */
  allowReadOnlyPreview: boolean;
  /** Proxy trust boundary for client IP extraction (`none` | `cloudflare` | `reverse-proxy`). */
  trustedProxyMode: TrustedProxyMode;
  /** Opt-in deploy-configurable AI spec expansion (defaults to false). */
  aiSpecAssistEnabled: boolean;
  /** Opt-in deploy-configurable AI 8-bit pixel-art generation (defaults to false). */
  aiPixelArtEnabled: boolean;
  aiAvatarEnabled?: boolean;
  aiAvatarContextPolicy?: string;
  aiZeroTrainingTerms?: boolean;
  aiDataUseNotice?: { text: string; url?: string; label?: string };
  /** Explicit opt-in allowing AI assist on PRIVATE projects (defaults to false; only enable on zero-training tiers). */
  aiSpecProcessor?: string;
  aiArtProcessor?: string;
  aiAvatarProcessor?: string;
  aiFixedAvatarThemes?: boolean;
  aiAllowPrivateProjects: boolean;
  /** Whether AI assist requires an active Pro or Official membership (defaults to true). */
  aiRequirePro: boolean;
  /** Rolling 30-day per-user cap on AI spec expansions (1-60, default 12). */
  aiSpecMonthlyLimit: number;
  /** Rolling 30-day per-user cap on AI 8-bit pixel-art generations (1-60, default 2). */
  aiPixelArtMonthlyLimit: number;
  /** Opt-in deploy-configurable external existing-solution discovery (defaults to false). */
  aiDiscoveryEnabled: boolean;
  /** Human-readable processor label for external discovery disclosures. */
  aiDiscoveryProcessor?: string;
  /** Whether external discovery is allowed on PRIVATE projects (defaults to false). */
  aiDiscoveryAllowPrivateProjects: boolean;
  /** Rolling 30-day per-user cap on external solution discovery scans (1-60, default 8). */
  aiDiscoveryMonthlyLimit: number;
  /** True when the configured search backend prohibits long-term DB caching (e.g. Brave self-serve). */
  aiDiscoveryTransientOnly: boolean;
  /** Optional deploy-configured external spec alignment companion (e.g. Intention Ally). */
  specAlignmentTool: { name: string; url: string } | null;
}

export function validOriginKey(value?: string): value is string {
  return !!value && /^[A-Za-z0-9_-]{32,128}$/.test(value);
}

function parseBoolean(value: string | undefined, defaultValue: boolean): boolean {
  if (value === undefined || value.trim() === "") return defaultValue;
  const normalized = value.trim().toLowerCase();
  if (normalized === "true" || normalized === "1" || normalized === "yes") return true;
  if (normalized === "false" || normalized === "0" || normalized === "no") return false;
  throw new Error(`Invalid boolean environment value: "${value}"`);
}

function parsePlatformMode(value: string | undefined): PlatformMode {
  const normalized = (value ?? "hosted").trim().toLowerCase();
  if (normalized === "hosted" || normalized === "self-hosted") {
    return normalized;
  }
  throw new Error(`Invalid PLATFORM_MODE "${value}". Expected "hosted" or "self-hosted".`);
}

function parseBillingMode(value: string | undefined, platformMode: PlatformMode): BillingMode {
  if (!value || value.trim() === "") {
    return platformMode === "self-hosted" ? "disabled" : "mock";
  }
  const normalized = value.trim().toLowerCase();
  if (normalized === "disabled" || normalized === "mock" || normalized === "stripe") {
    if (platformMode === "self-hosted" && normalized === "stripe") {
      throw new Error('BILLING_PROVIDER="stripe" is only supported when PLATFORM_MODE="hosted".');
    }
    return normalized;
  }
  throw new Error(`Invalid BILLING_PROVIDER "${value}". Expected "disabled", "mock", or "stripe".`);
}

function parseFeeBps(value: string | undefined): number {
  if (!value || value.trim() === "") return 500;
  const parsed = Number.parseInt(value.trim(), 10);
  if (!Number.isFinite(parsed) || parsed < 0 || parsed > 5000) {
    throw new Error(`Invalid PLATFORM_FEE_BPS "${value}". Must be an integer between 0 and 5000.`);
  }
  return parsed;
}

function parseEmailDomains(value: string | undefined): string[] {
  if (!value || value.trim() === "") return [];
  return value
    .split(",")
    .map((d) => d.trim().toLowerCase().replace(/^@/, ""))
    .filter((d) => d.length > 0);
}

function parseBetaEmails(raw: string | undefined): string[] {
  // A malformed list denies everyone. Never accept a wildcard or a domain as a member.
  const emails = (raw ?? "").split(",").map((part) => part.trim().toLowerCase());
  for (const email of emails) {
    const [local, domain, extra] = email.split("@");
    if (email.length > 254 || extra !== undefined || !local || !domain || local.length > 64 ||
        !/^[a-z0-9_+%-]+(?:\.[a-z0-9_+%-]+)*$/.test(local) ||
        !domain.includes(".") || domain.split(".").some((label) =>
          !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label))) return [];
  }
  return [...new Set(emails)];
}

function parseValidatedRenderPreviewUrl(rawUrl: string): string {
  const cleaned = rawUrl.trim().replace(/\/+$/, "");
  let parsed: URL;
  try {
    parsed = new URL(cleaned);
  } catch {
    throw new Error(`Invalid RENDER_EXTERNAL_URL "${rawUrl}". Expected a valid https://*.onrender.com URL.`);
  }
  if (parsed.protocol !== "https:" || !parsed.hostname.toLowerCase().endsWith(".onrender.com")) {
    throw new Error(
      `Invalid RENDER_EXTERNAL_URL "${rawUrl}". Render preview origin fallback requires an https://*.onrender.com URL.`,
    );
  }
  return parsed.origin;
}

function parseAppUrl(
  value: string | undefined,
  options?: { allowRenderPreviewFallback?: boolean; renderExternalUrl?: string },
): string {
  if (value && value.trim().length > 0) {
    const raw = value.trim().replace(/\/+$/, "");
    let parsed: URL;
    try {
      parsed = new URL(raw);
    } catch {
      throw new Error(`Invalid APP_URL "${value}". Expected a valid http:// or https:// URL.`);
    }
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      throw new Error(`Invalid APP_URL "${value}". Protocol must be http: or https:.`);
    }
    if (parsed.username || parsed.password || parsed.pathname !== "/" || parsed.search || parsed.hash) {
      throw new Error("APP_URL must be an origin without credentials, path, query, or fragment.");
    }
    return parsed.origin;
  }

  if (options?.allowRenderPreviewFallback && options.renderExternalUrl && options.renderExternalUrl.trim().length > 0) {
    return parseValidatedRenderPreviewUrl(options.renderExternalUrl);
  }

  return "http://localhost:3000";
}

export interface ConfigReadinessResult {
  ready: boolean;
  warnings: string[];
  errors: string[];
}

function hasAnyNonEmpty(env: Record<string, string | undefined>, ...keys: string[]): boolean {
  return keys.some((k) => {
    const v = env[k];
    return typeof v === "string" && v.trim().length > 0;
  });
}

function isValidHttpUrl(value: string): boolean {
  try {
    const parsed = new URL(value.trim());
    return parsed.protocol === "http:" || parsed.protocol === "https:";
  } catch {
    return false;
  }
}

const SSO_REQUIRED_ENV_VARS: ReadonlyArray<{ name: string; keys: readonly string[] }> = [
  { name: "Google SSO", keys: ["AUTH_GOOGLE_ID", "AUTH_GOOGLE_SECRET"] },
  { name: "GitHub SSO", keys: ["AUTH_GITHUB_ID", "AUTH_GITHUB_SECRET"] },
  {
    name: "Microsoft Entra ID SSO",
    keys: [
      "AUTH_MICROSOFT_ENTRA_ID_ID",
      "AUTH_MICROSOFT_ENTRA_ID_SECRET",
      "AUTH_MICROSOFT_ENTRA_ID_ISSUER",
    ],
  },
  {
    name: "Enterprise OIDC SSO",
    keys: ["AUTH_OIDC_ISSUER", "AUTH_OIDC_CLIENT_ID", "AUTH_OIDC_CLIENT_SECRET"],
  },
];

function hasR2Credentials(env: Record<string, string | undefined>): boolean {
  return (
    hasNonEmpty(env, "R2_BUCKET", "R2_ACCESS_KEY_ID", "R2_SECRET_ACCESS_KEY") &&
    (hasNonEmpty(env, "R2_ENDPOINT_URL") || hasNonEmpty(env, "R2_ACCOUNT_ID"))
  );
}

function hasTransactionalMailer(env: Record<string, string | undefined>): boolean {
  const hasSmtp = hasNonEmpty(env, "EMAIL_HOST", "EMAIL_USER", "EMAIL_PW");
  const hasResend = hasNonEmpty(env, "RESEND_API_KEY", "EMAIL_FROM");
  return hasSmtp || hasResend;
}

function parseImageStorageBackend(
  value: string | undefined,
  env: Record<string, string | undefined>,
): ImageStorageBackend {
  if (!value || value.trim() === "") {
    return hasR2Credentials(env) ? "r2" : "local";
  }
  const normalized = value.trim().toLowerCase();
  if (normalized === "local" || normalized === "r2") {
    return normalized;
  }
  throw new Error(`Invalid IMAGE_STORAGE_BACKEND "${value}". Expected "local" or "r2".`);
}

/**
 * Checks deployment readiness (without leaking secret values).
 * Useful for startup diagnostics, /api/health, self-hosting verification, and offline tests.
 */
export function validateRuntimeReadiness(
  config: PlatformConfig,
  env: Record<string, string | undefined> = process.env,
): ConfigReadinessResult {
  const errors: string[] = [];
  const warnings: string[] = [];
  const isProd = env.NODE_ENV === "production";

  if ((config.restrictedBeta || (isProd && config.platformMode === "hosted")) &&
      parseBoolean(env.IMAGE_UPLOADS_ENABLED, false)) {
    if (config.imageStorageBackend !== "r2" || !hasR2Credentials(env)) {
      errors.push(
        "Hosted production and restricted beta require IMAGE_STORAGE_BACKEND=r2 with R2_BUCKET, R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY, and R2_ENDPOINT_URL/R2_ACCOUNT_ID when IMAGE_UPLOADS_ENABLED=true.",
      );
    }
  }
  if (config.imageStorageBackend === "r2" && parseBoolean(env.IMAGE_UPLOADS_ENABLED, false) && !hasR2Credentials(env)) {
    errors.push(
      "IMAGE_STORAGE_BACKEND=r2 requires R2_BUCKET, R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY, and R2_ENDPOINT_URL or R2_ACCOUNT_ID.",
    );
  }
  if (config.restrictedBeta) {
    if (config.selfEnrollBeta && (env.AUTH_SECRET?.trim().length ?? 0) < 32) {
      errors.push("Self-enrollment requires an application secret of at least 32 characters.");
    }
    if (config.selfEnrollBeta && !isBetaTermsApproved(env)) {
      errors.push("Self-enrollment requires explicit approval of the current beta terms version.");
    }
    if (config.selfEnrollBeta && isProd && !validOriginKey(env.REQCORE_ORIGIN_KEY)) {
      errors.push("Self-enrollment requires a dedicated origin verification key.");
    }
    if (config.selfEnrollBeta && isProd && (!validOriginKey(env.REQCORE_NOTICE_KEY) ||
        env.REQCORE_NOTICE_KEY === env.REQCORE_ORIGIN_KEY || env.REQCORE_NOTICE_KEY === env.AUTH_SECRET ||
        env.REQCORE_ORIGIN_KEY === env.AUTH_SECRET)) {
      errors.push("Self-enrollment requires separate origin, notification and authentication keys.");
    }
    if (!config.selfEnrollBeta && !config.betaAllowedEmails.length) errors.push("Restricted beta requires a valid BETA_ALLOWED_EMAILS list.");
    if (config.enabledSsoProviders.length === 0 && !config.emailAuthEnabled) {
      errors.push("Restricted beta requires at least one sign-in method (Google, GitHub, or verified email auth).");
    }
    const rawBilling = env.BILLING_PROVIDER?.trim().toLowerCase();
    if (rawBilling && rawBilling !== "disabled" && rawBilling !== "stripe") {
      errors.push("Restricted beta requires disabled or stripe billing (mock billing is not allowed).");
    }
  }
  if (config.allowReadOnlyPreview && (config.restrictedBeta || config.enabledSsoProviders.length || config.emailAuthEnabled)) {
    errors.push("Read-only preview cannot be combined with restricted beta or interactive sign-in.");
  }
  if (parseBoolean(env.EMAIL_AUTH_ENABLED, false) && !config.allowReadOnlyPreview && !hasTransactionalMailer(env)) {
    errors.push(
      "EMAIL_AUTH_ENABLED=true requires transactional email credentials (EMAIL_HOST + EMAIL_USER + EMAIL_PW, or RESEND_API_KEY + EMAIL_FROM).",
    );
  }

  if (isProd && !hasNonEmpty(env, "AUTH_SECRET")) {
    errors.push("AUTH_SECRET must be set in production.");
  }

  const dbUrl = env.DATABASE_URL?.trim();
  if (isProd && !dbUrl) {
    errors.push("DATABASE_URL must be set in production.");
  } else if (dbUrl && !/^postgres(ql)?:\/\//i.test(dbUrl)) {
    errors.push("DATABASE_URL must use a postgresql:// or postgres:// connection string.");
  }

  // Detect partially configured SSO providers so operators get immediate, actionable feedback.
  for (const provider of SSO_REQUIRED_ENV_VARS) {
    if (hasAnyNonEmpty(env, ...provider.keys) && !hasNonEmpty(env, ...provider.keys)) {
      const missing = provider.keys.filter((k) => !hasNonEmpty(env, k));
      errors.push(`${provider.name} is partially configured; missing: ${missing.join(", ")}.`);
    }
  }

  const oidcIssuer = env.AUTH_OIDC_ISSUER?.trim();
  if (oidcIssuer && !isValidHttpUrl(oidcIssuer)) {
    errors.push("AUTH_OIDC_ISSUER must be a valid http:// or https:// URL.");
  }

  const parsedAppOrigin = new URL(config.appUrl);
  const isLoopbackAppUrl =
    parsedAppOrigin.hostname === "localhost" ||
    parsedAppOrigin.hostname === "127.0.0.1" ||
    parsedAppOrigin.hostname === "::1";
  if (isProd && !isLoopbackAppUrl && parsedAppOrigin.protocol !== "https:") {
    errors.push("Production APP_URL must use HTTPS outside loopback.");
  }
  const isRenderRuntime = Boolean(env.RENDER?.trim() || env.RENDER_EXTERNAL_URL?.trim());
  if (isProd && isRenderRuntime && isLoopbackAppUrl) {
    errors.push(
      "APP_URL resolves to a loopback host on Render; set APP_URL to the canonical https://<service>.onrender.com origin (or leave APP_URL unset so RENDER_EXTERNAL_URL is used).",
    );
  }

  // Detect APP_URL vs AUTH_URL origin mismatch (breaks sessionStorage drafts & cookies across sign-in)
  const rawAuthUrl = env.AUTH_URL?.trim();
  if (isProd && config.platformMode === "hosted" && config.enabledSsoProviders.length) {
    if (isLoopbackAppUrl || !rawAuthUrl || ![parsedAppOrigin.origin, parsedAppOrigin.origin + "/"].includes(rawAuthUrl)) {
      errors.push("Hosted sign-in requires matching canonical HTTPS APP_URL and AUTH_URL origins.");
    }
  }
  if (rawAuthUrl) {
    if (!isValidHttpUrl(rawAuthUrl)) {
      errors.push("AUTH_URL must be a valid http:// or https:// URL.");
    } else if (new URL(rawAuthUrl).origin !== parsedAppOrigin.origin) {
      errors.push(
        `APP_URL (${parsedAppOrigin.origin}) and AUTH_URL (${new URL(rawAuthUrl).origin}) origins must match to prevent cross-origin sign-in draft loss.`,
      );
    }
  }

  // Detect Render production SSO missing AUTH_URL / AUTH_TRUST_HOST (causes UntrustedHost 500s)
  if (
    isProd &&
    isRenderRuntime &&
    config.enabledSsoProviders.length > 0 &&
    !rawAuthUrl &&
    !parseBoolean(env.AUTH_TRUST_HOST, false)
  ) {
    errors.push(
      "Enabling SSO on Render requires setting AUTH_URL to the canonical https://<service>.onrender.com origin (matching APP_URL) or explicitly enabling AUTH_TRUST_HOST=true on that canonical host to prevent UntrustedHost errors.",
    );
  }

  if (isProd && env.AUTH_DEV_LOGIN && parseBoolean(env.AUTH_DEV_LOGIN, false)) {
    warnings.push("AUTH_DEV_LOGIN was set in production and forcibly disabled by runtime config.");
  }

  if (config.allowReadOnlyPreview) {
    const rawLiveBilling = env.LIVE_BILLING_ENABLED ? parseBoolean(env.LIVE_BILLING_ENABLED, false) : false;
    if (!isProd) {
      errors.push('ALLOW_READ_ONLY_PREVIEW=true is only supported when NODE_ENV="production".');
    }
    if (config.billingProvider !== "disabled" || rawLiveBilling) {
      errors.push(
        'ALLOW_READ_ONLY_PREVIEW=true requires BILLING_PROVIDER="disabled" and LIVE_BILLING_ENABLED=false.',
      );
    }
    if (config.imageUploadsEnabled) {
      errors.push("ALLOW_READ_ONLY_PREVIEW=true requires IMAGE_UPLOADS_ENABLED=false.");
    }
  }

  const rawLiveBilling = parseBoolean(env.LIVE_BILLING_ENABLED, false);
  if (rawLiveBilling && config.billingProvider !== "stripe") {
    errors.push('LIVE_BILLING_ENABLED=true requires BILLING_PROVIDER="stripe".');
  }

  if (config.billingProvider === "stripe" || env.BILLING_PROVIDER?.trim().toLowerCase() === "stripe") {
    if (!hasNonEmpty(env, "STRIPE_SECRET_KEY")) {
      errors.push('STRIPE_SECRET_KEY is required when BILLING_PROVIDER="stripe".');
    } else if (
      !env.STRIPE_SECRET_KEY!.trim().startsWith("sk_") &&
      !env.STRIPE_SECRET_KEY!.trim().startsWith("rk_")
    ) {
      errors.push("STRIPE_SECRET_KEY must be a Stripe secret or restricted key (sk_... or rk_...), not a publishable key.");
    }
    if (!hasNonEmpty(env, "STRIPE_WEBHOOK_SECRET")) {
      errors.push('STRIPE_WEBHOOK_SECRET is required when BILLING_PROVIDER="stripe".');
    }
    if (!hasNonEmpty(env, "STRIPE_PRO_PRICE_ID") && !hasNonEmpty(env, "STRIPE_OFFICIAL_PRICE_ID")) {
      errors.push('STRIPE_PRO_PRICE_ID is required when BILLING_PROVIDER="stripe".');
    }
    if (!rawLiveBilling) {
      warnings.push("BILLING_PROVIDER=stripe is configured in standby with LIVE_BILLING_ENABLED=false.");
    }
  }

  if (config.enabledSsoProviders.length === 0 && !config.emailAuthEnabled) {
    if (isProd) {
      if (config.allowReadOnlyPreview && !config.requireAuthToBrowse) {
        warnings.push(
          "Running in read-only hosted preview mode (ALLOW_READ_ONLY_PREVIEW=true): sign-in and write endpoints remain closed until an external SSO provider is configured.",
        );
      } else {
        errors.push(
          "At least one SSO provider (Google, GitHub, Microsoft Entra ID, Enterprise OIDC) or verified Email Auth must be configured in production.",
        );
      }
    } else {
      warnings.push("No SSO or local dev auth providers are currently configured.");
    }
  }

  if (!config.imageUploadsEnabled) {
    warnings.push(
      "Project image uploads are disabled (IMAGE_UPLOADS_ENABLED=false).",
    );
  }

  if (isProd && isRenderRuntime && config.imageUploadsEnabled && config.uploadStorageDir === ".local-uploads") {
    warnings.push(
      "IMAGE_UPLOADS_ENABLED=true on Render with default relative UPLOAD_STORAGE_DIR; on Render Free ephemeral containers, uploaded files vanish on restart/spin-down. Set IMAGE_UPLOADS_ENABLED=false unless a persistent disk or object store is attached.",
    );
  }

  if (config.platformMode === "self-hosted" && config.billingProvider !== "disabled") {
    warnings.push(
      'PLATFORM_MODE="self-hosted" disables paid billing regardless of BILLING_PROVIDER; set BILLING_PROVIDER="disabled".',
    );
  }

  if (isProd && config.billingProvider === "mock" && config.platformMode === "hosted") {
    warnings.push('Hosted production is running with BILLING_PROVIDER="mock".');
  }

  return {
    ready: errors.length === 0,
    warnings,
    errors,
  };
}

function hasNonEmpty(env: Record<string, string | undefined>, ...keys: string[]): boolean {
  return keys.every((k) => {
    const v = env[k];
    return typeof v === "string" && v.trim().length > 0;
  });
}

function parseSpecAlignmentTool(
  env: Record<string, string | undefined>,
): { name: string; url: string } | null {
  const rawUrl = env.SPEC_ALIGNMENT_TOOL_URL?.trim();
  if (!rawUrl) return null;
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return null;
  }
  if (parsed.protocol !== "https:" || parsed.username || parsed.password) {
    return null;
  }
  const rawName = env.SPEC_ALIGNMENT_TOOL_NAME?.trim();
  const defaultName =
    parsed.hostname === "compair.sh" || parsed.hostname.endsWith(".compair.sh")
      ? "Intention Ally"
      : "Alignment Tool";
  const name = (rawName || defaultName).slice(0, 40);
  return { name, url: parsed.href };
}

export function loadConfig(env: Record<string, string | undefined> = process.env): PlatformConfig {
  const platformMode = parsePlatformMode(env.PLATFORM_MODE);
  const requestedBilling = parseBillingMode(env.BILLING_PROVIDER, platformMode);
  const platformFeeBps = parseFeeBps(env.PLATFORM_FEE_BPS);
  const isProd = env.NODE_ENV === "production";
  const allowReadOnlyPreview = parseBoolean(env.ALLOW_READ_ONLY_PREVIEW, false);
  const mode = env.REQCORE_ACCESS_MODE?.trim().toLowerCase();
  const selfEnrollBeta = mode === "self-enroll-beta";
  if (selfEnrollBeta && (env.BETA_ALLOWED_EMAILS?.trim() || env.ALLOWED_EMAIL_DOMAINS?.trim() || platformMode !== "hosted")) {
    throw new Error("Self-enrollment requires a separate hosted beta without email lists or domain filters.");
  }
  if (mode && !selfEnrollBeta && mode !== "restricted-beta" && mode !== "public") {
    throw new Error("Invalid REQCORE_ACCESS_MODE. Choose restricted-beta, self-enroll-beta or public.");
  }
  if (mode === "public" && env.BETA_ALLOWED_EMAILS?.trim()) {
    throw new Error("Remove BETA_ALLOWED_EMAILS before selecting public access.");
  }

  const enabledSsoProviders: SsoProviderId[] = [];
  if (hasNonEmpty(env, "AUTH_GOOGLE_ID", "AUTH_GOOGLE_SECRET")) {
    enabledSsoProviders.push("google");
  }
  if (hasNonEmpty(env, "AUTH_GITHUB_ID", "AUTH_GITHUB_SECRET")) {
    enabledSsoProviders.push("github");
  }
  if (
    hasNonEmpty(
      env,
      "AUTH_MICROSOFT_ENTRA_ID_ID",
      "AUTH_MICROSOFT_ENTRA_ID_SECRET",
      "AUTH_MICROSOFT_ENTRA_ID_ISSUER",
    )
  ) {
    enabledSsoProviders.push("microsoft-entra-id");
  }
  if (hasNonEmpty(env, "AUTH_OIDC_ISSUER", "AUTH_OIDC_CLIENT_ID", "AUTH_OIDC_CLIENT_SECRET")) {
    enabledSsoProviders.push("oidc");
  }
  // Existing anonymous read-only previews and self-hosted instances retain their own gates.
  // Opening hosted production to the public requires an explicit choice.
  const restrictedBeta = selfEnrollBeta || mode === "restricted-beta" || (!mode && (
    env.BETA_ALLOWED_EMAILS !== undefined ||
    (isProd && platformMode === "hosted" && (!allowReadOnlyPreview || enabledSsoProviders.length > 0))
  ));
  const authDevLogin = !restrictedBeta && !allowReadOnlyPreview && !isProd && parseBoolean(env.AUTH_DEV_LOGIN, false);
  if (authDevLogin) {
    enabledSsoProviders.push("dev-credentials");
  }

  const rawOfficialUrl = env.OFFICIAL_HOSTED_URL?.trim();
  const officialHostedUrl =
    rawOfficialUrl && rawOfficialUrl.length > 0 ? parseAppUrl(rawOfficialUrl) : null;

  const rawUploadDir = env.UPLOAD_STORAGE_DIR?.trim();
  const uploadStorageDir =
    rawUploadDir && rawUploadDir.length > 0 ? rawUploadDir : ".local-uploads";
  const imageStorageBackend = parseImageStorageBackend(env.IMAGE_STORAGE_BACKEND, env);

  const effectiveBillingProvider: BillingMode = restrictedBeta
    ? (requestedBilling === "stripe" ? "stripe" : "disabled")
    : requestedBilling;
  const stripeProReady =
    platformMode === "hosted" &&
    !allowReadOnlyPreview &&
    effectiveBillingProvider === "stripe" &&
    parseBoolean(env.LIVE_BILLING_ENABLED, false) &&
    hasNonEmpty(env, "STRIPE_SECRET_KEY", "STRIPE_WEBHOOK_SECRET", "STRIPE_PRO_PRICE_ID") &&
    !env.STRIPE_SECRET_KEY!.trim().startsWith("pk_");
  const liveBillingEnabled = stripeProReady;
  const proBillingEnabled = stripeProReady;
  const proAnnualPriceLabel = (env.PRO_ANNUAL_PRICE_LABEL ?? "$10/year").trim() || "$10/year";
  const bountyPayoutsEnabled = false;

  const requestedUploads = parseBoolean(env.IMAGE_UPLOADS_ENABLED, false);
  const hostedRequiresR2 = restrictedBeta || (isProd && platformMode === "hosted");
  const imageUploadsEnabled =
    !allowReadOnlyPreview &&
    requestedUploads &&
    (hostedRequiresR2 ? imageStorageBackend === "r2" && hasR2Credentials(env) : true);

  const emailAuthEnabled =
    !allowReadOnlyPreview &&
    parseBoolean(env.EMAIL_AUTH_ENABLED, false) &&
    hasTransactionalMailer(env);

  const trustedProxyMode = parseTrustedProxyMode(env.TRUSTED_PROXY_MODE);
  const aiAssist = loadAiAssistConfig(env, { allowReadOnlyPreview });
  const aiDiscovery = loadAiDiscoveryConfig(env, { allowReadOnlyPreview, aiConfig: aiAssist });

  const isRenderRuntime = Boolean(env.RENDER?.trim() || env.RENDER_SERVICE_ID?.trim());
  const allowRenderPreviewFallback = allowReadOnlyPreview && isRenderRuntime;

  return {
    platformMode,
    appUrl: parseAppUrl(env.APP_URL, {
      allowRenderPreviewFallback,
      renderExternalUrl: env.RENDER_EXTERNAL_URL,
    }),
    appName: (env.APP_NAME ?? site.name).trim() || site.name,
    officialHostedUrl,
    restrictedBeta,
    selfEnrollBeta,
    betaAllowedEmails: restrictedBeta ? parseBetaEmails(env.BETA_ALLOWED_EMAILS) : [],
    requireAuthToBrowse: (restrictedBeta && !selfEnrollBeta) || parseBoolean(env.REQUIRE_AUTH_TO_BROWSE, false),
    allowedEmailDomains: parseEmailDomains(env.ALLOWED_EMAIL_DOMAINS),
    billingProvider: effectiveBillingProvider,
    liveBillingEnabled,
    proBillingEnabled,
    proAnnualPriceLabel,
    bountyPayoutsEnabled,
    platformFeeBps,
    authDevLogin,
    emailAuthEnabled,
    enabledSsoProviders: restrictedBeta
      ? enabledSsoProviders.filter((id) => id === "google" || id === "github")
      : enabledSsoProviders,
    oidcDisplayName: (env.AUTH_OIDC_NAME ?? "Workplace SSO").trim() || "Workplace SSO",
    uploadStorageDir,
    imageStorageBackend,
    imageUploadsEnabled,
    allowReadOnlyPreview,
    trustedProxyMode,
    aiSpecAssistEnabled: aiAssist.specAssistEnabled,
    aiPixelArtEnabled: aiAssist.pixelArtEnabled && imageUploadsEnabled,
    aiAvatarProcessor: aiAssist.avatarApiKey ? "OpenRouter and Black Forest Labs" : undefined,
    aiFixedAvatarThemes: Boolean(aiAssist.avatarApiKey),
    aiAvatarEnabled: aiAssist.pixelArtEnabled && imageUploadsEnabled && aiAssist.avatarApiKey !== null &&
      (aiAssist.imageProvider === "pixel-grid" || aiAssist.imageProvider === "mock"),
    aiAvatarContextPolicy: imageUploadsEnabled ? avatarContextPolicy(aiAssist) : undefined,
    aiZeroTrainingTerms: aiAssist.zeroTrainingTerms,
    aiDataUseNotice: aiAssist.zeroTrainingTerms
      ? {
          text: "This deployment is configured to use commercial API terms under which prompts and responses are not used to train foundation models. Still keep credentials and sensitive personal data out of drafts.",
        }
      : ((aiAssist.specAssistEnabled && aiAssist.specProvider === "gemini") ||
          (aiAssist.pixelArtEnabled && imageUploadsEnabled &&
            (aiAssist.imageProvider === "pixel-grid" ? aiAssist.specProvider : aiAssist.imageProvider) === "gemini"))
        ? {
            text: "Google may have human reviewers inspect prompts and responses and use them for model training on its free tier. Do not include personal, confidential or sensitive information.",
            url: "https://ai.google.dev/gemini-api/docs/terms#data-use-unpaid",
            label: "Google’s data use terms",
          }
        : undefined,
    aiSpecProcessor: aiAssist.specAssistEnabled ? processorName(aiAssist.specProvider) : undefined,
    aiArtProcessor: aiAssist.pixelArtEnabled && imageUploadsEnabled
      ? processorName(aiAssist.imageProvider === "pixel-grid" ? aiAssist.specProvider : aiAssist.imageProvider) : undefined,
    aiAllowPrivateProjects: aiAssist.allowPrivateProjects,
    aiRequirePro: aiAssist.requirePro,
    aiSpecMonthlyLimit: aiAssist.specMonthlyLimit,
    aiPixelArtMonthlyLimit: aiAssist.pixelArtMonthlyLimit,
    aiDiscoveryEnabled: aiDiscovery.enabled,
    aiDiscoveryProcessor: aiDiscovery.enabled
      ? discoveryProcessorName(aiDiscovery.provider, aiAssist)
      : undefined,
    aiDiscoveryAllowPrivateProjects: aiDiscovery.allowPrivateProjects,
    aiDiscoveryMonthlyLimit: aiDiscovery.monthlyLimit,
    aiDiscoveryTransientOnly: aiDiscovery.transientOnly,
    specAlignmentTool: parseSpecAlignmentTool(env),
  };
}

let cachedConfig: PlatformConfig | null = null;

export function getConfig(): PlatformConfig {
  if (!cachedConfig) {
    cachedConfig = loadConfig(process.env);
  }
  return cachedConfig;
}
