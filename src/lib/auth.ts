/**
 * Auth.js v5 configuration for Requirements.
 *
 * - Dynamically registers ONLY SSO providers whose env vars are populated.
 * - Supports Google, GitHub, Microsoft Entra ID, generic Enterprise OIDC
 *   (self-hosted workplaces), and optional local dev login (AUTH_DEV_LOGIN=true).
 * - Uses revocable database sessions by default; switches to JWT only when
 *   local dev Credentials login is enabled (Auth.js v5 requirement).
 * - Enforces ALLOWED_EMAIL_DOMAINS and verified OAuth email checks via auth-policy.ts.
 * - No live OAuth credentials are configured or hardcoded here.
 */

import { acceptedBetaRules, betaEnrollmentVersion, betaState } from "./beta-access.ts";
import { assignUsernameIfMissing } from "./username-assignment.ts";
import NextAuth, { AuthError } from "next-auth";
import { registerInviteRecipient, registerProviderUser } from "./invitation-identity.ts";
import { PrismaAdapter } from "@auth/prisma-adapter";
import Google from "next-auth/providers/google";
import GitHub from "next-auth/providers/github";
import MicrosoftEntraID from "next-auth/providers/microsoft-entra-id";
import Credentials from "next-auth/providers/credentials";
import type { Provider } from "next-auth/providers";
import type { Adapter } from "next-auth/adapters";
import {
  GOOGLE_AUTH_CHECKS,
  GOOGLE_MINIMAL_AUTH_PARAMS,
  evaluateSignInPolicy,
  getVerifiedGoogleEmail,
  newBetaSessionToken,
  sessionMatchesAccessMode,
  resolveSessionStrategy,
  sanitizeLinkedAccountForStorage,
  toPublicSession,
} from "./auth-policy.ts";
import { getConfig, type SsoProviderId } from "./config.ts";
import { db } from "./db.ts";
import {
  getEffectiveAccountTier,
  hasValidActiveSubscription,
  isAdmittedAccount,
  isEmailAllowedForInstance,
  type EntitlementUser,
} from "./entitlements.ts";

function buildProviders(): Provider[] {
  const config = getConfig();
  const providers: Provider[] = [];

  if (config.enabledSsoProviders.includes("google")) {
    providers.push(
      Google({
        clientId: process.env.AUTH_GOOGLE_ID!,
        clientSecret: process.env.AUTH_GOOGLE_SECRET!,
        checks: [...GOOGLE_AUTH_CHECKS],
        authorization: {
          params: {
            ...GOOGLE_MINIMAL_AUTH_PARAMS,
          },
        },
      }),
    );
  }

  if (config.enabledSsoProviders.includes("github")) {
    providers.push(
      GitHub({
        clientId: process.env.AUTH_GITHUB_ID!,
        clientSecret: process.env.AUTH_GITHUB_SECRET!,
      }),
    );
  }

  if (config.enabledSsoProviders.includes("microsoft-entra-id")) {
    providers.push(
      MicrosoftEntraID({
        clientId: process.env.AUTH_MICROSOFT_ENTRA_ID_ID!,
        clientSecret: process.env.AUTH_MICROSOFT_ENTRA_ID_SECRET!,
        issuer: process.env.AUTH_MICROSOFT_ENTRA_ID_ISSUER!,
      }),
    );
  }

  if (config.enabledSsoProviders.includes("oidc")) {
    providers.push({
      id: "oidc",
      name: config.oidcDisplayName,
      type: "oidc",
      issuer: process.env.AUTH_OIDC_ISSUER!,
      clientId: process.env.AUTH_OIDC_CLIENT_ID!,
      clientSecret: process.env.AUTH_OIDC_CLIENT_SECRET!,
    });
  }

  // Local development convenience login (never registered in NODE_ENV=production)
  if (config.authDevLogin) {
    providers.push(
      Credentials({
        id: "dev-credentials",
        name: "Local Dev Account",
        credentials: {
          email: { label: "Email", type: "email" },
        },
        async authorize(credentials) {
          const email = typeof credentials?.email === "string" ? credentials.email.trim().toLowerCase() : "";
          if (process.env.REQCORE_LOCAL_EXAMPLES === "1") {
            if (config.appUrl !== "http://localhost:3000" ||
                (email !== "fixture-requester" && email !== "fixture-builder")) return null;
            return db.user.findUnique({ where: { id: email } });
          }
          if (!email || !isEmailAllowedForInstance(email, config)) return null;
          const user = await db.user.findUnique({ where: { email } });
          return user;
        },
      }),
    );
  }

  return providers;
}

