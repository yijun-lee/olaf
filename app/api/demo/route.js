import { NextResponse } from "next/server";
import { DemoError, handleDemoRequest } from "../../../lib/demo-server.mjs";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request) {
  try {
    const origin = request.headers.get("origin");
    if (origin) {
      const address = new URL(origin);
      if (!["localhost", "127.0.0.1", "[::1]"].includes(address.hostname) || address.host !== request.headers.get("host")) {
        throw new DemoError("Olaf 데모를 실행한 로컬 주소에서 요청해 주세요.", 403);
      }
    }
    const raw = await request.text();
    if (raw.length > 24_000) throw new DemoError("요청이 너무 깁니다.", 413);
    let body;
    try {
      body = JSON.parse(raw);
    } catch {
      throw new DemoError("요청 형식을 확인해 주세요.", 400);
    }
    const response = await handleDemoRequest(body);
    return NextResponse.json(response, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    if (!(error instanceof DemoError)) console.error("Olaf demo request failed", error);
    const message = error instanceof DemoError ? error.message : "현재 요청을 처리할 수 없어요.";
    return NextResponse.json({ error: message }, { status: error instanceof DemoError ? error.status : 500 });
  }
}
