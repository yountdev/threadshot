import assert from "node:assert/strict";
import { test } from "node:test";

import { checkCredentials, validateCredentials } from "../src/lib/credentialRules.ts";

test("validateCredentials reports clientId errors on the clientId field", () => {
  const result = validateCredentials("short", "valid_secret_12345");
  assert.ok(result);
  assert.equal(result.field, "clientId");
  assert.match(result.message, /client ID/i);
  assert.equal(checkCredentials("short", "valid_secret_12345"), result.message);
});

test("validateCredentials reports clientSecret errors on the clientSecret field", () => {
  const result = validateCredentials("valid_client_id", "bad");
  assert.ok(result);
  assert.equal(result.field, "clientSecret");
  assert.match(result.message, /client secret/i);
  assert.equal(checkCredentials("valid_client_id", "bad"), result.message);
});

test("validateCredentials accepts valid clientId with or without clientSecret", () => {
  assert.equal(validateCredentials("valid_client_id"), null);
  assert.equal(validateCredentials("valid_client_id", "valid_secret_12345"), null);
  assert.equal(checkCredentials("valid_client_id"), null);
});
