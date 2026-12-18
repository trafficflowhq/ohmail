import { isIP } from "node:net";

// Literal hosts only. A DNS answer must never be able to change between validation and a write.
function privateHost(host: string) {
  if (host === "[::1]" || host === "localhost") return true;
  if (isIP(host) !== 4) return false;
  const [first, second] = host.split(".").map(Number);
  return (
    first === 127 ||
    first === 10 ||
    (first === 192 && second === 168) ||
    (first === 172 && second! >= 16 && second! <= 31)
  );
}

export function privatePreview(api: string, database: string): boolean {
  try {
    const a = new URL(api);
    const d = new URL(database);
    const authority = database.split("://")[1]?.split("/")[0] ?? "";
    const parts = authority.split("@");
    if (parts.length > 2 || parts.at(-1) !== d.host) return false;
    // The database driver can treat query options or a host list as another destination.
    return (
      ["http:", "https:"].includes(a.protocol) &&
      !a.username &&
      !a.password &&
      ["postgres:", "postgresql:"].includes(d.protocol) &&
      !/[?,#\\\s]/.test(database) &&
      !a.search &&
      !a.hash &&
      privateHost(a.hostname) &&
      privateHost(d.hostname)
    );
  } catch {
    return false;
  }
}
