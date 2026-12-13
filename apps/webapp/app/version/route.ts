import { NextResponse } from "next/server";
import { buildToken } from "@ohmail/app-logic/doors/app-update";

/** Tabs and the deployment check compare the same digest baked into this web build. */
export const runtime = "nodejs";
/* Never prerendered and never cached: a cached answer is the answer of the build that was
   serving when it was cached, which is precisely the build the reader is trying to notice has
   been replaced. */
export const dynamic = "force-dynamic";

export function GET(): Response {
  return NextResponse.json(
    { build: process.env.NEXT_PUBLIC_RELEASE_DIGEST ?? buildToken(process.env.NEXT_PUBLIC_APP_VERSION, "dev") },
    { headers: { "cache-control": "no-store, max-age=0" } },
  );
}
