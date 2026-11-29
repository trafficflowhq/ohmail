import { describe, expect, it } from "vitest";
import { CalendarAdmission } from "../src/calendar/live-port";

const A = "p0000001";
const B = "p0000002";

function native() {
  const calls: string[] = [];
  return {
    calls,
    setLive: async (id: string | null) => { calls.push("open " + id); return true; },
    forget: async (id: string) => { calls.push("forget " + id); return true; },
    recover: async () => true,
  };
}

describe("calendar admission follows the connection", () => {
  it("keeps only the authorized pairing across a switch and sign-out", async () => {
    const admission = new CalendarAdmission();
    const device = native();
    expect(admission.allows(A)).toBe(false);
    await admission.open(device, A);
    expect(admission.allows(A)).toBe(true);
    await admission.revoke(device, A);
    await admission.open(device, B);
    expect(admission.allows(A)).toBe(false);
    expect(admission.allows(B)).toBe(true);
    await admission.revoke(device, B);
    expect(admission.allows(B)).toBe(false);
    expect(device.calls).toEqual(["open " + A, "forget " + A, "open " + B, "forget " + B]);
  });

  it("stops outgoing publications before native cleanup finishes", async () => {
    const admission = new CalendarAdmission();
    const device = native();
    let finish: (ok: boolean) => void = () => {};
    device.forget = () => new Promise((resolve) => { finish = resolve; });
    await admission.open(device, A);
    const departure = admission.revoke(device, A);
    expect(admission.allows(A)).toBe(false);
    await Promise.resolve();
    finish(true);
    expect(await departure).toBe(true);
  });

  it("keeps a refused operation closed", async () => {
    const admission = new CalendarAdmission();
    const denied = { ...native(), setLive: async () => false, forget: async () => false };
    await admission.open(denied, A);
    expect(admission.allows(A)).toBe(false);
    expect(await admission.revoke(denied, A)).toBe(false);
  });

  it("does not re-admit a pairing that leaves while native is still opening it", async () => {
    const admission = new CalendarAdmission();
    const device = native();
    let finish: (ok: boolean) => void = () => {};
    device.setLive = () => new Promise((resolve) => { finish = resolve; });
    const opening = admission.open(device, A);
    await Promise.resolve();
    const departure = admission.revoke(device, A);
    expect(admission.allows(A)).toBe(false);
    finish(true);
    await Promise.all([opening, departure]);
    expect(admission.allows(A)).toBe(false);
  });

  it("cleans an inactive pairing without giving it the active pairing's admission", async () => {
    const admission = new CalendarAdmission();
    const device = native();
    await admission.open(device, B);
    await admission.revoke(device, A);
    expect(admission.allows(A)).toBe(false);
    expect(admission.allows(B)).toBe(true);
    expect(device.calls).toEqual(["open " + B, "forget " + A]);
  });
});

it("clears a calendar snapshot at account lock and suspends publication until readmission", async () => {
  const device = native();
  const admission = new CalendarAdmission();
  await admission.open(device, A);
  const locked = admission.setAccessLocked(device, true);
  expect(admission.allows(A)).toBe(false);
  expect(await locked).toBe(true);
  expect(device.calls).toEqual(["open " + A, "open null"]);
  await admission.setAccessLocked(device, false);
  expect(admission.allows(A)).toBe(false);
  await admission.open(device, A);
  expect(admission.allows(A)).toBe(true);
});

it("does not admit a snapshot owner when the account locks during its native open", async () => {
  const admission = new CalendarAdmission();
  const device = native();
  let finish: (ok: boolean) => void = () => {};
  const next = device.setLive;
  device.setLive = (id) => id === A && device.calls.length === 0
    ? new Promise((resolve) => { device.calls.push("opening " + id); finish = resolve; })
    : next(id);
  const opening = admission.open(device, A);
  await Promise.resolve();
  const lock = admission.setAccessLocked(device, true);
  expect(admission.allows(A)).toBe(false);
  finish(true);
  await Promise.all([opening, lock]);
  await admission.open(device, B);
  expect(admission.allows(B)).toBe(false);
  expect(device.calls).toEqual(["opening " + A, "open null"]);
});

it("rejects credential fields and closes the widget writer immediately when an account is removed", async () => {
  const device = { ...native(), keepMail: async (_instance: string, value: string | null) => {
    expect(value).toBe('{"unread":0,"waiting":0,"later":0,"rows":[],"answers":[]}');
    return true;
  }, fenceWidgets: async (instance: string) => { device.calls.push("hide " + instance); return true; } };
  const admission = new CalendarAdmission();
  await admission.open(device, A);
  const record = { unread: 0, waiting: 0, later: 0, rows: [], answers: [] };
  expect(await admission.keepMail(device, A, { ...record, refreshToken: "fixture" })).toBe(false);
  expect(await admission.keepMail(device, A, record)).toBe(true);
  const removing = admission.fenceWidgets(device, A);
  expect(await admission.keepMail(device, A, record)).toBe(false);
  expect(await removing).toBe(true);
  expect(device.calls).toEqual(["open " + A, "hide " + A]);
});
