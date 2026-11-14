import { NextRequest, NextResponse } from "next/server";
import { getServerApiUrl } from "@/lib/api";
import { applyConfidentialHeaders, isTrustedInitiation, sessionToken } from "../../email/oauth/_shared";

interface PolicyPatch {
  expectedPolicyHash: string;
  confidenceThreshold: number;
  falseSkuPatterns: string[];
}

function validPatch(value: unknown): value is PolicyPatch {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const body = value as Record<string, unknown>;
  if (Object.keys(body).length !== 3 || typeof body.expectedPolicyHash !== "string" || !/^[a-f0-9]{64}$/.test(body.expectedPolicyHash) ||
      typeof body.confidenceThreshold !== "number" || !Number.isFinite(body.confidenceThreshold) || body.confidenceThreshold < 0 || body.confidenceThreshold > 1 ||
      !Array.isArray(body.falseSkuPatterns) || body.falseSkuPatterns.length > 50) return false;
  let total = 0;
  return body.falseSkuPatterns.every((pattern: unknown) => {
    if (typeof pattern !== "string") return false;
    const length = Array.from(pattern.normalize("NFC").trim().toLowerCase().normalize("NFC")).length;
    total += length;
    return length > 0 && length <= 160 && total <= 8000;
  });
}

function json(body: Record<string, unknown>, status: number) {
  const response = NextResponse.json(body, { status });
  applyConfidentialHeaders(response);
  return response;
}

async function proxy(request: NextRequest, method: "GET" | "PATCH") {
  if (method === "PATCH" && !isTrustedInitiation(request))
    return json({ code: "EMAIL_MUTATION_ORIGIN_INVALID", message: "Request origin is invalid" }, 403);
  const token = sessionToken(request);
  if (!token) return json({ message: "Unauthorized" }, 401);
  let body: PolicyPatch | undefined;
  if (method === "PATCH") {
    if (request.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase() !== "application/json")
      return json({ message: "JSON request required" }, 415);
    let parsed: unknown;
    try { parsed = await request.json(); } catch { return json({ message: "Invalid policy" }, 400); }
    if (!validPatch(parsed)) return json({ message: "Invalid policy" }, 400);
    body = parsed;
  }
  try {
    // Exactly one request: a lost acknowledgement may already have committed.
    const upstream = await fetch(`${getServerApiUrl()}/settings/email-extraction`, {
      method, headers: { Authorization: `Bearer ${token}`, ...(body ? { "Content-Type": "application/json" } : {}) },
      ...(body ? { body: JSON.stringify(body) } : {}), cache: "no-store", redirect: "manual", signal: AbortSignal.timeout(15_000),
    });
    const response = new NextResponse(await upstream.text(), { status: upstream.status, headers: { "Content-Type": "application/json" } });
    applyConfidentialHeaders(response);
    return response;
  } catch {
    return json({ code: "EMAIL_EXTRACTION_POLICY_UNAVAILABLE", message: "Matching settings are temporarily unavailable" }, 503);
  }
}

export function GET(request: NextRequest) { return proxy(request, "GET"); }
export function PATCH(request: NextRequest) { return proxy(request, "PATCH"); }
