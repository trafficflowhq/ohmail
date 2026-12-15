/** @vitest-environment jsdom */
import { expect, it } from "vitest";
import {
  foldersOpenedKey,
  tagsEnabledKey,
  threadOrderKey,
  PREFERENCES_PREFIX,
} from "@ohmail/app-logic/storage/persisted-ui";
import { forgetErasedWindowScopes, forgetWindowScopes } from "../src/window-sweep.js";

it("keeps local choices for sign-in but forgets them on erasure", () => {
  const scope = "offline-account";
  const choices = [foldersOpenedKey(scope), tagsEnabledKey(scope), threadOrderKey(scope)];
  for (const key of choices) localStorage.setItem(key, "saved");
  const pending = PREFERENCES_PREFIX + scope + ":calendar:pending:edit";
  localStorage.setItem(pending, "queued");
  forgetWindowScopes([scope]);
  expect(choices.map((key) => localStorage.getItem(key))).toEqual(["saved", "saved", "saved"]);
  expect(localStorage.getItem(pending)).toBeNull();
  forgetErasedWindowScopes([scope]);
  expect(choices.map((key) => localStorage.getItem(key))).toEqual([null, null, null]);
});
