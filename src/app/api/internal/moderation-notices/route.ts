import { db } from "@/lib/db";
import { getConfig } from "@/lib/config";
import { handleModerationNotices } from "@/lib/moderation-notices";

export const runtime = "nodejs";

export async function POST(request: Request) {
  return handleModerationNotices(request, getConfig(), db, process.env);
}
