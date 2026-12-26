import { readFile } from "node:fs/promises";
import path from "node:path";
import { getConfig } from "@/lib/config";
import { previewEnabled } from "@/lib/design-preview";

export const runtime = "nodejs";

export async function GET() {
  const config = getConfig();
  if (!previewEnabled(config.appUrl)) {
    return new Response(null, {
      status: 404,
      headers: { "Cache-Control": "private, no-store, max-age=0" },
    });
  }

  try {
    const css = await readFile(path.join(process.cwd(), "src/app/design-preview.css"), "utf8");
    return new Response(css, {
      status: 200,
      headers: {
        "Content-Type": "text/css; charset=utf-8",
        "Cache-Control": "no-store",
      },
    });
  } catch {
    return new Response(null, { status: 404 });
  }
}
