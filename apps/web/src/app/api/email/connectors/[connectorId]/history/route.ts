import { NextRequest, NextResponse } from "next/server";
import { connectorMutation, validConnectorId } from "../../_shared";

export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ connectorId: string }> },
) {
  const { connectorId } = await params;
  if (!validConnectorId(connectorId)) {
    return NextResponse.json(
      { message: "Email connector not found" },
      { status: 404 },
    );
  }
  return connectorMutation(
    request,
    `/email/connectors/${encodeURIComponent(connectorId)}/history`,
    "POST",
  );
}
