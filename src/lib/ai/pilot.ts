import { isProMemberActive, type EntitlementUser } from "../entitlements.ts";

function isGeneralAvailabilityOptIn(env: Record<string, string | undefined>): boolean {
  const raw = env.AI_GENERAL_AVAILABILITY?.trim().toLowerCase();
  return raw === "true" || raw === "1" || raw === "yes";
}

// Never serialize the configured address into PlatformConfig or client props.
// On hosted Render without AI_PILOT_EMAIL, access stays closed unless
// AI_GENERAL_AVAILABILITY=true is explicitly set. An explicit AI_PILOT_EMAIL
// always pins access to that single verified active Pro account.
export function canAccessAiPilot(
  user: EntitlementUser | null | undefined,
  env: Record<string, string | undefined> = process.env,
): boolean {
  if (env.AI_PILOT_EMAIL === undefined) {
    if (!(env.RENDER === "true" && env.PLATFORM_MODE === "hosted")) {
      return true;
    }
    return isGeneralAvailabilityOptIn(env);
  }
  const email = env.AI_PILOT_EMAIL?.trim().toLowerCase();
  return Boolean(
    email &&
      /^[^\s,;@]+@[^\s,;@]+\.[^\s,;@]+$/.test(email) &&
      user?.emailVerified &&
      user.email.trim().toLowerCase() === email &&
      isProMemberActive(user),
  );
}
