import { cookies } from "next/headers";
import { NextResponse } from "next/server";
import { ApiError, apiFetch } from "@/lib/api";
import { PORTAL_SESSION_COOKIE_NAME } from "@/lib/session";

async function getToken() {
  const store = await cookies();
  return store.get(PORTAL_SESSION_COOKIE_NAME)?.value;
}

function apiErrorResponse(error: ApiError) {
  return NextResponse.json(error.payload, { status: error.status });
}

export async function GET() {
  const token = await getToken();
  if (!token) {
    return NextResponse.json({ message: "Unauthorized" }, { status: 401 });
  }

  try {
    const result = await apiFetch<unknown>("/portal/api/v1/tokens", {
      headers: { Authorization: `Bearer ${token}` },
    });
    return NextResponse.json(result);
  } catch (error) {
    if (error instanceof ApiError) {
      return apiErrorResponse(error);
    }
    return NextResponse.json(
      { message: "Failed to load portal API tokens" },
      { status: 500 },
    );
  }
}

export async function POST(request: Request) {
  const token = await getToken();
  if (!token) {
    return NextResponse.json({ message: "Unauthorized" }, { status: 401 });
  }

  const body = await request.json().catch(() => null);

  try {
    const result = await apiFetch<unknown>("/portal/api/v1/tokens", {
      method: "POST",
      headers: { Authorization: `Bearer ${token}` },
      body: JSON.stringify(body ?? {}),
    });
    return NextResponse.json(result);
  } catch (error) {
    if (error instanceof ApiError) {
      return apiErrorResponse(error);
    }
    return NextResponse.json(
      { message: "Failed to create portal API token" },
      { status: 500 },
    );
  }
}
