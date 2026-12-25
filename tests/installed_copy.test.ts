import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { FLOW_SKILL, HOSTS, installedSkillDir } from "../hosts/host_install_core.ts";
import { gitRepo, runNode, tempDir } from "./support.ts";

const REPO_ROOT = dirname(import.meta.dirname);
const CHILD_TIMEOUT_MS = 60_000;
const NODE_DIAGNOSTIC = /Warning|ERR_|node:internal\//;
const IDLE_BOOK =
  "# Book — installed copy\nSlug s · Branch main · Base abc1234 · Started 2026-10-01\n";
const PROJECT_MANIFEST = '{ "scripts": { "test": "node --test" } }\n';
const EXIT_OK = 0;
const EXIT_USAGE = 2;

type Run = { readonly copy: string; readonly script: string; readonly status: number | null };

function archiveHead(destination: string): void {
  const archive = `${destination}.tar`;
  execFileSync("git", ["-C", REPO_ROOT, "archive", "--format=tar", "-o", archive, "HEAD"], {
    timeout: CHILD_TIMEOUT_MS,
  });
  mkdirSync(destination);
  execFileSync("tar", ["-xf", archive, "-C", destination], { timeout: CHILD_TIMEOUT_MS });
}

function diagnosticLines(label: string, stderr: string): string[] {
  return stderr
    .split("\n")
    .filter((line) => NODE_DIAGNOSTIC.test(line))
    .map((line) => `${label}: ${line}`);
}

test("installed copies run on node", () => {
  const scratch = tempDir();
  const clone = join(scratch, "clone");
  const home = join(scratch, "home");
  const project = join(scratch, "project");
  const book = join(scratch, "book.md");
  archiveHead(clone);
  mkdirSync(home);
  mkdirSync(project);
  writeFileSync(book, IDLE_BOOK);
  writeFileSync(join(project, "package.json"), PROJECT_MANIFEST);
  gitRepo(project)("add", "package.json");
  const env = { ...process.env, HOME: home };
  const installs = [...HOSTS.keys()].map((host) =>
    runNode(join(clone, "hosts", "host_install.ts"), [host], { cwd: scratch, env }),
  );
  const copies = new Map([
    ["clone", join(clone, "skills", FLOW_SKILL)],
    ...[...HOSTS.values()].map(
      (host) => [host.name, installedSkillDir(FLOW_SKILL, join(home, host.skillsHome))] as const,
    ),
  ]);
  const diagnostics = installs.flatMap((install, index) =>
    diagnosticLines(`install ${[...HOSTS.keys()][index]}`, install.stderr),
  );
  const runs: Run[] = [...copies].flatMap(([copy, skillDir]) =>
    (
      [
        ["book.ts", ["check", book]],
        ["stack.ts", [project]],
        ["flow.ts", []],
      ] as const
    ).map(([script, args]) => {
      const result = runNode(join(skillDir, "scripts", script), args, { cwd: scratch, env });
      diagnostics.push(...diagnosticLines(`${copy} ${script}`, result.stderr));
      return { copy, script, status: result.status };
    }),
  );

  assert.deepEqual(
    installs.map((install) => install.status),
    [...HOSTS.keys()].map(() => EXIT_OK),
  );
  assert.deepEqual(
    runs,
    [...copies.keys()].flatMap((copy) => [
      { copy, script: "book.ts", status: EXIT_OK },
      { copy, script: "stack.ts", status: EXIT_OK },
      { copy, script: "flow.ts", status: EXIT_USAGE },
    ]),
  );
  assert.deepEqual(diagnostics, []);
});
