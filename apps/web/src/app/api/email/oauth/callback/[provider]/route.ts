import { NextRequest } from "next/server";
import {
  callOAuthApi,
  clearOAuthCookies,
  isOAuthProvider,
  isOAuthReturnContext,
  isSafeOpaqueValue,
  oauthCookieName,
  oauthContextCookieName,
  resultUrl,
  safeRedirectResponse,
  sessionToken,
  type OAuthReturnContext,
  type OAuthResultStatus,
} from "../../_shared";

interface CallbackResponse {
  status: OAuthResultStatus;
  provider: "google" | "microsoft";
  returnContext: OAuthReturnContext;
}

export async function GET(
  request: NextRequest,
  context: { params: Promise<{ provider: string }> },
) {
  const { provider: providerValue } = await context.params;
  if (!isOAuthProvider(providerValue)) {
    return safeRedirectResponse(resultUrl(request, "google", "failed"));
  }
  const provider = providerValue;
  const state = request.nextUrl.searchParams.get("state");
  const cookieName = state ? oauthCookieName(state) : null;
  const correlationCookie = cookieName
    ? request.cookies.get(cookieName)
    : undefined;
  const correlation = correlationCookie?.value ?? null;
  const contextCookieName = cookieName
    ? oauthContextCookieName(cookieName)
    : null;
  const contextCookie = contextCookieName
    ? request.cookies.get(contextCookieName)
    : undefined;
  const token = sessionToken(request);
  const code = request.nextUrl.searchParams.get("code");
  const error = request.nextUrl.searchParams.get("error");

  let status: OAuthResultStatus = "failed";
  let returnContext: OAuthReturnContext | undefined = isOAuthReturnContext(
    contextCookie?.value,
  )
    ? contextCookie.value
    : undefined;
  let shouldClearCookie = false;
  const hasValidCallbackInput =
    token &&
    correlation &&
    state &&
    isSafeOpaqueValue(state, 512) &&
    isSafeOpaqueValue(correlation, 512) &&
    ((!error && isSafeOpaqueValue(code, 16_384)) ||
      (error && isSafeOpaqueValue(error, 256)));

  if (hasValidCallbackInput) {
    const result = await callOAuthApi<CallbackResponse>(
      `/email/oauth/callback/${provider}`,
      token,
      {
        state,
        correlation,
        ...(code ? { code } : {}),
        ...(error ? { error } : {}),
      },
    );
    if (
      result.ok &&
      result.body.provider === provider &&
      ["connected", "denied", "failed", "wrong_account"].includes(result.body.status) &&
      isOAuthReturnContext(result.body.returnContext)
    ) {
      status =
        result.body.status === "denied" && error === "access_denied"
          ? "cancelled"
          : result.body.status;
      returnContext = result.body.returnContext;
      shouldClearCookie = true;
    } else if (
      !result.ok &&
      isDeterministicTerminalFailure(result.status, result.code)
    ) {
      status = terminalStatus(result.status, result.code);
      shouldClearCookie = true;
    }
  } else if (correlationCookie) {
    shouldClearCookie = true;
  }

  const response = safeRedirectResponse(
    resultUrl(request, provider, status, returnContext),
  );
  if (shouldClearCookie) {
    clearOAuthCookies(response, provider, cookieName);
    clearOAuthCookies(response, provider, contextCookieName);
  }
  return response;
}

function terminalStatus(status: number, code?: string): OAuthResultStatus {
  if (status === 410 || code === "EMAIL_OAUTH_EXPIRED") return "expired";
  if (code === "EMAIL_OAUTH_ACTIVATION_CONFLICT") return "wrong_account";
  return "failed";
}

function isDeterministicTerminalFailure(
  status: number,
  code?: string,
): boolean {
  if (status === 401 || status === 403 || status === 410) return true;
  return [
    "EMAIL_OAUTH_REQUEST_INVALID",
    "EMAIL_OAUTH_TRANSACTION_INVALID",
    "EMAIL_OAUTH_EXPIRED",
    "EMAIL_OAUTH_ALREADY_USED",
    "EMAIL_OAUTH_ACTIVATION_CONFLICT",
  ].includes(code ?? "");
}
