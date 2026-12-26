/**
 * THE MAIL GROUND'S PULL, FOR A LIST UNDER A FINGER: the one Pull new mail the rail's foot, `p` and the list's menu
 * press, as the touch layer takes it; none outside the mail ground.
 */
import { usePull } from "@ohmail/app-logic/session/pull-new-mail";
import { NONE, type None } from "../host/index.js";
import type { ListPull } from "./contract.js";

export function useGroundPull(): ListPull | None {
  const ground = usePull();
  return ground === null ? NONE : { busy: ground.pulling, result: ground.result, run: ground.pull };
}
