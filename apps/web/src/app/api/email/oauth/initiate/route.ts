import { NextRequest, NextResponse } from "next/server";
import {
  OAUTH_COOKIE_MAX_AGE_SECONDS,
  applyConfidentialHeaders,
  callbackPath,
  callOAuthApi,
  canonicalOrigin,
  isOAuthProvider,
  isSafeOpaqueValue,
  isTrustedInitiation,
  oauthReturnContextFromForm,
  oauthContextCookieName,
  resultUrl,
  safeRedirectResponse,
  sessionToken,
  type OAuthProvider,
} from "../_shared";

interface InitiationResponse {
  authorizationUrl: string;
  correlation: string;
  correlationCookieName: string;
  callbackPath: string;
  expiresAt: string;
}

export async function POST(request: NextRequest) {
  if (!isTrustedInitiation(request)) {
    return confidentialJson(
      { message: "Open email settings on the canonical installation address" },
      403,
    );
  }
  const contentType = request.headers.get("content-type") ?? "";
  if (
    !contentType.startsWith("application/x-www-form-urlencoded") &&
    !contentType.startsWith("multipart/form-data")
  ) {
    return confidentialJson({ message: "Invalid request" }, 400);
  }
  const token = sessionToken(request);
  if (!token) return confidentialJson({ message: "Sign in required" }, 401);

  let form: FormData;
  try {
    form = await request.formData();
  } catch {
    return confidentialJson({ message: "Invalid request" }, 400);
  }
  const providerValue = form.get("provider");
  const ownership = form.get("ownership");
  const returnContext = form.get("returnContext");
  const capability = form.get("capability") ?? "read_send";
  const targetConnectorId = form.get("targetConnectorId");
  const targetMailbox = form.get("targetMailbox");
  const mappedReturnContext = oauthReturnContextFromForm(returnContext);
  if (
    typeof providerValue !== "string" ||
    !isOAuthProvider(providerValue) ||
    (ownership !== "personal" && ownership !== "organization") ||
    (capability !== "send_only" && capability !== "read_send") ||
    !mappedReturnContext ||
    (ownership === "personal" &&
      mappedReturnContext !== "PERSONAL_SETTINGS") ||
    (ownership === "organization" &&
      mappedReturnContext === "PERSONAL_SETTINGS") ||
    (targetConnectorId !== null &&
      targetConnectorId !== "" &&
      !isSafeOpaqueValue(targetConnectorId, 64)) ||
    (targetMailbox !== null &&
      targetMailbox !== "" &&
      !isSafeMailbox(targetMailbox)) ||
    (targetMailbox !== null &&
      targetMailbox !== "" &&
      (providerValue !== "microsoft" || ownership !== "organization"))
  ) {
    return confidentialJson({ message: "Invalid request" }, 400);
  }

  const provider: OAuthProvider = providerValue;
  const result = await callOAuthApi<InitiationResponse>(
    "/email/oauth/initiate",
    token,
    {
      provider,
      ownership,
      returnContext,
      capability,
      ...(targetConnectorId ? { targetConnectorId } : {}),
      ...(targetMailbox
        ? { targetMailbox: targetMailbox.trim().toLowerCase() }
        : {}),
    },
  );
  if (!result.ok) {
    if (result.status === 401) {
      return confidentialJson({ message: "Sign in required" }, 401);
    }
    return safeRedirectResponse(
      resultUrl(
        request,
        provider,
        result.code === "EMAIL_OAUTH_PROVIDER_NOT_AVAILABLE"
          ? "unavailable"
          : "failed",
        mappedReturnContext,
      ),
    );
  }
  if (!isValidInitiationResponse(result.body, provider)) {
    return safeRedirectResponse(
      resultUrl(request, provider, "failed", mappedReturnContext),
    );
  }

  const response = safeRedirectResponse(new URL(result.body.authorizationUrl));
  const expiresAt = new Date(result.body.expiresAt).getTime();
  const maxAge = Math.max(
    1,
    Math.min(
      OAUTH_COOKIE_MAX_AGE_SECONDS,
      Math.floor((expiresAt - Date.now()) / 1000),
    ),
  );
  response.cookies.set(
    result.body.correlationCookieName,
    result.body.correlation,
    {
      httpOnly: true,
      secure: true,
      sameSite: "lax",
      path: callbackPath(provider),
      maxAge,
    },
  );
  response.cookies.set(
    oauthContextCookieName(result.body.correlationCookieName),
    mappedReturnContext,
    {
      httpOnly: true,
      secure: true,
      sameSite: "lax",
      path: callbackPath(provider),
      maxAge,
    },
  );
  return response;
}

function isSafeMailbox(value: FormDataEntryValue): value is string {
  if (typeof value !== "string") return false;
  const normalized = value.trim();
  return (
    normalized.length > 0 &&
    normalized.length <= 320 &&
    !/[\u0000-\u001f\u007f\s]/u.test(normalized) &&
    /^[^@]+@[^@]+\.[^@]+$/.test(normalized)
  );
}

function isValidInitiationResponse(
  body: InitiationResponse,
  provider: OAuthProvider,
): boolean {
  try {
    const installation = canonicalOrigin();
    const authorizationUrl = new URL(body.authorizationUrl);
    const expectedProviderOrigin =
      provider === "google"
        ? "https://accounts.google.com"
        : "https://login.microsoftonline.com";
    const expectedCallback = `${installation}${callbackPath(provider)}`;
    return (
      Boolean(installation) &&
      authorizationUrl.origin === expectedProviderOrigin &&
      authorizationUrl.searchParams.get("redirect_uri") === expectedCallback &&
      body.callbackPath === callbackPath(provider) &&
      new URL(body.callbackPath, installation!).toString() ===
        expectedCallback &&
      /^toplegen_email_oauth_[0-9a-f]{24}$/.test(body.correlationCookieName) &&
      isSafeOpaqueValue(body.correlation, 512) &&
      Number.isFinite(new Date(body.expiresAt).getTime())
    );
  } catch {
    return false;
  }
}

function confidentialJson(body: unknown, status: number): NextResponse {
  const response = NextResponse.json(body, { status });
  applyConfidentialHeaders(response);
  return response;
}
