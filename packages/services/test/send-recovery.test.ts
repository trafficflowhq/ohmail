import { makeTestDb } from "@trafficflow/db/testing";
import { sendRecovery } from "./send-recovery.js";

sendRecovery(makeTestDb);
