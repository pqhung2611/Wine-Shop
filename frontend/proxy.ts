import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";

/**
 * Admin UI is not linked anywhere public and does not live at /admin.
 * It is served under a configurable, hard-to-guess path
 * (NEXT_PUBLIC_ADMIN_PATH, default below); direct /admin returns 404.
 * Real security remains backend auth + login lockout.
 */
const ADMIN_PATH = (process.env.NEXT_PUBLIC_ADMIN_PATH || "/hole-quan-tri-7f3k").replace(/\/+$/, "");

export function proxy(request: NextRequest) {
  const { pathname } = request.nextUrl;
  if (pathname === ADMIN_PATH || pathname.startsWith(`${ADMIN_PATH}/`)) {
    const url = request.nextUrl.clone();
    url.pathname = `/admin${pathname.slice(ADMIN_PATH.length)}`;
    const res = NextResponse.rewrite(url);
    res.headers.set("X-Robots-Tag", "noindex, nofollow");
    return res;
  }
  if (pathname === "/admin" || pathname.startsWith("/admin/")) {
    return new NextResponse("Not Found", { status: 404, headers: { "X-Robots-Tag": "noindex, nofollow" } });
  }
  return NextResponse.next();
}

export const config = {
  matcher: ["/((?!_next/static|_next/image|favicon.ico|images/).*)"],
};
