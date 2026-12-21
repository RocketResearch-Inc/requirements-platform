export const BETA_TERMS_VERSION = "beta-terms-v1";

export function isBetaTermsApproved(env: Record<string, string | undefined> = process.env): boolean {
  return env.REQCORE_APPROVED_BETA_TERMS_VERSION === BETA_TERMS_VERSION;
}
