import assert from "node:assert/strict";
import { mkdirSync, realpathSync, symlinkSync } from "node:fs";
import { basename, dirname } from "node:path";
import { test } from "node:test";
import { contained, isWithin, resolvePath } from "../skills/agentic-team-flow/scripts/paths.ts";
import { tempDir } from "./support.ts";

test("isWithin equal and child", () => {
  assert.equal(isWithin("/r", "/r"), true);
  assert.equal(isWithin("/r/a", "/r"), true);
});

test("isWithin rejects sibling prefix", () => {
  assert.equal(isWithin("/r-x/a", "/r"), false);
});

test("isWithin rejects an ancestor", () => {
  assert.equal(isWithin("/r", "/r/a"), false);
  assert.equal(isWithin("/", "/r"), false);
});

test("isWithin root parent", () => {
  assert.equal(isWithin("/a", "/"), true);
});

test("isWithin refuses a relative path", () => {
  assert.throws(() => isWithin("r/a", "/r"), /not an absolute path: r\/a/);
  assert.throws(() => isWithin("/r/a", "r"), /not an absolute path: r/);
});

test("isWithin refuses dot segments", () => {
  const escaping = "/r/../etc/passwd";

  assert.throws(() => isWithin(escaping, "/r"), { message: `not a resolved path: ${escaping}` });
  assert.throws(() => isWithin("/r/a", "/r/."), { message: "not a resolved path: /r/." });
});

test("resolves missing then dotdot outside root", () => {
  const root = tempDir();

  const resolved = resolvePath(`${root}/wts/missing/../../../x`);

  assert.equal(resolved, `${dirname(root)}/x`);
  assert.equal(isWithin(resolved, root), false);
});

test("resolves a symlink reached after dotdot", () => {
  const root = tempDir();
  const outside = tempDir();
  symlinkSync(outside, `${root}/link`);

  const resolved = resolvePath(`${root}/missing/../link`);

  assert.equal(resolved, outside);
  assert.equal(isWithin(resolved, root), false);
});

test("resolves symlinked prefix", () => {
  const tmp = tempDir();
  mkdirSync(`${tmp}/real`);
  symlinkSync(`${tmp}/real`, `${tmp}/l`);

  assert.equal(resolvePath(`${tmp}/l/new`), `${tmp}/real/new`);
});

test("resolves a dangling symlink to its target", () => {
  const tmp = tempDir();
  symlinkSync("missing/t", `${tmp}/d`);

  assert.equal(resolvePath(`${tmp}/d/new`), `${tmp}/missing/t/new`);
});

test("resolves a symlink visited twice", () => {
  const tmp = tempDir();
  mkdirSync(`${tmp}/real`);
  symlinkSync("real", `${tmp}/l`);

  assert.equal(resolvePath(`${tmp}/l/../l/new`), `${tmp}/real/new`);
});

test("relative path resolves from cwd", () => {
  assert.equal(resolvePath("a/../b"), `${realpathSync(process.cwd())}/b`);
});

test("symlink loop throws", () => {
  const dir = tempDir();
  symlinkSync("loopb", `${dir}/loopa`);
  symlinkSync("loopa", `${dir}/loopb`);

  const looping = `${dir}/loopa/x`;

  assert.throws(() => resolvePath(looping), { message: `Symlink loop from ${looping}` });
});

test("refuses a loop popped by dotdot", () => {
  const root = `${tempDir()}/root`;
  const outside = tempDir();
  mkdirSync(root);
  symlinkSync("loop", `${root}/loop`);
  symlinkSync(outside, `${root}/x`);
  symlinkSync("loop/../x", `${root}/docs`);

  const viaLink = { message: `Symlink loop from ${root}/docs/wt` };
  const viaDotdot = { message: `Symlink loop from ${root}/loop/../x/f` };

  assert.throws(() => resolvePath(`${root}/docs/wt`), viaLink);
  assert.throws(() => contained(root, "docs/wt"), viaLink);
  assert.throws(() => contained(root, "loop/../x/f"), viaDotdot);
});

test("contained keeps inside and drops escape", () => {
  const root = `${tempDir()}/root`;
  const outside = tempDir();
  mkdirSync(root);
  symlinkSync(outside, `${root}/link`);

  assert.equal(contained(root, "sub/x"), `${root}/sub/x`);
  assert.equal(contained(root, "../x"), null);
  assert.equal(contained(root, `../${basename(root)}-x/y`), null);
  assert.equal(contained(root, "link/../x"), null);
  assert.equal(contained(root, `${outside}/x`), null);
});
