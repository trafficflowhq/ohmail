import { isApprovalId } from "./request-id";

/** Build a fixed destination from the capability. Never navigate to an address supplied by an app. */
export function handOver(request: string, destination: string, code: string): boolean {
  if (!isApprovalId(request) || !/^\d{6}$/.test(code)) return false;
  try {
    if (/^(ohmail|ohcal)(-preview)?$/.test(destination)) {
      window.location.replace(`${destination}://browser-approval#${request}.${code}`);
      return true;
    }
    const match = /^([1-9]\d{3,4})\/[a-f0-9]{32}$/.exec(destination);
    if (!match || Number(match[1]) < 1024 || Number(match[1]) > 65535) return false;
    window.history.replaceState({ ...window.history.state, approvalPending: true }, "");
    window.location.assign(`http://127.0.0.1:${destination}/${request}?code=${code}`);
    return true;
  } catch {
    return false;
  }
}

/** Back from a failed loopback navigation can leave the failed URL reachable via Forward.
 * Replace that branch with this clean page before recovering anything from the session. */
export function clearFailedReturn(): void {
  const history = window.history;
  if (!history.state?.approvalPending) return;
  const state = { ...history.state };
  delete state.approvalPending;
  history.replaceState(state, "");
  history.pushState(state, "");
}
