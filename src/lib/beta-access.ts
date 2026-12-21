import { validOriginKey } from "./config.ts";
import { timingSafeEqual } from "node:crypto";

export const BETA_RULES_VERSION = "adult-nonsensitive-v1";

export function fromBetaEdge(headers: Headers, appUrl: string, expected?: string): boolean {
  const actual = headers.get("x-reqcore-origin-key") ?? "";
  if (!validOriginKey(expected) || !validOriginKey(actual) || expected.length !== actual.length) return false;
  const url = new URL(appUrl);
  return url.protocol === "https:" && headers.get("host")?.toLowerCase() === url.host &&
    timingSafeEqual(Buffer.from(actual), Buffer.from(expected));
}

export function acceptedBetaRules(form: FormData): boolean {
  return form.get("adult") === "yes" && form.get("content") === "yes" &&
    form.get("rulesVersion") === BETA_RULES_VERSION;
}

export interface BetaState { removed: boolean; enrolled: boolean }

export async function betaState(
  db: { $queryRaw<T>(query: TemplateStringsArray, ...values: unknown[]): Promise<T> }, id: string,
): Promise<BetaState> {
  const [state] = await db.$queryRaw<BetaState[]>`
    SELECT EXISTS (SELECT 1 FROM "BetaRemoval" WHERE "userId" = ${id}) AS removed,
           EXISTS (SELECT 1 FROM "BetaEnrollment" WHERE "userId" = ${id}
                   AND "rulesVersion" = ${BETA_RULES_VERSION}) AS enrolled
  `;
  if (!state || typeof state.removed !== "boolean" || typeof state.enrolled !== "boolean") {
    throw new Error("Beta membership unavailable");
  }
  return state;
}