const bootConfig = getConfig();
const sessionStrategy = resolveSessionStrategy(bootConfig);

const basePrismaAdapter = PrismaAdapter(db);
const tokenMinimizingAdapter: Adapter = {
  ...basePrismaAdapter,
  async createUser(user) {
    if (!getConfig().selfEnrollBeta) return registerProviderUser(db, user);
    return registerInviteRecipient(db, user);
  },
  async getSessionAndUser(sessionToken) {
    const config = getConfig();
    if (!sessionMatchesAccessMode(sessionToken, config)) return null;
    const version = betaEnrollmentVersion(config);
    if (config.restrictedBeta && !version) return null;
    const record = await basePrismaAdapter.getSessionAndUser!(sessionToken);
    if (!record || !isAdmittedAccount(record.user, config)) return null;
    if (config.restrictedBeta && version && (await betaState(db, record.user.id, version)).removed) return null;
    return record;
  },
  async linkAccount(account) {
    const minimized = sanitizeLinkedAccountForStorage(account);
    await db.account.create({ data: minimized });
  },
};

const { handlers, auth, signIn: authSignIn, signOut } = NextAuth({
  basePath: "/api/auth",
  adapter: tokenMinimizingAdapter,
  debug: false,
  logger: {
    error(error) {
      // OAuth errors can contain provider responses, callback parameters, or tokens.
      console.error("[auth][error]", error instanceof AuthError ? error.type : "UnexpectedError");
    },
  },
  session: {
    strategy: sessionStrategy,
    ...(bootConfig.restrictedBeta ? { generateSessionToken: newBetaSessionToken } : {}),
  },
  pages: {
    signIn: "/signin",
  },
  providers: bootConfig.allowReadOnlyPreview ? [] : buildProviders(),
  events: {
    async signIn({ user, account, profile }) {
      // Ensure verified Google and GitHub accounts have emailVerified persisted in Postgres
      // so community voting (`canVoteOnProject`) and beta enrollment work immediately.
      const verifiedEmail =
        account?.provider === "google"
          ? getVerifiedGoogleEmail(profile, user.email)
          : account?.provider === "github" && typeof user.email === "string" && user.email.trim().length > 0
            ? user.email.trim().toLowerCase()
            : null;
      if (verifiedEmail && user.id) {
        await db.user
          .updateMany({
            where: { id: user.id, email: { equals: verifiedEmail, mode: "insensitive" }, emailVerified: null },
            data: { emailVerified: new Date() },
          })
          .catch(() => console.error("[auth][error] OAuth email verification write failed"));
      }
      if (user.id) {
        await assignUsernameIfMissing(db, user.id, {
          name: user.name,
          email: verifiedEmail ?? user.email,
        }).catch(() => undefined);
      }
    },
  },
  callbacks: {
    async signIn({ user, account, profile }) {
      const config = getConfig();
      if (config.selfEnrollBeta && !betaEnrollmentVersion(config)) return false;
      const provider = account?.provider ?? "unknown";
      const email = provider === "google" ? getVerifiedGoogleEmail(profile, user.email) : user.email;

      const decision = evaluateSignInPolicy(
        {
          provider,
          email,
          emailVerifiedClaim: typeof profile?.email_verified === "boolean" ? profile.email_verified : undefined,
        },
        config,
      );
      return decision.allowed;
    },
    async jwt({ token, user }) {
      if (user?.id) {
        token.sub = user.id;
      }
      return token;
    },
    async session({ session, user, token }) {
      return toPublicSession(session, user?.id ?? token?.sub);
    },
  },
});

