import type { PlatformConfig } from "../config.ts";
import { DisabledBillingProvider } from "./disabled.ts";
import { MockBillingProvider } from "./mock.ts";
import type { BillingProvider } from "./types.ts";

export function createBillingProvider(
  config: PlatformConfig,
  _env?: Record<string, string | undefined>,
): BillingProvider {
  if (
    config.platformMode === "self-hosted" ||
    config.allowReadOnlyPreview ||
    config.billingProvider !== "mock"
  ) {
    return new DisabledBillingProvider();
  }

  return new MockBillingProvider(config.platformFeeBps);
}

export * from "./types.ts";
export { DisabledBillingProvider } from "./disabled.ts";
export { MockBillingProvider } from "./mock.ts";
export { StripeBillingProvider } from "./stripe.ts";
