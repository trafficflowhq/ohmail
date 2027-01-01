import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, expect, it, vi } from "vitest";
import { AppearanceBoot } from "../app/(product)/providers";
import { buildFilesScript } from "../app/(product)/files-again";
import layout from "../app/(product)/layout";

vi.mock("next/headers", () => ({
  headers: async () => new Headers({
    "x-nonce": "fixture",
    "x-ohmail-first-page": "now",
    "x-ohmail-first-page-owner": "reader",
    cookie: "tf_owner=reader; __Host-tf_owner=reader",
  }),
}));
vi.mock("next-intl/server", () => ({ getTranslations: vi.fn() }));

afterEach(() => vi.unstubAllEnvs());

async function head(value?: string, base = "/api") {
  vi.stubEnv("TF_WEB_BOOTSTRAP", value);
  vi.stubEnv("NEXT_PUBLIC_API_BASE", base);
  const tree = await layout({ children: null });
  return renderToStaticMarkup(tree.props.children[0]);
}

// This is the complete signed-in head from the product layout before the new read. The line that fetches broken-off
// files again stands first: what fails before it ran is harder to find.
const original = () => renderToStaticMarkup(
  <head>
    <script nonce="fixture" dangerouslySetInnerHTML={{ __html: buildFilesScript() }} />
    <AppearanceBoot nonce="fixture" deferLinuxFace owner="reader" />
  </head>,
);

it.each([undefined, "", "  ", "0"])("keeps the original signed-in head with switch %s", async value => {
  expect((await head(value)) === original()).toBe(true);
});

it("omits the empty element on a web without the same-origin API", async () => {
  expect((await head("1", "")) === original()).toBe(true);
});

it("runs the early read once under the document nonce only while enabled", async () => {
  const markup = await head("1");
  const scripts = markup.match(/<script[^>]*>[^]*?<\/script>/g) ?? [];
  const start = scripts.filter(source => source.includes("ohmailEarlyPage"));
  expect(start.length).toBe(1);
  expect(start[0]?.startsWith('<script nonce="fixture">')).toBe(true);
  expect(markup.replace(start[0]!, "") === original()).toBe(true);
  expect((await head()) === original()).toBe(true);
});
