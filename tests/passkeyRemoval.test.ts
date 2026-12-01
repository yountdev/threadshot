import assert from "node:assert/strict";
import { test } from "node:test";

import {
  LAST_PASSKEY_MESSAGE,
  passkeyRemovalBlock,
  passkeyRemovalWarning,
} from "../src/lib/passkeyRemoval.ts";

test("the last passkey can't be removed", () => {
  assert.equal(passkeyRemovalBlock(0), LAST_PASSKEY_MESSAGE);
  assert.equal(passkeyRemovalBlock(1), LAST_PASSKEY_MESSAGE);
  assert.equal(passkeyRemovalBlock(2), null);
});

test("the removal warning asks for new recovery codes only when none are left", () => {
  assert.match(passkeyRemovalWarning(0), /no recovery codes left/);
  assert.doesNotMatch(passkeyRemovalWarning(3), /recovery codes/);
});
