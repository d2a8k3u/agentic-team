import assert from "node:assert/strict";
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { shimSource } from "../skills/agentic-team-flow/scripts/usage_core.ts";
import {
  hookEnv,
  type Plugin,
  pluginCopy,
  pluginInsideProjectEnv,
  runHook,
} from "./plugin_copy.ts";
import { tempDir } from "./support.ts";

const REPO = join(import.meta.dirname, "..");
const NOT_WRITTEN = "agentic-team: status line shim not written: ";
const UNEXPANDED_DATA_DIR = `\${CLAUDE_PLUGIN_DATA}`;
const HOOK_COMMAND = `node "\${CLAUDE_PLUGIN_ROOT}/skills/agentic-team-flow/scripts/statusline_shim.ts"`;
const GUARD_HOOK_COMMAND = `node "\${CLAUDE_PLUGIN_ROOT}/skills/agentic-team-flow/compiled/guard.js"`;
const LINKED_WORKTREE_GIT_FILE = "gitdir: /elsewhere/.git/worktrees/plugin\n";
const PERMISSION_BITS = 0o777;
const OWNER_ONLY_FILE = 0o600;
const OWNER_ONLY_DIR = 0o700;
const READ_ONLY_DIR = 0o500;
const RUNS_AS_ROOT = process.getuid?.() === 0;
const SHIM_CURRENT = { status: 0, stdout: "", stderr: "" };

function refusedWith(reason: string): { status: number; stdout: string; stderr: string } {
  return { status: 2, stdout: "", stderr: `${NOT_WRITTEN}${reason}\n` };
}

test("hook writes the shim once", () => {
  const copy = pluginCopy();
  mkdirSync(join(copy.plugin, ".git"));

  assert.deepEqual(runHook(copy), SHIM_CURRENT);

  const written = lstatSync(copy.shim, { bigint: true });
  assert.equal(statSync(copy.dataDir).mode & PERMISSION_BITS, OWNER_ONLY_DIR);
  assert.equal(Number(written.mode) & PERMISSION_BITS, OWNER_ONLY_FILE);
  assert.equal(readFileSync(copy.shim, "utf8"), copy.shimSource);

  assert.deepEqual(runHook(copy), SHIM_CURRENT);

  const kept = lstatSync(copy.shim, { bigint: true });
  assert.deepEqual(
    { inode: kept.ino, mtimeNs: kept.mtimeNs },
    { inode: written.ino, mtimeNs: written.mtimeNs },
  );
});

test("stale shim is rewritten", () => {
  const copy = pluginCopy();
  mkdirSync(copy.dataDir, { recursive: true });
  writeFileSync(copy.shim, shimSource("file:///old/version/scripts/statusline.ts", "/old/version"));

  assert.deepEqual(runHook(copy), SHIM_CURRENT);

  assert.equal(readFileSync(copy.shim, "utf8"), copy.shimSource);
});

test("plugin inside the project is refused", () => {
  const copy = pluginCopy();
  const projectLink = join(tempDir(), "project-link");
  symlinkSync(copy.root, projectLink);

  const outcome = runHook(copy, { ...hookEnv(copy), CLAUDE_PROJECT_DIR: projectLink });

  assert.deepEqual(outcome, refusedWith(`plugin inside project ${copy.root}`));
  assert.equal(existsSync(copy.dataDir), false);
});

test("project inside the plugin is refused", () => {
  const copy = pluginCopy();
  const projectDir = join(copy.skillDir, "scripts");

  const outcome = runHook(copy, { ...hookEnv(copy), CLAUDE_PROJECT_DIR: projectDir });

  assert.deepEqual(outcome, refusedWith(`project inside plugin ${copy.skillDir}`));
  assert.equal(existsSync(copy.dataDir), false);
});

test("refused run removes the shim an earlier session wrote", () => {
  const copy = pluginCopy();
  assert.deepEqual(runHook(copy), SHIM_CURRENT);

  const outcome = runHook(copy, pluginInsideProjectEnv(copy));

  assert.deepEqual(outcome, refusedWith(`plugin inside project ${copy.root}`));
  assert.deepEqual(readdirSync(copy.dataDir), []);
});

