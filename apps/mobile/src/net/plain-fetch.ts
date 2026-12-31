/** The native transport that adds nothing of its own and keeps its word to refuse a redirect. */
export async function plainFetch(url: string, init?: unknown): Promise<Response> {
  const { fetch } = await import("expo/fetch");
  return fetch(url, init as Parameters<typeof fetch>[1]);
}
