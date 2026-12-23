/**
 * `path`, answered: the POSIX half of Node's module, the half every caller in this engine is written
 * for. It works on names and never touches a disk, so there is nothing here to refuse. It used to
 * throw like the other absent modules, and the mail splitter reads the type of an attachment from
 * its file name with `parse()`, inside a timer: a letter with such a part closed the app.
 *
 * Every member the bundle calls is here and answers what Node answers
 * (`test/path-standin-answers-the-bundle.test.ts` reads the calls out of the artifact and compares
 * the answers). Opening the file a path names is still refused, by `fs`.
 */
"use strict";

function text(value) {
  if (typeof value === "string") return value;
  throw new TypeError(`The "path" argument must be of type string. Received ${value === null ? "null" : typeof value}`);
}

const isAbsolute = (path) => text(path).startsWith("/");

function normalize(path) {
  const root = isAbsolute(path) ? "/" : "";
  const kept = [];
  for (const part of path.split("/")) {
    if (part === "" || part === ".") continue;
    if (part !== "..") kept.push(part);
    else if (kept.length > 0 && kept[kept.length - 1] !== "..") kept.pop();
    else if (!root) kept.push(part);
  }
  const body = kept.join("/") || (root ? "" : ".");
  return root + body + (body && path.endsWith("/") ? "/" : "");
}

const join = (...paths) => normalize(paths.filter((path) => text(path) !== "").join("/"));

function parse(path) {
  const root = isAbsolute(path) ? "/" : "";
  let end = path.length;
  while (end > root.length && path[end - 1] === "/") end--;
  const start = end > root.length ? path.lastIndexOf("/", end - 1) + 1 : root.length;
  const base = path.slice(start, end);
  const dot = base === ".." ? 0 : Math.max(base.lastIndexOf("."), 0);
  const ext = dot === 0 ? "" : base.slice(dot);
  return { root, dir: start > 1 ? path.slice(0, start - 1) : start === 1 ? "/" : "", base, ext, name: base.slice(0, base.length - ext.length) };
}

function basename(path, suffix) {
  const { base } = parse(path);
  if (suffix === undefined || suffix === "") return base;
  if (text(suffix) === path) return "";
  return base !== suffix && base.endsWith(suffix) ? base.slice(0, -suffix.length) : base;
}

const extname = (path) => parse(path).ext;

function dirname(path) {
  const { root, dir, base } = parse(path);
  if (base === "") return root || ".";
  return dir === "/" && path.startsWith("//") ? "//" : dir || ".";
}

module.exports = { basename, delimiter: ":", dirname, extname, isAbsolute, join, normalize, parse, sep: "/" };
