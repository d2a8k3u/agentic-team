import assert from "node:assert/strict";
import { test } from "node:test";
import { codePointLength, decodeUtf8 } from "../skills/agentic-team-flow/scripts/text.ts";

const BOM_THEN_A = Uint8Array.of(0xef, 0xbb, 0xbf, 0x61);

test("decodes strict utf-8", () => {
  assert.throws(() => decodeUtf8(Uint8Array.of(0xff), "keep"), {
    name: "TypeError",
    code: "ERR_ENCODING_INVALID_ENCODED_DATA",
  });
});

test("keeps or strips one bom", () => {
  assert.equal(decodeUtf8(BOM_THEN_A, "keep"), "\uFEFFa");
  assert.equal(decodeUtf8(BOM_THEN_A, "strip"), "a");
});

test("counts code points", () => {
  assert.equal(codePointLength("a😀\u2028"), 3);
});
