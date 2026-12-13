import { strict as assert } from "node:assert";
import { test } from "node:test";
import { readSessionPayload } from "../Source/Modules/SessionPayload";

test("accepts the native session identifier in supported XML encodings", () => {
  const xml = "<data><game-session><tournament-match-id>123</tournament-match-id></game-session></data>";
  for (const value of [xml, encodeURIComponent(xml), Buffer.from(xml).toString("base64"),
    '<data><game-session tournament-match-id="123"/></data>']) {
    assert.equal(readSessionPayload(value)?.matchId, "123");
  }
});

test("rejects malformed, unsafe, oversized and invalid session payloads", () => {
  for (const value of [null, {}, "<data>", '<data><game-session tournament-match-id="abc"/></data>',
    '<!DOCTYPE data [<!ENTITY x "123">]><data><game-session tournament-match-id="&x;"/></data>',
    "x".repeat(65_537), "%invalid"]) {
    assert.equal(readSessionPayload(value), null);
  }
});
