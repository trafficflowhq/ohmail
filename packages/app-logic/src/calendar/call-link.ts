export function verifiedCallLink(value: string | null | undefined): string | null {
  if (!value || !/^https:\/\/[^/]/i.test(value) || /[\s\p{Cc}\\]/u.test(value)) return null;
  try {
    const url = new URL(value);
    return url.protocol === "https:" && !url.username && !url.password ? url.href : null;
  } catch {
    return null;
  }
}
