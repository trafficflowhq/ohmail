import { execFileSync } from "node:child_process";
import { createServer, type Server } from "node:https";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { getCACertificates, setDefaultCACertificates } from "node:tls";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { answerCloudProbe } from "../src/cloud-probe.js";
import { cloudConfigFromEnv } from "../src/main.js";
import { createTailnetFetch, doorFetch, tailnetAddresses } from "../src/tailnet-fetch.js";

/**
 * A PAIRED COMPUTER'S TAILNET NAME, and which of its addresses is dialled. A name that was ever
 * published with Tailscale Funnel also has a public record, and that address is a relay: it accepts
 * the connection and hangs up. The system resolver may answer with both, or with the relay alone.
 */
const NAME = "studio.example-net.ts.net";
const RELAY = "2a00:db00::1";
const TAILNET = "100.101.102.103";

const nobody = async (): Promise<string[]> => [];
const says = (...addresses: string[]) => async (): Promise<string[]> => addresses;
const unknownName = async (): Promise<string[]> => {
  throw Object.assign(new Error("getaddrinfo ENOTFOUND"), { code: "ENOTFOUND" });
};

describe("which address a tailnet name is dialled at", () => {
  it("keeps the tailnet address and drops the public relay the system also answered with", async () => {
    expect(await tailnetAddresses(NAME, { system: says(RELAY, TAILNET), tailscale: nobody })).toEqual([TAILNET]);
  });

  it("follows the system for an address on the person's own network, a hosts entry included", async () => {
    const tailscale = vi.fn(nobody);
    expect(await tailnetAddresses(NAME, { system: says("192.168.1.20"), tailscale })).toEqual(["192.168.1.20"]);
    expect(tailscale).not.toHaveBeenCalled();
  });

  it("asks Tailscale's own resolver when the system knows only the public relay", async () => {
    expect(await tailnetAddresses(NAME, { system: says(RELAY), tailscale: says(TAILNET) })).toEqual([TAILNET]);
  });

  it("asks it too when the system does not know the name at all", async () => {
    expect(await tailnetAddresses(NAME, { system: unknownName, tailscale: says(TAILNET) })).toEqual([TAILNET]);
  });

  it("takes nothing but a tailnet address from that resolver", async () => {
    expect(await tailnetAddresses(NAME, { system: says(RELAY), tailscale: says("203.0.114.9", "192.168.1.1") }))
      .toEqual([RELAY]);
  });

  it("leaves the system's answer, or its refusal, standing when Tailscale says nothing", async () => {
    expect(await tailnetAddresses(NAME, { system: says(RELAY), tailscale: nobody })).toEqual([RELAY]);
    await expect(tailnetAddresses(NAME, { system: unknownName, tailscale: nobody })).rejects.toThrow("ENOTFOUND");
  });
});

/* The suite lets nothing leave this computer, so the name here is one it admits; which address it is
   dialled at still comes from the resolvers handed in. */
const HERE = "localhost";

