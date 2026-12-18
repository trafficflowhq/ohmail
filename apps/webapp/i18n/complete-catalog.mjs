import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { fillOver } from "../../../packages/app/src/text/fill.ts";

// Webpack runs this for both the server and the browser. Watch the fallback input too.
export default function completeCatalog(source) {
  const english = fileURLToPath(new URL("../messages/en.json", import.meta.url));
  this.addDependency(english);
  return JSON.stringify(fillOver(JSON.parse(readFileSync(english, "utf8")), JSON.parse(source)));
}
