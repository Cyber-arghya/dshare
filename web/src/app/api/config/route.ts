import { NextRequest, NextResponse } from "next/server";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  const configured =
    process.env.API_URL?.trim().replace(/\/$/, "") ||
    process.env.NEXT_PUBLIC_API_URL?.trim().replace(/\/$/, "");
  if (configured) {
    return NextResponse.json({ apiUrl: configured });
  }
  const proto = req.headers.get("x-forwarded-proto") || "http";
  const host = req.headers.get("host") || "localhost";
  const hostname = host.split(":")[0];
  const apiPort = process.env.API_PORT?.trim() || "4321";
  return NextResponse.json({ apiUrl: `${proto}://${hostname}:${apiPort}` });
}
