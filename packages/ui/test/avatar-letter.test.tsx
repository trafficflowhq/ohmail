import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { Avatar } from "../src/base/Primitives/Avatar.js";

it.each([
  ["'Anna Beispiel'", "A"],
  ["…", "X"],
  ["—李", "李"],
  ["!٢", "٢"],
])("draws a letter or number for %s", (name, letter) => {
  expect(renderToStaticMarkup(<Avatar name={name} address="x@example.com" />)).toContain(`>${letter}<`);
});
