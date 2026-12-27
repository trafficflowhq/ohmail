/** An id spelled for an attribute selector (the page's own escape where it has one). */
export const escapeId = (id: string): string =>
  typeof CSS !== "undefined" && typeof CSS.escape === "function"
    ? CSS.escape(id)
    : id.replace(/["\\]/g, "\\$&");
