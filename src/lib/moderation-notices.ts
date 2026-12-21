import { randomUUID, timingSafeEqual } from "node:crypto";
import { validOriginKey, type PlatformConfig } from "./config.ts";

interface NoticeStore {
  $queryRaw<T>(query: TemplateStringsArray, ...values: unknown[]): Promise<T>;
  $executeRaw(query: TemplateStringsArray, ...values: unknown[]): Promise<number>;
}

const headers = { "Cache-Control": "private, no-store, max-age=0" };
const reply = (status: number, body: object = {}) => Response.json(body, { status, headers });

// Only the scheduled Worker has this second key. The public fetch handler
// removes the header before proxying requests, regardless of path normalization.
export async function handleModerationNotices(
  request: Request,
  config: Pick<PlatformConfig, "selfEnrollBeta" | "appUrl" | "allowReadOnlyPreview">,
  db: NoticeStore,
  env: Record<string, string | undefined>,
): Promise<Response> {
  const expected = env.REQCORE_NOTICE_KEY;
  const actual = request.headers.get("x-reqcore-notice-key") ?? "";
  const app = new URL(config.appUrl);
  if (env.NODE_ENV !== "production" || !config.selfEnrollBeta || config.allowReadOnlyPreview ||
      app.protocol !== "https:" || app.host !== request.headers.get("host") ||
      request.headers.has("cookie") || request.headers.has("origin") ||
      !validOriginKey(expected) || !validOriginKey(env.REQCORE_ORIGIN_KEY) ||
      expected === env.REQCORE_ORIGIN_KEY || expected === env.AUTH_SECRET ||
      !validOriginKey(actual) || actual.length !== expected.length ||
      !timingSafeEqual(Buffer.from(actual), Buffer.from(expected))) return reply(404);

  try {
    const operation = request.headers.get("x-reqcore-notice-operation");
    if (operation === "claim") {
      const lease = randomUUID();
      // The claim function does not update acceptedAt. Check the independent
      // acknowledgement privileges before leasing work or sending a digest.
      const [row] = await db.$queryRaw<{ count: number }[]>`
        SELECT reqcore_claim_moderation_notices(${lease}::uuid) AS count
        WHERE has_column_privilege('"ModerationNotice"', 'acceptedAt', 'UPDATE')
          AND has_column_privilege('"ModerationNotice"', 'acceptedAt', 'SELECT')
          AND has_column_privilege('"ModerationNotice"', 'leaseId', 'UPDATE')
          AND has_column_privilege('"ModerationNotice"', 'leaseId', 'SELECT')
      `;
      if (!row || !Number.isInteger(row.count) || row.count < 0 || row.count > 100) return reply(503);
      return reply(200, row.count ? { count: row.count, lease } : { count: 0 });
    }
    const lease = request.headers.get("x-reqcore-notice-lease") ?? "";
    if (operation !== "ack" || !/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(lease)) {
      return reply(400);
    }
    const count = await db.$executeRaw`
      UPDATE "ModerationNotice" SET "acceptedAt" = now(), "leaseId" = NULL
      WHERE "leaseId" = ${lease}::uuid AND "acceptedAt" IS NULL
    `;
    return reply(count ? 200 : 409, { count });
  } catch {
    return reply(503);
  }
}
