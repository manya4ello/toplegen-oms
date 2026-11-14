"use client";

import { RfqIntakeLauncher } from "./rfq-intake-form";

export function CreateRfqButton({
  prefillCompanyId,
  prefillCompanyName,
  autoOpen,
  buttonLabel,
}: {
  prefillCompanyId?: string;
  prefillCompanyName?: string;
  autoOpen?: boolean;
  buttonLabel?: string;
} = {}) {
  return (
    <RfqIntakeLauncher
      mode="phone"
      prefillCompanyId={prefillCompanyId}
      prefillCompanyName={prefillCompanyName}
      autoOpen={autoOpen}
      {...(buttonLabel !== undefined ? { buttonLabel } : {})}
    />
  );
}
