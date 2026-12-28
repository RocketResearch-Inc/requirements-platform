import { isProMemberActive, type EntitlementUser } from "../entitlements.ts";

// Never serialize the configured address into PlatformConfig or client props.
// A missing setting on hosted Render, an empty value or a list denies everyone.
export function canAccessAiPilot(
  user: EntitlementUser | null | undefined,
  env: Record<string, string | undefined> = process.env,
): boolean {
  if (env.AI_PILOT_EMAIL === undefined && !(env.RENDER === "true" && env.PLATFORM_MODE === "hosted")) {
    return true;
  }
  const email = env.AI_PILOT_EMAIL?.trim().toLowerCase();
  return Boolean(email && /^[^\s,;@]+@[^\s,;@]+\.[^\s,;@]+$/.test(email) &&
    user?.emailVerified && user.email.trim().toLowerCase() === email && isProMemberActive(user));
}
