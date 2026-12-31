/**
 * MAY THIS PHONE PUT A STAGED FILE AT THIS URL — https, a named host (no address literal, no
 * `localhost`), and no credentials in the URL. Anything else ends the send (`staging_refused`).
 */
export function phoneUploadAdmits(url: string): boolean {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return false;
  }
  if (u.protocol !== "https:" || u.username !== "" || u.password !== "") return false;
  const host = u.hostname.toLowerCase();
  if (host.startsWith("[") || /^\d+(\.\d+){3}$/.test(host)) return false;
  if (host === "localhost" || host.endsWith(".localhost")) return false;
  return host.includes(".") && !host.endsWith(".");
}
