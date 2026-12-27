import { notFound } from "next/navigation";
import { ApproveDevice } from "@/components/DeviceSignIn";
import { deviceEnabled } from "@/lib/email-device";
import { getConfig } from "@/lib/config";

export const dynamic = "force-dynamic";
export const metadata = { title: "Review browser sign-in", robots: { index: false, follow: false }, referrer: "no-referrer" as const };

export default function ApprovalPage() {
  if (!deviceEnabled(getConfig())) notFound();
  return <ApproveDevice />;
}
