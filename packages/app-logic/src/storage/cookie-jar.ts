/** Only the host-bound spelling identifies a browser session. */
export const HOST_PREFIX = "__Host-";

/** The value in a `name=value; …` string, or `null` when missing or repeated. */
export function cookieFromJar(jar: string, name: string, hostPrefix = HOST_PREFIX): string | null {
  let host: string | null = null;
  for (const part of jar.split(";")) {
    const eq = part.indexOf("=");
    if (eq < 0) continue;
    const key = part.slice(0, eq).trim();
    if (key === `${hostPrefix}${name}`) {
      if (host !== null) return null;
      host = part.slice(eq + 1).trim();
    }
  }
  return host;
}

/** The same read over Next's request or header cookie store. */
export function cookieFromStore(
  store: { get(name: string): { value: string } | undefined },
  name: string,
): string | null {
  return store.get(`${HOST_PREFIX}${name}`)?.value ?? null;
}
