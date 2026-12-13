import { NextResponse, type NextRequest } from "next/server";
import { API_BASE } from "../routes.mjs";

export const WEB_CLIENT_IP = "x-ohmail-client-ip";
let warnedUnsignedApi = false;
const HOP_BY_HOP_HEADERS = [
  "connection", "keep-alive", "proxy-authenticate", "proxy-authorization", "proxy-connection",
  "te", "trailer", "transfer-encoding", "upgrade",
];

export function isApiPath(pathname: string): boolean {
  const lower = pathname.toLowerCase();
  return lower === API_BASE || lower.startsWith(`${API_BASE}/`);
}

/** Send the proof and the external destination in the same middleware rewrite. */
export async function forwardApi(request: NextRequest, routed: string, origin: string | null): Promise<NextResponse | null> {
  const secret = process.env.TF_WEB_CLIENT_IP_SECRET?.trim();
  // Vercel sets x-real-ip at its edge to the connecting address; its own ipAddress() helper reads the same header.
  const address = request.headers.get("x-real-ip");
  const firstAddress = address?.split(",", 1)[0]?.trim();
  const ip = firstAddress && /^[0-9a-fA-F:.]{1,45}$/.test(firstAddress) ? firstAddress : undefined;
  if (!secret || secret.length < 32 || !ip || !origin) {
    if (!warnedUnsignedApi) {
      warnedUnsignedApi = true;
      const missing = [(!secret || secret.length < 32) && "secret", !ip && "address header", !origin && "destination"].filter(Boolean).join(", ");
      console.warn(`Web client address proof missing input: ${missing}`);
    }
    // Without a configured signer, preserve the scrubbed rewrite used by earlier hosts.
    if (secret && /^\/api\/auth\/(?:login|desktop-approval(?!\/claim(?:\/|$)))(?:\/|$)/i.test(routed)) {
      return NextResponse.json({ error: { code: "sign_in_unavailable" } }, { status: 503 });
    }
    return null;
  }

  const bytes = new TextEncoder();
  const key = await crypto.subtle.importKey("raw", bytes.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const payload = `${ip};${Math.floor(Date.now() / 1000)}`;
  const mac = new Uint8Array(await crypto.subtle.sign("HMAC", key, bytes.encode(payload)));
  const hex = Array.from(mac, (byte) => byte.toString(16).padStart(2, "0")).join("");
  const headers = new Headers(request.headers);
  // Let the rewrite set the upstream Host and manage the new connection.
  const connectionOptions = (headers.get("connection") ?? "").toLowerCase().split(",").map((name) => name.trim());
  for (const name of request.headers.keys()) {
    if (name !== "content-length" && connectionOptions.includes(name)) headers.delete(name);
  }
  for (const name of HOP_BY_HOP_HEADERS) headers.delete(name);
  headers.delete("host");
  headers.set(WEB_CLIENT_IP, `${payload};${hex}`);

  const { pathname, search } = request.nextUrl;
  const destination = new URL(origin);
  // Keep the original escapes in an API path. When only the decoded path matched, encode
  // its segments again before assigning it. Assigning pathname keeps the origin fixed.
  destination.pathname = isApiPath(pathname)
    ? pathname.slice(API_BASE.length)
    : routed.slice(API_BASE.length).split("/").map(encodeURIComponent).join("/");
  destination.search = search;
  return NextResponse.rewrite(destination, { request: { headers } });
}
