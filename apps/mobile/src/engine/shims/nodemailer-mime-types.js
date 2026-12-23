"use strict";

/**
 * nodemailer's `lib/mime-funcs/mime-types.js` over libmime's table. The two libraries carry the same thousand rows but
 * three, and this artifact needs libmime's anyway, so it ships the rows once (about 85 KB). The functions are
 * nodemailer's; the bundle test compares every row and answer with the real module.
 */
const path = require("path");
const { list, extensions } = require("libmime/lib/mimetypes.js");

/** Where nodemailer's rows differ from libmime's. */
const TYPES = { "application/geo+json": "geojson", "application/x-bytecode.python": "pyc" };
const EXTENSIONS = { geojson: "application/geo+json", pyc: "application/x-bytecode.python" };
const NOT_HERE = "applicaiton/x-bytecode.python"; // libmime's own spelling of the row above

const first = (value) => (Array.isArray(value) ? value[0] : value);
const read = (own, table, key) =>
  Object.hasOwn(own, key) ? own[key] : Object.hasOwn(table, key) ? first(table[key]) : undefined;

module.exports = {
  detectMimeType(filename) {
    if (!filename) return "application/octet-stream";
    const parsed = path.parse(filename);
    const extension = (parsed.ext.substr(1) || parsed.name || "").split("?").shift().trim().toLowerCase();
    return read(EXTENSIONS, extensions, extension) ?? "application/octet-stream";
  },

  detectExtension(mimeType) {
    if (!mimeType) return "bin";
    const parts = mimeType.toLowerCase().trim().split("/");
    const root = parts.shift().trim();
    const type = `${root}/${parts.join("/").trim()}`;
    const known = type === NOT_HERE ? undefined : read(TYPES, list, type);
    return known ?? (root === "text" ? "txt" : "bin");
  },
};
