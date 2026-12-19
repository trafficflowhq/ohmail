// The cost rig uses separate clients for the workload and its independent observations.
import { ImapFlow, type ImapFlowOptions } from "imapflow";
import postgres from "postgres";

export type DeviceOptions = ImapFlowOptions;
export type Observer = postgres.Sql;

export function imapDevice(options: DeviceOptions) {
  const device = new ImapFlow({ ...options, logger: false });
  // Connection and command failures reach the caller through the awaited operations.
  device.on("error", () => {});
  return device;
}

export function databaseObserver(url: string, max: number) {
  return postgres(url, { max, onnotice() {} });
}
