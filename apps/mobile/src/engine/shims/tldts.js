/**
 * THE LIST OF PUBLIC DOMAIN ENDINGS, REFUSED — imported at module scope by the sign-in origins check
 * (`packages/services/src/auth/origins.ts`), which asks it about a server's public name.
 *
 * The phone's engine builds that configuration once, for `localhost`, and the check answers a loopback
 * host before it needs the list (about 160 KB). A phone serves nobody under a public name; the refusal
 * says so if one is ever asked about.
 */
"use strict";

function parse(host) {
  throw new Error(`this app serves no public address, so it carries no list of domain endings (asked for ${host})`);
}

module.exports = { parse };
