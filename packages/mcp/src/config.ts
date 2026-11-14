export type ToplegenAuthMode = "tenant" | "portal";

export interface ToplegenMcpConfig {
  baseUrl: string;
  authMode: ToplegenAuthMode;
  token: string;
}

export function loadConfig(
  env: NodeJS.ProcessEnv = process.env,
): ToplegenMcpConfig {
  const baseUrl = normalizeBaseUrl(
    env.TOPLEGEN_BASE_URL ?? env.TOPLEGEN_API_URL ?? "",
  );
  if (!baseUrl) {
    throw new Error("TOPLEGEN_BASE_URL is required");
  }

  const rawMode = (env.TOPLEGEN_AUTH_MODE ?? "tenant").toLowerCase();
  if (rawMode !== "tenant" && rawMode !== "portal") {
    throw new Error("TOPLEGEN_AUTH_MODE must be tenant or portal");
  }

  const token =
    rawMode === "portal"
      ? (env.TOPLEGEN_PORTAL_TOKEN ?? env.TOPLEGEN_API_TOKEN ?? "")
      : (env.TOPLEGEN_API_TOKEN ?? "");

  if (!token) {
    throw new Error(
      rawMode === "portal"
        ? "TOPLEGEN_PORTAL_TOKEN is required for portal mode"
        : "TOPLEGEN_API_TOKEN is required for tenant mode",
    );
  }

  return { baseUrl, authMode: rawMode, token };
}

function normalizeBaseUrl(value: string): string {
  return value.trim().replace(/\/+$/, "");
}
