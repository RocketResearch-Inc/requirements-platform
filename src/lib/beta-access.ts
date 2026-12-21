import { timingSafeEqual } from "node:crypto";
import { validOriginKey, type PlatformConfig } from "./config.ts";
import { BETA_TERMS_VERSION, isBetaTermsApproved } from "./beta-terms.ts";

export { BETA_TERMS_VERSION } from "./beta-terms.ts";

export const BETA_RULES_VERSION = "adult-nonsensitive-v1";

export function betaEnrollmentVersion(
  config: Pick<PlatformConfig, "selfEnrollBeta">,
  env: Record<string, string | undefined> = process.env,
): string | null {
  if (!config.selfEnrollBeta) return BETA_RULES_VERSION;
  return isBetaTermsApproved(env) ? BETA_TERMS_VERSION : null;
}

export function fromBetaEdge(headers: Headers, appUrl: string, expected?: string): boolean {
  const actual = headers.get("x-reqcore-origin-key") ?? "";
  if (!validOriginKey(expected) || !validOriginKey(actual) || expected.length !== actual.length) return false;
  const url = new URL(appUrl);
  return url.protocol === "https:" && headers.get("host")?.toLowerCase() === url.host &&
    timingSafeEqual(Buffer.from(actual), Buffer.from(expected));
}

export function acceptedBetaRules(form: FormData, version: string): boolean {
  return form.get("adult") === "yes" && form.get("content") === "yes" &&
    form.get("rulesVersion") === version &&
    (version === BETA_RULES_VERSION || form.get("terms") === "yes");
}

export interface BetaState { removed: boolean; enrolled: boolean }

export async function betaState(
  db: { $queryRaw<T>(query: TemplateStringsArray, ...values: unknown[]): Promise<T> }, id: string, version: string,
): Promise<BetaState> {
  const [state] = await db.$queryRaw<BetaState[]>`
    SELECT EXISTS (SELECT 1 FROM "BetaRemoval" WHERE "userId" = ${id}) AS removed,
           EXISTS (SELECT 1 FROM "BetaEnrollment" WHERE "userId" = ${id}
                   AND "rulesVersion" = ${version}) AS enrolled
  `;
  if (!state || typeof state.removed !== "boolean" || typeof state.enrolled !== "boolean") {
    throw new Error("Beta membership unavailable");
  }
  return state;
}
