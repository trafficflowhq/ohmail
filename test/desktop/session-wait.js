// Run in the packaged desktop webview on the Cloud door, with a single runtime
// worker. The shell must serve a second command during the session long poll.
// A local server and a signed-out window suffice. No test credentials are needed.
(async function sessionWaitLeavesTheShellResponsive() {
  const shell = window.__TAURI_INTERNALS__;
  async function read(url) {
    const bytes = await shell.invoke("engine_request", { method: "GET", url, headers: [] });
    const size = new DataView(bytes).getUint32(0);
    const decode = (start, end) => JSON.parse(new TextDecoder().decode(bytes.slice(start, end)));
    if (decode(4, 4 + size).status !== 200) throw new Error("Engine read failed");
    return decode(4 + size);
  }

  const { mode, session } = await read("/health");
  if (mode !== "cloud") throw new Error("Start the Cloud engine first");
  const query = new URLSearchParams(session
    ? { state: session.state, code: session.code ?? "", since: session.since }
    : { state: "none" });
  const held = read("/cloud/session/wait?" + query).then(({ changed }) => {
    if (changed) throw new Error("Session moved during the check");
    return "wait";
  });
  await new Promise(resolve => setTimeout(resolve, 100));
  const status = shell.invoke("engine_status").then(() => "status");
  if (await Promise.race([held, status]) !== "status") {
    throw new Error("Shell status was blocked until the session wait expired");
  }
})();
