import assert from "node:assert/strict";
import { test } from "node:test";
import { printable } from "../skills/agentic-team-flow/scripts/printable.ts";

test("printable shows every invisible character", () => {
  const cases: readonly [string, string][] = [
    ["a b", "a b"],
    ["a\tb\nc\rd", "a\\tb\\nc\\rd"],
    ["\u202e", "\\u202e"],
    ["\u200b", "\\u200b"],
    ["\u00a0", "\\xa0"],
    ["\u{e0001}", "\\U000e0001"],
    ["é→", "é→"],
  ];

  for (const [line, shown] of cases) {
    assert.equal(printable(line), shown);
  }
});
