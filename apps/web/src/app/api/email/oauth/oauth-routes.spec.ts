import { NextRequest } from "next/server";
import { GET as callback } from "./callback/[provider]/route";
import { oauthContextCookieName, oauthCookieName } from "./_shared";
import { POST as initiate } from "./initiate/route";

describe("confidential email OAuth BFF", () => {
  const originalEnv = process.env;

  beforeEach(() => {
    jest.restoreAllMocks();
    process.env = {
      ...originalEnv,
      NODE_ENV: "production",
      APP_URL: "https://northwind.toplegen.com",
      API_URL_INTERNAL: "http://oms-api:3001",
    };
  });

  afterAll(() => {
    process.env = originalEnv;
  });

  it("starts only from the canonical same-origin POST and sets an exact confidential cookie", async () => {
    const state = "state-value-with-enough-entropy";
    const cookieName = oauthCookieName(state)!;
    const fetchSpy = jest.spyOn(global, "fetch").mockResolvedValue(
      new Response(
        JSON.stringify({
          authorizationUrl:
            `https://accounts.google.com/o/oauth2/v2/auth?client_id=client&state=${state}` +
            "&redirect_uri=https%3A%2F%2Fdelta.toplegen.com%2Fapi%2Femail%2Foauth%2Fcallback%2Fgoogle",
          correlation: "correlation-value",
          correlationCookieName: cookieName,
          callbackPath: "/api/email/oauth/callback/google",
          expiresAt: new Date(Date.now() + 14 * 60 * 1000).toISOString(),
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      ),
    );
    const request = initiationRequest("northwind.toplegen.com");

    const response = await initiate(request);

    expect(response.status).toBe(303);
    expect(response.headers.get("location")).toMatch(
      /^https:\/\/accounts\.google\.com\//,
    );
    const cookie = response.headers.get("set-cookie") ?? "";
    expect(cookie).toContain(`${cookieName}=correlation-value`);
    expect(cookie).toContain("HttpOnly");
    expect(cookie).toContain("Secure");
    expect(cookie).toContain("SameSite=lax");
    expect(cookie).toContain("Path=/api/email/oauth/callback/google");
    expect(cookie).not.toContain("Domain=");
    const maxAge = Number(cookie.match(/Max-Age=(\d+)/)?.[1]);
    expect(maxAge).toBeGreaterThan(0);
    expect(maxAge).toBeLessThanOrEqual(900);
    expect(response.headers.get("cache-control")).toContain("no-store");
    expect(response.headers.get("referrer-policy")).toBe("no-referrer");
    expect(JSON.parse(String(fetchSpy.mock.calls[0]?.[1]?.body))).toMatchObject({
      provider: "google",
      capability: "read_send",
    });
  });

  it("rejects initiation from a deployment alias before calling the API", async () => {
    const fetchSpy = jest.spyOn(global, "fetch");

    const response = await initiate(initiationRequest("portal.brightline.ru"));

    expect(response.status).toBe(403);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("forwards the exact normalized Microsoft shared mailbox intent", async () => {
    const state = "microsoft-shared-state";
    const cookieName = oauthCookieName(state)!;
    const fetchSpy = jest.spyOn(global, "fetch").mockResolvedValue(
      new Response(
        JSON.stringify({
          authorizationUrl:
            `https://login.microsoftonline.com/11111111-1111-4111-8111-111111111111/oauth2/v2.0/authorize?state=${state}` +
            "&redirect_uri=https%3A%2F%2Fdelta.toplegen.com%2Fapi%2Femail%2Foauth%2Fcallback%2Fmicrosoft",
          correlation: "microsoft-correlation",
          correlationCookieName: cookieName,
          callbackPath: "/api/email/oauth/callback/microsoft",
          expiresAt: new Date(Date.now() + 14 * 60 * 1000).toISOString(),
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      ),
    );

    const response = await initiate(
      initiationRequest("northwind.toplegen.com", {
        provider: "microsoft",
        ownership: "organization",
        returnContext: "organization-settings",
        targetMailbox: " Sales@Example.com ",
      }),
    );

    expect(response.status).toBe(303);
    expect(JSON.parse(String(fetchSpy.mock.calls[0]?.[1]?.body))).toMatchObject({
      provider: "microsoft",
      ownership: "organization",
      targetMailbox: "sales@example.com",
    });
  });

  it("rejects a malformed shared mailbox before calling the API", async () => {
    const fetchSpy = jest.spyOn(global, "fetch");

    const response = await initiate(
      initiationRequest("northwind.toplegen.com", {
        provider: "microsoft",
        ownership: "organization",
        targetMailbox: "not-an-email",
      }),
    );

    expect(response.status).toBe(400);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("keeps unauthenticated initiation as JSON instead of a product redirect", async () => {
    const fetchSpy = jest.spyOn(global, "fetch");

    const response = await initiate(
      initiationRequest("northwind.toplegen.com", { includeSession: false }),
    );

    expect(response.status).toBe(401);
    expect(response.headers.get("location")).toBeNull();
    expect(await response.json()).toEqual({ message: "Sign in required" });
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("keeps an API-rejected session as confidential 401 JSON", async () => {
    jest.spyOn(global, "fetch").mockResolvedValue(
      new Response(JSON.stringify({ message: "Unauthorized" }), {
        status: 401,
        headers: { "content-type": "application/json" },
      }),
    );

    const response = await initiate(initiationRequest("northwind.toplegen.com"));

    expect(response.status).toBe(401);
    expect(response.headers.get("location")).toBeNull();
    expect(await response.json()).toEqual({ message: "Sign in required" });
  });

  it.each([
    {
      provider: "google",
      ownership: "personal",
      returnContext: "personal-settings",
      expected:
        "https://northwind.toplegen.com/app/settings/profile?emailOAuth=unavailable&provider=google",
    },
    {
      provider: "microsoft",
      ownership: "organization",
      returnContext: "organization-setup",
      expected:
        "https://northwind.toplegen.com/app/setup?step=integrations&emailOAuth=unavailable&provider=microsoft",
    },
    {
      provider: "google",
      ownership: "organization",
      returnContext: "organization-settings",
      expected:
        "https://northwind.toplegen.com/app/settings/email?scope=organization&emailOAuth=unavailable&provider=google",
    },
  ])(
    "redirects unavailable $provider initiation back to $returnContext",
    async ({ provider, ownership, returnContext, expected }) => {
      jest.spyOn(global, "fetch").mockResolvedValue(
        new Response(
          JSON.stringify({ code: "EMAIL_OAUTH_PROVIDER_NOT_AVAILABLE" }),
          { status: 503, headers: { "content-type": "application/json" } },
        ),
      );

      const response = await initiate(
        initiationRequest("northwind.toplegen.com", {
          provider,
          ownership: ownership as "organization" | "personal",
          returnContext,
        }),
      );

      expect(response.status).toBe(303);
      expect(response.headers.get("location")).toBe(expected);
      expect(response.headers.get("cache-control")).toContain("no-store");
    },
  );

  it("preserves the correlation cookie for an ambiguous callback body", async () => {
    const state = "ambiguous-body-state";
    const cookieName = oauthCookieName(state)!;
    jest.spyOn(global, "fetch").mockResolvedValue(
      new Response(
        JSON.stringify({
          status: "failed",
          provider: "google",
          returnContext: "UNKNOWN_CONTEXT",
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      ),
    );

    const response = await callback(callbackRequest(state, cookieName), {
      params: Promise.resolve({ provider: "google" }),
    });

    expect(response.status).toBe(303);
    expect(response.headers.get("set-cookie")).toBeNull();
  });

  it("posts callback secrets only in the internal body, clears the cookie and emits a sanitized 303", async () => {
    const state = "callback-state-value";
    const cookieName = oauthCookieName(state)!;
    const otherTabCookieName = oauthCookieName("other-tab-state")!;
    const fetchSpy = jest.spyOn(global, "fetch").mockResolvedValue(
      new Response(
        JSON.stringify({
          status: "connected",
          provider: "google",
          returnContext: "PERSONAL_SETTINGS",
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      ),
    );
    const request = new NextRequest(
      `https://northwind.toplegen.com/api/email/oauth/callback/google?state=${state}&code=provider-secret-code&scope=ignored`,
      {
        headers: {
          cookie: `toplegen_session=session-token; ${cookieName}=correlation-secret; ${otherTabCookieName}=other-correlation`,
        },
      },
    );

    const response = await callback(request, {
      params: Promise.resolve({ provider: "google" }),
    });

    expect(response.status).toBe(303);
    const location = response.headers.get("location") ?? "";
    expect(location).toBe(
      "https://northwind.toplegen.com/app/settings/profile?emailOAuth=connected&provider=google",
    );
    expect(location).not.toContain(state);
    expect(location).not.toContain("provider-secret-code");
    const [apiUrl, init] = fetchSpy.mock.calls[0]!;
    expect(String(apiUrl)).toBe(
      "http://localhost:4000/email/oauth/callback/google",
    );
    expect(String(apiUrl)).not.toContain("?");
    expect(JSON.parse(String((init as RequestInit).body))).toEqual({
      state,
      correlation: "correlation-secret",
      code: "provider-secret-code",
    });
    const clearedCookie = response.headers.get("set-cookie") ?? "";
    expect(clearedCookie).toContain(`${cookieName}=`);
    expect(clearedCookie).toContain("Max-Age=0");
    expect(clearedCookie).not.toContain(otherTabCookieName);
    expect(response.headers.get("cache-control")).toContain("no-store");
    expect(response.headers.get("referrer-policy")).toBe("no-referrer");
  });

  it("maps a typed activation mismatch to wrong_account in the saved return context", async () => {
    const state = "wrong-account-state";
    const cookieName = oauthCookieName(state)!;
    jest.spyOn(global, "fetch").mockResolvedValue(
      new Response(
        JSON.stringify({
          status: "wrong_account",
          provider: "google",
          returnContext: "PERSONAL_SETTINGS",
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      ),
    );

    const response = await callback(callbackRequest(state, cookieName), {
      params: Promise.resolve({ provider: "google" }),
    });

    expect(response.status).toBe(303);
    expect(response.headers.get("location")).toBe(
      "https://northwind.toplegen.com/app/settings/profile?emailOAuth=wrong_account&provider=google",
    );
    expect(response.headers.get("set-cookie")).toContain(`${cookieName}=`);
  });

  it("preserves the correlation cookie when callback transport fails", async () => {
    const state = "transport-failure-state";
    const cookieName = oauthCookieName(state)!;
    jest.spyOn(global, "fetch").mockRejectedValue(new Error("timeout"));
    const request = callbackRequest(state, cookieName);

    const response = await callback(request, {
      params: Promise.resolve({ provider: "google" }),
    });

    expect(response.status).toBe(303);
    expect(response.headers.get("set-cookie")).toBeNull();
    expect(response.headers.get("location")).toBe(
      "https://northwind.toplegen.com/app/settings/profile?emailOAuth=failed&provider=google",
    );
  });

  it.each([
    [503, "EMAIL_OAUTH_DURABLE_STORAGE_REQUIRED"],
    [409, "EMAIL_OAUTH_IN_PROGRESS"],
  ])(
    "preserves the correlation cookie for non-terminal API %i (%s)",
    async (apiStatus, code) => {
      const state = `non-terminal-${apiStatus}`;
      const cookieName = oauthCookieName(state)!;
      jest.spyOn(global, "fetch").mockResolvedValue(
        new Response(JSON.stringify({ code }), {
          status: apiStatus,
          headers: { "content-type": "application/json" },
        }),
      );

      const response = await callback(callbackRequest(state, cookieName), {
        params: Promise.resolve({ provider: "google" }),
      });

      expect(response.status).toBe(303);
      expect(response.headers.get("set-cookie")).toBeNull();
    },
  );

  it("clears only the matching cookie after deterministic expiry", async () => {
    const state = "expired-state";
    const cookieName = oauthCookieName(state)!;
    const otherTabCookieName = oauthCookieName("still-pending-state")!;
    jest.spyOn(global, "fetch").mockResolvedValue(
      new Response(JSON.stringify({ code: "EMAIL_OAUTH_EXPIRED" }), {
        status: 410,
        headers: { "content-type": "application/json" },
      }),
    );

    const response = await callback(
      callbackRequest(state, cookieName, otherTabCookieName),
      { params: Promise.resolve({ provider: "google" }) },
    );

    const clearedCookie = response.headers.get("set-cookie") ?? "";
    expect(clearedCookie).toContain(`${cookieName}=`);
    expect(clearedCookie).toContain("Max-Age=0");
    expect(clearedCookie).not.toContain(otherTabCookieName);
  });

  it("never calls the provider transaction when correlation is missing", async () => {
    const fetchSpy = jest.spyOn(global, "fetch");
    const request = new NextRequest(
      "https://northwind.toplegen.com/api/email/oauth/callback/google?state=unmatched&code=secret",
      { headers: { cookie: "toplegen_session=session-token" } },
    );

    const response = await callback(request, {
      params: Promise.resolve({ provider: "google" }),
    });

    expect(fetchSpy).not.toHaveBeenCalled();
    expect(response.headers.get("location")).toBe(
      "https://northwind.toplegen.com/app/settings/email?emailOAuth=failed&provider=google",
    );
  });

  it("uses a distinct correlation cookie for each authorization tab", () => {
    expect(oauthCookieName("tab-one-state")).not.toBe(
      oauthCookieName("tab-two-state"),
    );
  });

  it("drops provider error descriptions before the internal callback", async () => {
    const state = "denied-state";
    const cookieName = oauthCookieName(state)!;
    const fetchSpy = jest.spyOn(global, "fetch").mockResolvedValue(
      new Response(
        JSON.stringify({
          status: "denied",
          provider: "google",
          returnContext: "PERSONAL_SETTINGS",
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      ),
    );
    const request = new NextRequest(
      `https://northwind.toplegen.com/api/email/oauth/callback/google?state=${state}&error=access_denied&error_description=sensitive-provider-payload`,
      {
        headers: {
          cookie: `toplegen_session=session-token; ${cookieName}=correlation-secret`,
        },
      },
    );

    await callback(request, {
      params: Promise.resolve({ provider: "google" }),
    });

    const body = String((fetchSpy.mock.calls[0]![1] as RequestInit).body);
    expect(body).toContain("access_denied");
    expect(body).not.toContain("sensitive-provider-payload");
  });
});

function initiationRequest(
  host: string,
  options: {
    provider?: string;
    ownership?: "personal" | "organization";
    returnContext?: string;
    targetMailbox?: string;
    includeSession?: boolean;
  } = {},
): NextRequest {
  const headers: Record<string, string> = {
    "content-type": "application/x-www-form-urlencoded",
    host,
    origin: `https://${host}`,
    "sec-fetch-site": "same-origin",
    "x-forwarded-host": host,
    "x-forwarded-proto": "https",
  };
  if (options.includeSession !== false) {
    headers.cookie = "toplegen_session=session-token";
  }
  return new NextRequest(`https://${host}/api/email/oauth/initiate`, {
    method: "POST",
    headers,
    body: new URLSearchParams({
      provider: options.provider ?? "google",
      ownership: options.ownership ?? "personal",
      returnContext: options.returnContext ?? "personal-settings",
      ...(options.targetMailbox
        ? { targetMailbox: options.targetMailbox }
        : {}),
    }),
  });
}

function callbackRequest(
  state: string,
  cookieName: string,
  otherTabCookieName?: string,
): NextRequest {
  const cookies = [
    "toplegen_session=session-token",
    `${cookieName}=correlation-secret`,
    `${oauthContextCookieName(cookieName)}=PERSONAL_SETTINGS`,
    ...(otherTabCookieName
      ? [`${otherTabCookieName}=other-correlation`]
      : []),
  ].join("; ");
  return new NextRequest(
    `https://northwind.toplegen.com/api/email/oauth/callback/google?state=${state}&code=provider-secret-code`,
    { headers: { cookie: cookies } },
  );
}
