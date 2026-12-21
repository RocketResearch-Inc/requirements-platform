import type { NextRequest } from "next/server";
import { handlers } from "@/lib/auth";
import { dispatchAuthRouteRequest } from "@/lib/auth-policy";
import { getConfig } from "@/lib/config";

export async function GET(request: NextRequest) {
  return dispatchAuthRouteRequest(request, getConfig(), handlers.GET);
}

export async function POST(request: NextRequest) {
  return dispatchAuthRouteRequest(request, getConfig(), handlers.POST);
}
