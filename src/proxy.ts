import { NextResponse, type NextRequest } from "next/server";
import { decrypt, SESSION_COOKIE } from "@/server/session";

// Only prefilter admin pages. The login page can check the database before
// redirecting, so stale cookies for disabled accounts never create a loop.
export async function proxy(req: NextRequest) {
  const session = await decrypt(req.cookies.get(SESSION_COOKIE)?.value);
  if (session?.role !== "admin") return NextResponse.redirect(new URL("/login", req.nextUrl));
  return NextResponse.next();
}

export const config = { matcher: ["/admin/:path*"] };