export { auth, handlers, signOut };

export function signIn(provider: SsoProviderId, options: { redirectTo?: string; email?: string }) {
  // Keep provider authorization parameters fixed for server action sign-ins too.
  return authSignIn(provider, options);
}

/**
 * Loads the current signed-in user along with valid active Official Account subscription
 * status for use with src/lib/entitlements.ts.
 */
export async function getCurrentEntitlementUser(): Promise<EntitlementUser | null> {
  const config = getConfig();
  if (config.allowReadOnlyPreview) {
    return null;
  }

  const session = await auth();
  const userId = session?.user?.id;
  if (!userId) return null;

  if (config.restrictedBeta) {
    const version = betaEnrollmentVersion(config);
    if (!version) return null;
    const state = await betaState(db, userId, version);
    if (state.removed || !state.enrolled) return null;
  }
  const user = await db.user.findUnique({
    where: { id: userId },
    include: {
      subscriptions: {
        where: { status: "ACTIVE" },
        select: { plan: true, status: true, currentPeriodEnd: true },
      },
    },
  });

  if (!user || !isAdmittedAccount(user, config)) return null;

  const now = new Date();
  const hasActiveOfficialSubscription = hasValidActiveSubscription(user.subscriptions, now, "OFFICIAL");
  const hasActiveProSubscription =
    hasValidActiveSubscription(user.subscriptions, now, "PRO") || hasActiveOfficialSubscription;

  return {
    id: user.id,
    email: user.email,
    emailVerified: user.emailVerified,
    username: user.username ?? null,
    name: user.name ?? null,
    image: user.image ?? null,
    role: user.role,
    accountTier: getEffectiveAccountTier(user.subscriptions, now),
    hasActiveOfficialSubscription,
    hasActiveProSubscription,
    feedInstructionsDismissedAt: user.feedInstructionsDismissedAt,
    showProBadge: user.showProBadge,
    pinnedSolutionId: user.pinnedSolutionId,
  };
}

// An authenticated Google session can finish enrollment. All project reads and
// writes still require getCurrentEntitlementUser, including direct API calls.
export async function pendingBetaUserId(): Promise<string | null> {
  const config = getConfig();
  if (!config.restrictedBeta) return null;
  const version = betaEnrollmentVersion(config);
  if (!version) return null;
  const id = (await auth())?.user?.id;
  if (!id) return null;
  const state = await betaState(db, id, version);
  return state.removed || state.enrolled ? null : id;
}

export async function enrollBeta(expectedUserId: string, form: FormData): Promise<boolean> {
  const version = betaEnrollmentVersion(getConfig());
  if (!version || !acceptedBetaRules(form, version) || !expectedUserId || await pendingBetaUserId() !== expectedUserId) return false;
  const enrolled = await db.$transaction(async (tx) => {
    // Take the same lock as the removal trigger in a separate statement.
    // The subsequent INSERT sees removals committed during the wait.
    await tx.$queryRaw`SELECT 1 AS locked FROM reqcore_lock_beta_removal(${expectedUserId}::text)`;
    const count = await tx.$executeRaw`
      INSERT INTO "BetaEnrollment" ("userId", "rulesVersion")
      SELECT id, ${version} FROM "User" WHERE id = ${expectedUserId}
        AND "emailVerified" IS NOT NULL
        AND NOT EXISTS (SELECT 1 FROM "BetaRemoval" WHERE "userId" = ${expectedUserId})
      FOR SHARE
      ON CONFLICT ("userId") DO UPDATE SET "rulesVersion" = EXCLUDED."rulesVersion", "acceptedAt" = now()
    `;
    return count === 1;
  }, { isolationLevel: "ReadCommitted" });
  if (enrolled) {
    const rawPreferred = form.get("username");
    const preferred = typeof rawPreferred === "string" && rawPreferred.trim().length > 0 ? rawPreferred.trim() : null;
    await assignUsernameIfMissing(db, expectedUserId, {
      preferred,
      overwrite: Boolean(preferred),
    }).catch(() => undefined);
  }
  return enrolled;
}
