import { createHash } from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { getServerApiUrl } from "@/lib/api";
import { SESSION_COOKIE_NAME } from "@/lib/session";

export type OAuthProvider = "google" | "microsoft";
export type OAuthResultStatus =
  | "connected"
  | "denied"
  | "cancelled"
  | "expired"
  | "wrong_account"
  | "unavailable"
  | "failed";
export type OAuthReturnContext =
  | "PERSONAL_SETTINGS"
  | "ORGANIZATION_SETUP"
  | "ORGANIZATION_SETTINGS";

export const OAUTH_COOKIE_PREFIX = "toplegen_email_oauth_";
export const OAUTH_COOKIE_MAX_AGE_SECONDS = 15 * 60;

export function isOAuthProvider(value: string): value is OAuthProvider {
  return value === "google" || value === "microsoft";
}

export function oauthReturnContextFromForm(
  value: unknown,
): OAuthReturnContext | null {
  if (value === "personal-settings") return "PERSONAL_SETTINGS";
  if (value === "organization-setup") return "ORGANIZATION_SETUP";
  if (value === "organization-settings") return "ORGANIZATION_SETTINGS";
  return null;
}

export function isOAuthReturnContext(
  value: unknown,
): value is OAuthReturnContext {
  return (
    value === "PERSONAL_SETTINGS" ||
    value === "ORGANIZATION_SETUP" ||
    value === "ORGANIZATION_SETTINGS"
  );
}

export function oauthCookieName(state: string): string | null {
  if (!isSafeOpaqueValue(state, 512)) return null;
  const hash = createHash("sha256").update(state, "utf8").digest("hex");
  return `${OAUTH_COOKIE_PREFIX}${hash.slice(0, 24)}`;
}

export function oauthContextCookieName(cookieName: string): string {
  return `${cookieName}_ctx`;
}

export function callbackPath(provider: OAuthProvider): string {
  return `/api/email/oauth/callback/${provider}`;
}

export function canonicalOrigin(): string | null {
  const raw = process.env.APP_URL?.trim();
  if (!raw) return null;
  try {
    const parsed = new URL(raw);
    if (
      parsed.username ||
      parsed.password ||
      parsed.pathname !== "/" ||
      parsed.search ||
      parsed.hash ||
      (process.env.NODE_ENV === "production" && parsed.protocol !== "https:") ||
      !["http:", "https:"].includes(parsed.protocol)
    ) {
      return null;
    }
    return parsed.origin;
  } catch {
    return null;
  }
}

export function requestOrigin(request: NextRequest): string | null {
  const host =
    request.headers.get("x-forwarded-host") ?? request.headers.get("host");
  const proto =
    request.headers.get("x-forwarded-proto") ??
    (process.env.NODE_ENV === "production"
      ? "https"
      : request.nextUrl.protocol);
  if (!host) return null;
  try {
    return new URL(`${proto}://${host}`).origin;
  } catch {
    return null;
  }
}

export function isTrustedInitiation(request: NextRequest): boolean {
  const origin = request.headers.get("origin");
  const requestSite = requestOrigin(request);
  const installation = canonicalOrigin();
  const fetchSite = request.headers.get("sec-fetch-site");
  if (!origin || !requestSite || !installation) return false;
  if (fetchSite && fetchSite !== "same-origin") return false;
  try {
    return (
      new URL(origin).origin === requestSite && requestSite === installation
    );
  } catch {
    return false;
  }
}

export async function callOAuthApi<T>(
  path: string,
  sessionToken: string,
  body: Record<string, unknown>,
): Promise<
  | { ok: true; body: T }
  | { ok: false; status: number; code?: string }
> {
  try {
    const response = await fetch(`${getServerApiUrl()}${path}`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${sessionToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(body),
      cache: "no-store",
      redirect: "manual",
      signal: AbortSignal.timeout(35_000),
    });
    if (!response.ok) {
      const errorBody = await response.json().catch(() => null);
      const code = oauthApiErrorCode(errorBody);
      return {
        ok: false,
        status: response.status,
        ...(code ? { code } : {}),
      };
    }
    return { ok: true, body: (await response.json()) as T };
  } catch {
    return { ok: false, status: 503 };
  }
}

function oauthApiErrorCode(body: unknown): string | undefined {
  if (!body || Array.isArray(body) || typeof body !== "object") {
    return undefined;
  }
  const code = (body as Record<string, unknown>).code;
  return isSafeOpaqueValue(code, 128) ? code : undefined;
}

export function sessionToken(request: NextRequest): string | null {
  return request.cookies.get(SESSION_COOKIE_NAME)?.value ?? null;
}

export function safeRedirectResponse(url: URL): NextResponse {
  const response = NextResponse.redirect(url, 303);
  applyConfidentialHeaders(response);
  return response;
}

export function applyConfidentialHeaders(response: NextResponse): void {
  response.headers.set("Cache-Control", "no-store, max-age=0");
  response.headers.set("Pragma", "no-cache");
  response.headers.set("Referrer-Policy", "no-referrer");
  response.headers.set("X-Content-Type-Options", "nosniff");
  response.headers.set(
    "Content-Security-Policy",
    "default-src 'none'; frame-ancestors 'none'; base-uri 'none'",
  );
}

export function clearOAuthCookies(
  response: NextResponse,
  provider: OAuthProvider,
  preferredName?: string | null,
): void {
  if (!preferredName) return;
  response.cookies.set(preferredName, "", {
    httpOnly: true,
    secure: true,
    sameSite: "lax",
    path: callbackPath(provider),
    maxAge: 0,
  });
}

export function resultUrl(
  request: NextRequest,
  provider: OAuthProvider,
  status: OAuthResultStatus,
  returnContext?: OAuthReturnContext,
): URL {
  const origin = canonicalOrigin() ?? request.nextUrl.origin;
  const contextPaths: Partial<Record<OAuthReturnContext, string>> = {
    PERSONAL_SETTINGS: "/app/settings/profile",
    ORGANIZATION_SETUP: "/app/setup",
    ORGANIZATION_SETTINGS: "/app/settings/email",
  };
  const providerPaths: Record<OAuthProvider, string> = {
    google: "/app/settings/email",
    microsoft: "/app/settings/email",
  };
  const path =
    (returnContext ? contextPaths[returnContext] : undefined) ??
    providerPaths[provider];
  const url = new URL(path, origin);
  if (returnContext === "ORGANIZATION_SETUP") {
    url.searchParams.set("step", "integrations");
  } else if (returnContext === "ORGANIZATION_SETTINGS") {
    url.searchParams.set("scope", "organization");
  }
  url.searchParams.set("emailOAuth", status);
  url.searchParams.set("provider", provider);
  return url;
}

export function isSafeOpaqueValue(
  value: unknown,
  maxLength: number,
): value is string {
  return (
    typeof value === "string" &&
    value.length > 0 &&
    value.length <= maxLength &&
    !/[\u0000-\u001f\u007f]/.test(value)
  );
}