test("refused run removes a shim link without following it", () => {
  const copy = pluginCopy();
  const outside = join(tempDir(), "outside.mjs");
  writeFileSync(outside, "outside\n");
  mkdirSync(copy.dataDir, { recursive: true });
  symlinkSync(outside, copy.shim);

  const outcome = runHook(copy, pluginInsideProjectEnv(copy));

  assert.deepEqual(outcome, refusedWith(`plugin inside project ${copy.root}`));
  assert.deepEqual(readdirSync(copy.dataDir), []);
  assert.equal(readFileSync(outside, "utf8"), "outside\n");
});

test("refused run reports the shim it cannot remove", { skip: RUNS_AS_ROOT }, (t) => {
  const copy = pluginCopy();
  assert.deepEqual(runHook(copy), SHIM_CURRENT);
  chmodSync(copy.dataDir, READ_ONLY_DIR);
  t.after(() => chmodSync(copy.dataDir, OWNER_ONLY_DIR));

  const outcome = runHook(copy, pluginInsideProjectEnv(copy));

  assert.deepEqual(outcome, refusedWith("EACCES"));
  assert.equal(readFileSync(copy.shim, "utf8"), copy.shimSource);
});

test("plugin in a linked worktree is refused", () => {
  const gitFileHolders: readonly ((copy: Plugin) => string)[] = [
    (copy) => copy.plugin,
    (copy) => copy.skillDir,
  ];
  for (const holderOf of gitFileHolders) {
    const copy = pluginCopy();
    const gitFile = join(holderOf(copy), ".git");
    writeFileSync(gitFile, LINKED_WORKTREE_GIT_FILE);

    assert.deepEqual(runHook(copy), refusedWith("plugin inside a linked worktree"), gitFile);
    assert.equal(existsSync(copy.dataDir), false, gitFile);
  }
});

test("bad env is refused", () => {
  const copy = pluginCopy();
  const { CLAUDE_PLUGIN_DATA, CLAUDE_PROJECT_DIR } = hookEnv(copy);
  const rows: readonly { readonly env: Record<string, string>; readonly reason: string }[] = [
    { env: { CLAUDE_PROJECT_DIR }, reason: "CLAUDE_PLUGIN_DATA unset" },
    {
      env: { CLAUDE_PLUGIN_DATA: "data", CLAUDE_PROJECT_DIR },
      reason: "CLAUDE_PLUGIN_DATA not absolute",
    },
    {
      env: { CLAUDE_PLUGIN_DATA: UNEXPANDED_DATA_DIR, CLAUDE_PROJECT_DIR },
      reason: "CLAUDE_PLUGIN_DATA not absolute",
    },
    { env: { CLAUDE_PLUGIN_DATA }, reason: "CLAUDE_PROJECT_DIR unset" },
  ];
  for (const { env, reason } of rows) {
    const cwd = tempDir();

    assert.deepEqual(runHook(copy, env, cwd), refusedWith(reason));
    assert.deepEqual(readdirSync(cwd), [], reason);
    assert.equal(existsSync(copy.dataDir), false, reason);
  }
});

test("planted shim link is replaced, not followed", () => {
  const copy = pluginCopy();
  const outside = join(tempDir(), "outside.mjs");
  writeFileSync(outside, "outside\n");
  mkdirSync(copy.dataDir, { recursive: true });
  symlinkSync(outside, copy.shim);

  assert.deepEqual(runHook(copy), SHIM_CURRENT);

  assert.equal(lstatSync(copy.shim).isFile(), true);
  assert.equal(readFileSync(copy.shim, "utf8"), copy.shimSource);
  assert.equal(readFileSync(outside, "utf8"), "outside\n");
});

test("env plugin root never picks the code", () => {
  const copy = pluginCopy();

  const outcome = runHook(copy, { ...hookEnv(copy), CLAUDE_PLUGIN_ROOT: tempDir() });

  assert.deepEqual(outcome, SHIM_CURRENT);
  assert.equal(readFileSync(copy.shim, "utf8"), copy.shimSource);
});

test("hooks json matches the design", () => {
  assert.deepEqual(JSON.parse(readFileSync(join(REPO, "hooks", "hooks.json"), "utf8")), {
    hooks: {
      SessionStart: [
        {
          matcher: "startup|resume",
          hooks: [
            {
              type: "command",
              timeout: 10,
              command: HOOK_COMMAND,
            },
          ],
        },
      ],
      PreToolUse: [
        {
          matcher: "Bash",
          hooks: [
            {
              type: "command",
              timeout: 10,
              command: GUARD_HOOK_COMMAND,
            },
          ],
        },
      ],
    },
  });
});