describe("the connection to it", () => {
  let ca = "";
  let server: Server;
  let port = 0;
  const asked: string[] = [];

  beforeAll(async () => {
    /* The key and its certificate, both on standard output. */
    const pem = execFileSync("openssl", ["req", "-x509", "-newkey", "ec", "-pkeyopt", "ec_paramgen_curve:prime256v1",
      "-nodes", "-keyout", "-", "-out", "-", "-days", "2", "-subj", `/CN=${HERE}`, "-addext", `subjectAltName=DNS:${HERE}`],
    { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
    ca = pem.slice(pem.indexOf("-----BEGIN CERTIFICATE-----"));
    server = createServer({ key: pem, cert: ca }, (req, res) => {
      asked.push(`${req.method} ${req.url} ${req.headers.host}`);
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ product: "ohmail", flavor: "desktop-host" }));
    });
    await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
    port = (server.address() as AddressInfo).port;
  });
  afterAll(async () => {
    server.closeAllConnections();
    await new Promise((done) => server.close(done));
  });

  const here = { system: says(RELAY, "127.0.0.1"), tailscale: nobody };

  it("reaches the computer by its name, past the relay", async () => {
    const res = await createTailnetFetch(here, { ca })(`https://${HERE}:${port}/hello`);
    expect(await res.json()).toEqual({ product: "ohmail", flavor: "desktop-host" });
    expect(asked).toContain(`GET /hello ${HERE}:${port}`);
  });

  it("still refuses a certificate no authority vouches for", async () => {
    await expect(createTailnetFetch(here)(`https://${HERE}:${port}/hello`))
      .rejects.toMatchObject({ code: "DEPTH_ZERO_SELF_SIGNED_CERT" });
  });

  it("trusts the public authorities alone, never one a person installed for their own server", async () => {
    const before = getCACertificates("default");
    /* What the shell's NODE_EXTRA_CA_CERTS does to a whole engine. */
    setDefaultCACertificates([...before, ca]);
    try {
      expect((await fetch(`https://${HERE}:${port}/hello`)).status, "the control: this engine trusts it").toBe(200);
      await expect(createTailnetFetch({ system: says("127.0.0.1"), tailscale: nobody })(`https://${HERE}:${port}/hello`))
        .rejects.toMatchObject({ code: "DEPTH_ZERO_SELF_SIGNED_CERT" });
    } finally {
      setDefaultCACertificates(before);
    }
  });

  it("still refuses a certificate for another name", async () => {
    await expect(createTailnetFetch(here, { ca })(`https://ip6-localhost:${port}/hello`))
      .rejects.toMatchObject({ code: "ERR_TLS_CERT_ALTNAME_INVALID" });
  });

  it("never speaks plain HTTP", async () => {
    await expect(createTailnetFetch(here)(`http://${HERE}:${port}/hello`)).rejects.toThrow("https only");
  });

  it("is what the pairing check and the paired engine dial a tailnet name with, and no other name", () => {
    expect(doorFetch(`https://${NAME}`)).not.toBe(fetch);
    expect(doorFetch(`https://${NAME}:8443`)).not.toBe(fetch);
    expect(doorFetch("https://mail.example.org")).toBe(fetch);
    expect(doorFetch("https://ts.net.example.org")).toBe(fetch);
  });

  it("carries the pairing check of a tailnet link", async () => {
    /* The suite's guard names the primitive that tried to leave: `https.request` is this transport,
       `fetch` the platform's, which dials whichever address accepts first. */
    const said = await answerCloudProbe(new Request("http://sidecar/cloud/probe", {
      method: "POST", body: JSON.stringify({ origin: `https://${NAME}`, flavor: "desktop-host" }),
    }), { dataDir: tmpdir(), configured: null });
    expect(JSON.stringify(await said.json())).toContain(`https.request → ${NAME}`);
  });
});

describe("the door the shell composes for a computer on a tailnet", () => {
  const env = (over: Record<string, string>): NodeJS.ProcessEnv => ({
    OHMAIL_MODE: "cloud", OHMAIL_DATA_DIR: "/tmp/does-not-need-to-exist", OHMAIL_CLOUD_URL: `https://${NAME}`,
    OHMAIL_TAILNET_DOOR: "1", ...over,
  });

  it("needs neither a pin nor a mailbox address", () => {
    const config = cloudConfigFromEnv(env({}));
    expect(config).toMatchObject({ address: null, tailnetDoor: true });
    expect(config.hostPin).toBeUndefined();
  });

  it("is refused for any other address, and without its flag", () => {
    for (const url of ["https://192.168.1.24:6245", "https://100.101.102.103", `http://${NAME}`, "https://desk.example"]) {
      expect(() => cloudConfigFromEnv(env({ OHMAIL_CLOUD_URL: url })), url).toThrow(/ending in \.ts\.net/);
    }
    expect(() => cloudConfigFromEnv(env({ OHMAIL_TAILNET_DOOR: "true" }))).toThrow(/OHMAIL_MAILBOX_ADDRESS/);
  });
});
