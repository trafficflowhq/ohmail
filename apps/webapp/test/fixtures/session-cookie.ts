import { browserCookiePrefix } from "@ohmail/app-logic/storage/owner-cookie";
import { cookieFromJar } from "@ohmail/app-logic/storage/cookie-jar";

export function setSessionCookie(name: string, value: string | null): void {
  const prefix = browserCookiePrefix();
  const secure = prefix ? "; Secure" : "";
  const expiry = value === null ? "; Max-Age=0" : "";
  document.cookie = `${prefix}${name}=${value ?? ""}; Path=/${secure}${expiry}`;
  if (cookieFromJar(document.cookie, name, prefix) !== value) {
    throw new Error("The browser discarded a session cookie change");
  }
}
