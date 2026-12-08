import { NextResponse } from "next/server";
import { adminBrowserOriginAuthorized, adminRequestAuthorized, requestIsHttps } from "../../../lib/admin-auth.mjs";
import { roles } from "../../../lib/demo-protocol.mjs";
import { DemoError, handleDemoRequest, runtimeConfig } from "../../../lib/demo-server.mjs";
import { StoreError } from "../../../lib/demo-store.mjs";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

const headers = { "Cache-Control": "no-store" };

export function GET() {
  return NextResponse.json(runtimeConfig(), { headers });
}

function checkOrigin(request) {
  const origin = request.headers.get("origin");
  const hosted = runtimeConfig().walletMode === "phantom";
  if (origin || hosted) {
    const loopback = origin && /^https?:\/\/(?:localhost|127\.0\.0\.1|\[::1\])(?::\d{1,5})?$/.test(origin);
    if ((!hosted && !loopback) || !adminBrowserOriginAuthorized(request)) {
      throw new DemoError("Olaf 데모를 연 사이트에서 다시 시도해 주세요.", 403);
    }
  }
  return origin;
}

export async function POST(request) {
  try {
    const origin = checkOrigin(request);
    const raw = await request.text();
    if (raw.length > 24_000) throw new DemoError("요청이 너무 깁니다.", 413);
    let body;
    try {
      body = JSON.parse(raw);
    } catch {
      throw new DemoError("요청 형식을 확인해 주세요.", 400);
    }
    if (!roles.includes(body?.role)) throw new DemoError("데모 역할을 선택해 주세요.");
    if (body.role === "admin" && !adminRequestAuthorized(request)) {
      throw new DemoError("관리자 로그인이 필요합니다.", 401);
    }
    const secure = requestIsHttps(request);
    const cookieName = `${secure ? "__Host-" : ""}olaf-wallet-${body.role}`;
    const walletToken = request.cookies.get(cookieName)?.value;
    const { walletCookie, ...data } = await handleDemoRequest(body, { origin, walletToken });
    const response = NextResponse.json(data, { headers });
    if (walletCookie) response.cookies.set(cookieName, walletCookie.token, {
      path: "/", httpOnly: true, sameSite: "strict", secure, maxAge: walletCookie.maxAge,
    });
    return response;
  } catch (error) {
    const expected = error instanceof DemoError || error instanceof StoreError;
    if (!expected) console.error("Olaf demo request failed", error?.name, error?.code);
    const message = expected ? error.message : "현재 요청을 처리할 수 없어요.";
    return NextResponse.json({ error: message }, { status: expected ? error.status : 500, headers });
  }
}
