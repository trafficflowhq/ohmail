import type { Metadata, Viewport } from "next";
import type { ReactNode } from "react";
import { headers } from "next/headers";
import { getTranslations } from "next-intl/server";
import { LocaleShell } from "./LocaleShell";
import { AppearanceBoot, DeferredProductStyles, ProductStyles, Providers } from "./providers";
import { SELF_HOST_BUILD } from "../self-host-marketing";
import { faceMirrorOwner } from "../shell/face-mirror";
import { FIRST_PAGE_LOCALE_HEADER, FIRST_PAGE_OWNER_HEADER, RESUME_COOKIE, claimsSession } from "../session-gate";
import { cookieFromJar } from "@ohmail/app-logic/storage/cookie-jar";
import { DEFAULT_LOCALE, normalizeLocale, localeFromProductRequest } from "../shell/locale";
import { loadCatalog } from "../../i18n/catalog";
import { firstScreenCatalog } from "../../i18n/first-screen";
import { bootstrapScript } from "../bootstrap-script";
import { buildFilesScript } from "./files-again";
import { showMailboxOpening } from "./mailbox/show-opening";

/*
 * The other root layout of the single-origin app — see `(marketing)/layout.tsx` for why there are
 * two. Everything under `(product)` renders inside this <html>: `/login`, `/join`, and
 * `mailbox/page.tsx`, which is what a signed-in `/` becomes after `middleware.ts` rewrites it.
 * Product styles are loaded here or with the mailbox, so the marketing page never carries them. `app.css` stays at
 * `app/app.css` rather than moving in beside this file because `apps/desktop` imports it verbatim
 * (`src/main.tsx`) and `scripts/publish-desktop.mjs` copies it by path into the public mirror — the
 * route files moved into this group, the shared shell did not.
 */

/* The "oh." mark — the same asset set the marketing group declares, out of the
   same public/ (design/icon/oh, copied by `npm run sync` in design/). Declared
   twice because there is no shared root layout to declare it once; see the note
   in `(marketing)/layout.tsx` for why the .ico is first and why favicon.svg
   carries the small-size cut. */
const ICONS: Metadata["icons"] = {
  icon: [
    { url: "/favicon.ico", sizes: "16x16 32x32 48x48" },
    { url: "/favicon.svg", type: "image/svg+xml" },
    { url: "/icon-192.png", type: "image/png", sizes: "192x192" },
    { url: "/icon-512.png", type: "image/png", sizes: "512x512" },
  ],
  apple: [{ url: "/apple-touch-icon.png", sizes: "180x180", type: "image/png" }],
};

/** The `t` these two need — `getTranslations`' return, narrowed to the one call shape used. */
type Translate = (key: string) => string;

/* Unfurl cards and search indexing are two different decisions. `noindex` keeps the app shell out
   of search results — under one origin the only thing that does: `/` serves the marketing page to a
   crawler (never signed in, so it gets the indexable metadata) and this shell to a session. A paste
   into Slack or a mail thread is anonymous too and gets the landing's 1200×630 card. So: a
   `summary` card, not `summary_large_image` — the landing owns the big og.png because the landing is
   the thing being sold; this is the app you already decided to use, and the honest card is the
   "oh." tile at icon size plus the name and one line. Lifted out of the return so the self-host
   arm can omit the pair whole — see `generateMetadata`. The URLs stay relative; `metadataBase`
   resolves them, and the build with no `metadataBase` has nothing to resolve. */
const OPEN_GRAPH = (t: Translate): Metadata["openGraph"] => ({
  title: t("title"),
  description: t("description"),
  url: "/",
  siteName: "ohmail",
  type: "website",
  images: [{ url: "/icon-512.png", width: 512, height: 512, alt: t("ogAlt") }],
});

const TWITTER_CARD = (t: Translate): Metadata["twitter"] => ({
  card: "summary",
  title: t("title"),
  description: t("description"),
  images: ["/icon-512.png"],
});

export async function generateMetadata(): Promise<Metadata> {
  /* The app shell's head is English, as it has always been: `generateMetadata` runs
     independently of the layout body below, so it cannot use the cookie locale that body
     resolves, and an implicit lookup would fall through to the request config's `headers()`
     read for the same answer. Naming it makes today's behaviour the stated one. */
  const t = await getTranslations({ locale: DEFAULT_LOCALE, namespace: "meta" });

  /* A self-hosted install has no unfurl card, and must not borrow ours. The `openGraph`/`twitter`
   * URLs are relative and `metadataBase` (pinned to `https://ohmail.app`) turns them absolute, so an
   * operator's own sign-in page shipped `og:url` naming OUR address and images pointing at OUR
   * server — measured on a built self-host bundle. The card claims our address for a server somebody
   * else runs, and every unfurl fetches an image FROM US: a live dependency on our origin inside an
   * install whose whole point is not having one, and a request that tells us the link was shared.
   * `metadataBase` cannot simply be corrected — the web container is not told its own public origin.
   * So the self-host build emits no card at all: the shell is already `noindex`, and a generic
   * unfurl is the honest result for a private mail server. `metadataBase` goes with it.
   */
  const card: Metadata = SELF_HOST_BUILD ? {} : {
    metadataBase: new URL("https://ohmail.app"),
    openGraph: OPEN_GRAPH(t),
    twitter: TWITTER_CARD(t),
  };

  return {
    ...card,
    title: t("title"),
    description: t("description"),
    icons: ICONS,
    robots: { index: false, follow: false },
  };
}

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  interactiveWidget: "resizes-content",
  colorScheme: "light dark",
  /* the canvas tokens — the browser chrome matches the tile the icon sits on */
  themeColor: [
    { media: "(prefers-color-scheme: light)", color: "#fbfaf9" },
    { media: "(prefers-color-scheme: dark)", color: "#0e0b08" },
  ],
};

export default async function RootLayout({ children }: { children: ReactNode }) {
  /*
   * The locale, resolved here rather than in `i18n/request.ts`: that config is shared with the
   * `(marketing)` group, a static prerender that must stay CDN-cacheable — a cookie read there
   * would turn the landing into a function. This group is already dynamic (it reads `headers()` for
   * the nonce), so the cookie comes out of that same header bag — one dynamic API instead of two.
   * Anonymous credential screens use the browser's first supported language when no cookie exists.
   * The full session's language takes precedence over this browser's last choice. Without
   * an account preference, a signed-in request still ignores Accept-Language.
   */
  const h = await headers();
  const confirmedOwner = h.get(FIRST_PAGE_OWNER_HEADER);
  const sessionLocale = confirmedOwner ? normalizeLocale(h.get(FIRST_PAGE_LOCALE_HEADER)) : null;
  const locale = sessionLocale
    ?? localeFromProductRequest(h.get("cookie"), h.get("accept-language"), claimsSession(h.get("cookie")));
  /* The first screen's cut, not the catalogue: this document is `no-store` and re-sent on every
     load, while the rest is a hashed chunk `LocaleShell` loads once and the browser keeps. */
  const messages = firstScreenCatalog(await loadCatalog(locale));
  /*
   * The CSP nonce for the boot scripts this group writes by hand. `middleware.ts` mints it, puts it on the
   * response's CSP, the request's (so Next stamps its own RSC bootstrap scripts) and on `x-nonce` — which is this;
   * Next cannot reach a hand-written `<script>`, so the theme boot carries it explicitly or first paint is a blocked
   * script and a flash of the wrong theme. Reading `headers()` opts the whole group into dynamic rendering — the
   * intended trade: everything under `(product)` is the mail client or a credential screen, never CDN material; the
   * marketing group stays a static prerender, which is why it cannot have a nonce and why `app/security-headers.ts`
   * splits the policy by surface. `?? undefined`: on a request middleware did not mark, the attribute is omitted and
   * the baseline `'unsafe-inline'` covers the script — never `nonce=""`, which would match nothing.
   */
  const nonce = h.get("x-nonce") ?? undefined;
  const firstPage = h.get("x-ohmail-first-page");
  const deferLinuxFace = firstPage === "now" || firstPage === "wait" || firstPage === "resume";
  const cookie = h.get("cookie") ?? "";
  const requestOwner = faceMirrorOwner(cookie);
  const owner = firstPage === "now" && confirmedOwner === requestOwner ? confirmedOwner : null;
  // A cross-site visit can reach the resume screen without sending the Strict owner cookie.
  // The boot script can still match the live cookie to the saved appearance in the browser.
  const rememberedOwner = firstPage === "resume" || (firstPage === "wait" && cookieFromJar(cookie, RESUME_COOKIE) !== null)
    ? requestOwner : undefined;
  const deferProductStyles = showMailboxOpening(h);
  const program = process.env.TF_WEB_BOOTSTRAP === "1" && nonce && owner ? bootstrapScript() : "";
  const appearance = <AppearanceBoot nonce={nonce} deferLinuxFace={deferLinuxFace} owner={owner} rememberedOwner={rememberedOwner} />;
  return (
    <html lang={locale} suppressHydrationWarning>
      <head>
        <script nonce={nonce} dangerouslySetInnerHTML={{ __html: buildFilesScript() }} />
        {program ? <><script nonce={nonce} dangerouslySetInnerHTML={{ __html: program }} />{appearance}</> : appearance}
      </head>
      <body className="mo-canvas app-body today" style={{ backgroundColor: "var(--ground)", margin: 0 }}>
        {deferProductStyles ? null : <ProductStyles />}
        <LocaleShell initialLocale={locale} initialMessages={messages}>
          <Providers
            nonce={nonce}
            deferLinuxFace={deferLinuxFace}
            owner={owner}
            rememberedOwner={rememberedOwner}
            sessionClaimed={claimsSession(cookie)}
          >
            {children}
          </Providers>
        </LocaleShell>
        {deferProductStyles ? <DeferredProductStyles /> : null}
      </body>
    </html>
  );
}
