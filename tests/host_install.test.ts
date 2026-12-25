import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  chmodSync,
  copyFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, join, relative } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import {
  AGENT_FILE_PREFIX,
  FLOW_SKILL,
  HOSTS,
  type Host,
  hostText,
  installedSkillDir,
  interimManifest,
  MANIFEST_NAME,
  type Manifest,
  materialize,
  PluginPathError,
  planInstall,
  planUninstall,
} from "../hosts/host_install_core.ts";
import { desiredFiles, writeAtomically } from "../hosts/host_install_shell.ts";
import { runNode, tempDir } from "./support.ts";

const REPO_ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const INSTALLER_FILES = ["host_install.ts", "host_install_core.ts", "host_install_shell.ts"];
const SKIPPED_SOURCE_NAMES = new Set([
  "__pycache__",
  ".pytest_cache",
  ".mypy_cache",
  ".ruff_cache",
  "compiled",
  "node_modules",
]);
const SYNTHETIC_ROLES = ["qa-verifier", "tech-writer"];
const PLUGIN_ROOT = `\${CLAUDE_PLUGIN_ROOT}`;
const FLOW_FILE = "/home/user/.agents/skills/agentic-team-flow/SKILL.md";
const AGENT_FILE = "/home/user/.codex/agents/agentic-team-tech-writer.toml";
const READ_AND_EXECUTE_ONLY = 0o500;
const OWNER_ALL = 0o700;

type Snapshot = { files: Record<string, string>; dirs: string[] };

function sha(data: string | Uint8Array): string {
  return createHash("sha256").update(data).digest("hex");
}

function bytes(text: string): Uint8Array {
  return new TextEncoder().encode(text);
}

function host(name: string): Host {
  const found = HOSTS.get(name);
  assert.ok(found, `unknown host ${name}`);
  return found;
}

function hostNames(): string[] {
  return [...HOSTS.keys()].sort();
}

function agentText(target: Host, role: string): string {
  const protocol = `~/${target.skillsHome}/${FLOW_SKILL}/references/protocol.md`;
  if (target.agentSuffix === ".toml") {
    return `name = "agentic-team:${role}"\ndeveloper_instructions = """\nRead ${protocol} first.\n"""\n`;
  }
  return `---\ndescription: "${role}"\nmode: subagent\n---\nRead ${protocol} first.\n`;
}

function snapshot(home: string): Snapshot {
  const files: Record<string, string> = {};
  const dirs: string[] = [];
  const visit = (dir: string): void => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) {
        dirs.push(relative(home, path));
        visit(path);
      } else {
        files[relative(home, path)] = sha(readFileSync(path));
      }
    }
  };
  visit(home);
  return { files, dirs: dirs.sort() };
}

function isPostCutoverSource(source: string): boolean {
  const name = basename(source);
  return !SKIPPED_SOURCE_NAMES.has(name) && !name.endsWith(".py");
}

function makeRepo(): string {
  const root = join(tempDir(), "repo");
  cpSync(join(REPO_ROOT, "skills"), join(root, "skills"), {
    recursive: true,
    filter: isPostCutoverSource,
  });
  mkdirSync(join(root, "hosts"));
  copyFileSync(join(REPO_ROOT, "package.json"), join(root, "package.json"));
  for (const name of INSTALLER_FILES) {
    copyFileSync(join(REPO_ROOT, "hosts", name), join(root, "hosts", name));
  }
  for (const target of HOSTS.values()) {
    const agents = join(root, "hosts", target.name, "agents");
    mkdirSync(agents, { recursive: true });
    for (const role of SYNTHETIC_ROLES) {
      writeFileSync(
        join(agents, `${AGENT_FILE_PREFIX}${role}${target.agentSuffix}`),
        agentText(target, role),
      );
    }
  }
  return root;
}

function makeHome(): string {
  const root = join(tempDir(), "home");
  mkdirSync(join(root, ".agents", "skills", "own-skill"), { recursive: true });
  writeFileSync(join(root, ".agents", "skills", "own-skill", "SKILL.md"), "mine\n");
  mkdirSync(join(root, ".codex"));
  writeFileSync(join(root, ".codex", "config.toml"), 'model = "mine"\n');
  mkdirSync(join(root, ".config", "opencode"), { recursive: true });
  writeFileSync(join(root, ".config", "opencode", "opencode.json"), "{}\n");
  return root;
}

function runInstaller(repo: string, home: string, ...args: string[]) {
  return runNode(join(repo, "hosts", "host_install.ts"), args, {
    env: { PATH: process.env.PATH, HOME: home },
  });
}

function flowDirOf(home: string): string {
  return join(home, ".agents", "skills", FLOW_SKILL);
}

function addManifestFile(home: string, path: string): string {
  const manifestFile = join(flowDirOf(home), MANIFEST_NAME);
  const manifest = JSON.parse(readFileSync(manifestFile, "utf8"));
  manifest.files[path] = sha(readFileSync(path));
  writeFileSync(manifestFile, JSON.stringify(manifest));
  return manifestFile;
}

function install040(home: string, installedBook: string): string {
  const flowDir = flowDirOf(home);
  const book = join(flowDir, "scripts", "retired.py");
  mkdirSync(dirname(book), { recursive: true });
  writeFileSync(book, installedBook);
  const manifest = {
    dirs: [flowDir, join(flowDir, "scripts")],
    files: { [book]: sha(installedBook) },
  };
  writeFileSync(join(flowDir, MANIFEST_NAME), `${JSON.stringify(manifest, null, 2)}\n`);
  return book;
}

function manifestOf(files: Record<string, string>): Manifest {
  return { files: new Map(Object.entries(files)), dirs: [] };
}

test("installed skill dir maps flow and bundled", () => {
  const skillsDir = "~/.agents/skills";

  assert.equal(installedSkillDir(FLOW_SKILL, skillsDir), "~/.agents/skills/agentic-team-flow");
  assert.equal(
    installedSkillDir("tdd", skillsDir),
    "~/.agents/skills/agentic-team-flow/bundled/tdd",
  );
});

test("host text rewrites skill paths", () => {
  const text =
    `Skill path: \`${PLUGIN_ROOT}/skills/agentic-team-flow\` (below: \`{skill}\`).\n` +
    `Read \`${PLUGIN_ROOT}/skills/tdd/SKILL.md\` first.\n`;

  assert.equal(
    hostText(text, "~/.agents/skills"),
    "Skill path: `~/.agents/skills/agentic-team-flow` (below: `{skill}`).\n" +
      "Read `~/.agents/skills/agentic-team-flow/bundled/tdd/SKILL.md` first.\n",
  );
});

test("host text rejects other plugin root paths", () => {
  const line = `Run \`node ${PLUGIN_ROOT}/workflows/x.js\` now.`;

  assert.throws(() => hostText(`intro\n${line}\noutro\n`, "~/.agents/skills"), {
    name: PluginPathError.name,
    message: line,
  });
});

test("materialize rewrites only the skills home prefix", () => {
  const text = "see ~/.agents/skills/x and ~/.ssh/x and ~/.codex/agents/y";

  assert.equal(
    materialize(text, host("codex"), "/home/user"),
    "see /home/user/.agents/skills/x and ~/.ssh/x and ~/.codex/agents/y",
  );
});

test("unowned file conflicts even when identical", () => {
  const content = bytes("same bytes\n");

  const plan = planInstall(
    new Map([[FLOW_FILE, content]]),
    new Map([[FLOW_FILE, sha(content)]]),
    null,
  );

  assert.deepEqual(plan.conflicts, [`${FLOW_FILE}: exists, not installed by agentic-team`]);
  assert.deepEqual(plan.writes, new Map());
});

test("changed owned file conflicts", () => {
  const manifest = manifestOf({ [FLOW_FILE]: sha("installed\n") });

  const plan = planInstall(
    new Map([[FLOW_FILE, bytes("upgrade\n")]]),
    new Map([[FLOW_FILE, sha("edited by user\n")]]),
    manifest,
  );

  assert.deepEqual(plan.conflicts, [`${FLOW_FILE}: changed since install`]);
  assert.deepEqual(plan.writes, new Map());
});

test("unchanged files are not rewritten", () => {
  const desired = new Map([
    [FLOW_FILE, bytes("flow\n")],
    [AGENT_FILE, bytes("agent\n")],
  ]);
  const first = planInstall(
    desired,
    new Map([
      [FLOW_FILE, null],
      [AGENT_FILE, null],
    ]),
    null,
  );

  const second = planInstall(
    desired,
    new Map([...desired].map(([path, content]) => [path, sha(content)])),
    first.manifest,
  );

  assert.deepEqual(first.writes, desired);
  assert.deepEqual([second.writes, second.deletes, second.conflicts], [new Map(), [], []]);
});

test("rerun after interrupted upgrade completes", () => {
  const old = manifestOf({ [FLOW_FILE]: sha("old flow\n"), [AGENT_FILE]: sha("old agent\n") });
  const desired = new Map([
    [FLOW_FILE, bytes("new flow\n")],
    [AGENT_FILE, bytes("new agent\n")],
  ]);
  const upgrade = planInstall(
    desired,
    new Map([
      [FLOW_FILE, sha("old flow\n")],
      [AGENT_FILE, sha("old agent\n")],
    ]),
    old,
  );
  const interim = interimManifest(old, upgrade.manifest);

  const rerun = planInstall(
    desired,
    new Map([
      [FLOW_FILE, sha("new flow\n")],
      [AGENT_FILE, sha("old agent\n")],
    ]),
    interim,
  );

  assert.deepEqual(rerun.conflicts, []);
  assert.deepEqual(rerun.writes, new Map([[AGENT_FILE, bytes("new agent\n")]]));
  assert.deepEqual(
    rerun.manifest.files,
    new Map([
      [FLOW_FILE, sha("new flow\n")],
      [AGENT_FILE, sha("new agent\n")],
    ]),
  );
});

test("owned file no longer desired is deleted", () => {
  const manifest = manifestOf({ [FLOW_FILE]: sha("flow\n"), [AGENT_FILE]: sha("agent\n") });

  const plan = planInstall(
    new Map([[FLOW_FILE, bytes("flow\n")]]),
    new Map([
      [FLOW_FILE, sha("flow\n")],
      [AGENT_FILE, sha("agent\n")],
    ]),
    manifest,
  );

  assert.deepEqual(plan.deletes, [AGENT_FILE]);
  assert.deepEqual(plan.conflicts, []);
  assert.deepEqual(plan.manifest.files, new Map([[FLOW_FILE, sha("flow\n")]]));
});

test("changed owned file no longer desired conflicts instead of deletion", () => {
  const manifest = manifestOf({ [FLOW_FILE]: sha("flow\n"), [AGENT_FILE]: sha("agent\n") });

  const plan = planInstall(
    new Map([[FLOW_FILE, bytes("flow\n")]]),
    new Map([
      [FLOW_FILE, sha("flow\n")],
      [AGENT_FILE, sha("edited by user\n")],
    ]),
    manifest,
  );

  assert.deepEqual(plan.deletes, []);
  assert.deepEqual(plan.conflicts, [`${AGENT_FILE}: changed since install`]);
});

test("uninstall refuses changed owned file", () => {
  const manifest = manifestOf({ [FLOW_FILE]: sha("flow\n"), [AGENT_FILE]: sha("agent\n") });
  const plan = planUninstall(
    new Map([
      [FLOW_FILE, sha("flow\n")],
      [AGENT_FILE, sha("edited\n")],
    ]),
    manifest,
  );
  assert.deepEqual(plan.changed, [`${AGENT_FILE}: changed since install`]);
  const repo = makeRepo();
  const home = makeHome();
  assert.equal(runInstaller(repo, home, "codex").status, 0);
  const edited = join(home, ".codex", "agents", "agentic-team-tech-writer.toml");
  writeFileSync(edited, "edited\n");
  const before = snapshot(home);

  const result = runInstaller(repo, home, "codex", "--uninstall");

  assert.equal(result.status, 1);
  assert.equal(result.stderr, `${edited}: changed since install\n`);
  assert.deepEqual(snapshot(home), before);
});

for (const hostName of hostNames()) {
  test(`install twice then uninstall restores home[${hostName}]`, () => {
    const repo = makeRepo();
    const home = makeHome();
    const before = snapshot(home);

    const first = runInstaller(repo, home, hostName);
    const installed = snapshot(home);
    const second = runInstaller(repo, home, hostName);
    const reinstalled = snapshot(home);
    const removed = runInstaller(repo, home, hostName, "--uninstall");

    assert.equal(first.status, 0, first.stderr);
    assert.notDeepEqual(installed, before);
    assert.equal(second.status, 0, second.stderr);
    assert.equal(second.stdout, `agentic-team installed for ${hostName}: 0 written, 0 removed\n`);
    assert.deepEqual(reinstalled, installed);
    assert.equal(removed.status, 0, removed.stderr);
    assert.deepEqual(snapshot(home), before);
  });
}

test("same name user file is untouched and reported", () => {
  const repo = makeRepo();
  const home = makeHome();
  const userFile = join(home, ".codex", "agents", "agentic-team-tech-writer.toml");
  mkdirSync(dirname(userFile));
  writeFileSync(userFile, 'name = "mine"\n');
  const before = snapshot(home);

  const result = runInstaller(repo, home, "codex");

  assert.equal(result.status, 1);
  assert.equal(result.stderr, `${userFile}: exists, not installed by agentic-team\n`);
  assert.deepEqual(snapshot(home), before);
});

const AGENT_TARGETS: ReadonlyArray<[string, string, string[]]> = [
  ["codex", "expected0", ["agentic-team-qa-verifier.toml", "agentic-team-tech-writer.toml"]],
  ["opencode", "expected1", ["agentic-team:qa-verifier.md", "agentic-team:tech-writer.md"]],
];

for (const [hostName, paramId, expected] of AGENT_TARGETS) {
  test(`agent files install under host file prefix[${hostName}-${paramId}]`, () => {
    const target = host(hostName);
    const home = "/home/user";
    const agentsDir = join(home, target.agentsHome);

    const files = desiredFiles(makeRepo(), target, home);

    const agentTargets = [...files.keys()]
      .filter((path) => dirname(path) === agentsDir)
      .map((path) => basename(path))
      .sort();
    assert.deepEqual(agentTargets, expected);
    const protocol = `${home}/${target.skillsHome}/${FLOW_SKILL}/references/protocol.md`;
    for (const name of expected) {
      assert.ok(new TextDecoder().decode(files.get(join(agentsDir, name))).includes(protocol));
    }
  });
}

test("skill files land in flow dir and bundled without caches", () => {
  const repo = makeRepo();
  const cacheFile = join(repo, "skills", FLOW_SKILL, "scripts", "__pycache__", "cached.pyc");
  mkdirSync(dirname(cacheFile));
  writeFileSync(cacheFile, new Uint8Array([0]));
  const target = host("codex");
  const home = "/home/user";
  const flowDir = join(home, target.skillsHome, FLOW_SKILL);

  const files = desiredFiles(repo, target, home);

  const flowFiles = [...files.keys()]
    .filter((path) => path.startsWith(`${flowDir}/`))
    .map((path) => relative(flowDir, path));
  for (const expected of [
    "SKILL.md",
    "references/loop.md",
    "scripts/paths.ts",
    "bundled/tone-of-voice/references/docs.md",
  ]) {
    assert.ok(flowFiles.includes(expected), expected);
  }
  assert.deepEqual(
    flowFiles.filter((name) => name.includes("__pycache__")),
    [],
  );
  assert.deepEqual(
    flowFiles.filter((name) => name.endsWith("/SKILL.md")),
    [],
  );
});

test("hosts without monitors get no wake skill", () => {
  const repo = makeRepo();
  assert.ok(existsSync(join(repo, "skills", "wake", "SKILL.md")));

  for (const hostName of hostNames()) {
    const installed = [...desiredFiles(repo, host(hostName), "/home/user").keys()];
    assert.deepEqual(
      installed.filter((path) => basename(dirname(path)) === "wake"),
      [],
      hostName,
    );
  }
});

for (const hostName of hostNames()) {
  test(`writes stay inside host dirs[${hostName}]`, () => {
    const repo = makeRepo();
    const home = makeHome();
    const target = host(hostName);
    const before = snapshot(home);
    const flowDir = join(home, target.skillsHome, FLOW_SKILL);
    const agentsDir = join(home, target.agentsHome);
    const isUnder = (path: string, dir: string) => path.startsWith(`${dir}/`);
    const isAncestorOf = (path: string, dir: string) => isUnder(dir, path);

    const result = runInstaller(repo, home, hostName);
    const after = snapshot(home);

    assert.equal(result.status, 0, result.stderr);
    const newFiles = Object.keys(after.files)
      .filter((path) => !Object.hasOwn(before.files, path))
      .map((path) => join(home, path));
    const newDirs = after.dirs
      .filter((path) => !before.dirs.includes(path))
      .map((path) => join(home, path));
    const strayFiles = newFiles.filter(
      (path) =>
        !isUnder(path, flowDir) &&
        !(dirname(path) === agentsDir && basename(path).startsWith("agentic-team")),
    );
    const strayDirs = newDirs.filter(
      (path) =>
        path !== flowDir &&
        path !== agentsDir &&
        !isUnder(path, flowDir) &&
        !isAncestorOf(path, flowDir) &&
        !isAncestorOf(path, agentsDir),
    );
    assert.notDeepEqual(newFiles, []);
    assert.deepEqual(strayFiles, []);
    assert.deepEqual(strayDirs, []);
  });
}

test("rerun after interrupted install completes", () => {
  const repo = makeRepo();
  const home = makeHome();
  assert.equal(runInstaller(repo, home, "codex").status, 0);
  const full = snapshot(home);
  const flowPrefix = `${relative(home, flowDirOf(home))}/`;
  const installed = Object.keys(full.files)
    .filter((path) => path.startsWith(flowPrefix) && basename(path) !== MANIFEST_NAME)
    .sort();
  for (const [index, path] of installed.entries()) {
    if (index % 2 === 0) unlinkSync(join(home, path));
  }
  unlinkSync(join(home, ".codex", "agents", "agentic-team-tech-writer.toml"));

  const result = runInstaller(repo, home, "codex");

  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(snapshot(home), full);
});

test("installed text is absolute and has no plugin root", () => {
  const repo = makeRepo();
  const home = makeHome();
  const flowDir = flowDirOf(home);

  const result = runInstaller(repo, home, "codex");

  assert.equal(result.status, 0, result.stderr);
  assert.ok(readFileSync(join(flowDir, "SKILL.md"), "utf8").includes(`\`${flowDir}\``));
  const withPluginRoot = readdirSync(flowDir, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => join(entry.parentPath, entry.name))
    .filter((path) => readFileSync(path, "utf8").includes(PLUGIN_ROOT));
  assert.deepEqual(withPluginRoot, []);
});

type BreakEnvironment = (repo: string, home: string) => string;

function quotedHome(_repo: string, home: string): string {
  const quoted = join(dirname(home), 'ho"me');
  renameSync(home, quoted);
  return quoted;
}

function sourceSymlink(repo: string, home: string): string {
  symlinkSync(join(home, ".codex", "config.toml"), join(repo, "skills", "tdd", "linked.md"));
  return home;
}

function noGeneratedAgents(repo: string, home: string): string {
  rmSync(join(repo, "hosts", "codex", "agents"), { recursive: true });
  mkdirSync(join(repo, "hosts", "codex", "agents"));
  return home;
}

function unwritableSkillsParent(_repo: string, home: string): string {
  chmodSync(join(home, ".agents", "skills"), READ_AND_EXECUTE_ONLY);
  return home;
}

function directoryAtAgentTarget(_repo: string, home: string): string {
  mkdirSync(join(home, ".codex", "agents", "agentic-team-tech-writer.toml"), { recursive: true });
  return home;
}

const ENVIRONMENT_ERRORS: ReadonlyArray<[string, BreakEnvironment, string]> = [
  ["quoted_home", quotedHome, "HOME path holds"],
  ["directory_at_agent_target", directoryAtAgentTarget, "EISDIR"],
  ["source_symlink", sourceSymlink, "skills/tdd/linked.md: symlink in source"],
  ["no_generated_agents", noGeneratedAgents, "hosts/codex/agents: no generated agent files"],
  ["unwritable_skills_parent", unwritableSkillsParent, "/.agents/skills: not writable"],
];

for (const [paramId, breakEnvironment, message] of ENVIRONMENT_ERRORS) {
  test(`environment errors exit 2[${paramId}-${message}]`, () => {
    const repo = makeRepo();
    const brokenHome = breakEnvironment(repo, makeHome());
    const before = snapshot(brokenHome);
    let result: ReturnType<typeof runInstaller>;
    let after: Snapshot;
    try {
      result = runInstaller(repo, brokenHome, "codex");
      after = snapshot(brokenHome);
    } finally {
      chmodSync(join(brokenHome, ".agents", "skills"), OWNER_ALL);
    }

    assert.equal(result.status, 2);
    assert.equal(result.stderr.split("\n").filter(Boolean).length, 1);
    assert.ok(result.stderr.includes(message), result.stderr);
    assert.deepEqual(after, before);
  });
}

test("manifest entry outside host dirs is refused", () => {
  const repo = makeRepo();
  const home = makeHome();
  assert.equal(runInstaller(repo, home, "codex").status, 0);
  const userFile = join(home, ".codex", "config.toml");
  const manifestFile = addManifestFile(home, userFile);
  const before = snapshot(home);

  const result = runInstaller(repo, home, "codex", "--uninstall");

  assert.equal(result.status, 2);
  assert.equal(
    result.stderr,
    `${manifestFile}: invalid manifest: ${userFile} is outside the host dirs\n`,
  );
  assert.deepEqual(snapshot(home), before);
});

const SHA_OF_NOTHING = sha("");
const FILES_REFUSAL = "files must map absolute paths to sha256 hex digests";
const MALFORMED_MANIFESTS: ReadonlyArray<[string, (flowDir: string) => string, string]> = [
  ["not_json", () => "{", "not JSON: "],
  ["not_object", () => "[]", "not a JSON object"],
  [
    "short_sha",
    (flowDir) => JSON.stringify({ dirs: [], files: { [join(flowDir, "SKILL.md")]: "abc" } }),
    FILES_REFUSAL,
  ],
  [
    "parent_segment",
    (flowDir) =>
      JSON.stringify({ dirs: [], files: { [`${flowDir}/../../../.ssh/key`]: SHA_OF_NOTHING } }),
    FILES_REFUSAL,
  ],
  [
    "relative_dir",
    () => JSON.stringify({ dirs: [".agents"], files: {} }),
    "dirs must list absolute paths",
  ],
];

for (const [paramId, manifestText, reason] of MALFORMED_MANIFESTS) {
  test(`malformed manifest exits 2 and writes nothing[${paramId}]`, () => {
    const repo = makeRepo();
    const home = makeHome();
    assert.equal(runInstaller(repo, home, "codex").status, 0);
    const manifestFile = join(flowDirOf(home), MANIFEST_NAME);
    writeFileSync(manifestFile, manifestText(flowDirOf(home)));
    const before = snapshot(home);

    const install = runInstaller(repo, home, "codex");
    const uninstall = runInstaller(repo, home, "codex", "--uninstall");

    for (const result of [install, uninstall]) {
      assert.equal(result.status, 2);
      assert.equal(result.stderr.split("\n").filter(Boolean).length, 1);
      assert.ok(
        result.stderr.startsWith(`${manifestFile}: invalid manifest: ${reason}`),
        result.stderr,
      );
    }
    assert.deepEqual(snapshot(home), before);
  });
}

test("uninstall without manifest reports not installed", () => {
  const result = runInstaller(makeRepo(), makeHome(), "opencode", "--uninstall");

  assert.equal(result.status, 0);
  assert.equal(result.stdout, "agentic-team not installed for opencode\n");
});

test("upgrades a 0.4.0 install", () => {
  const repo = makeRepo();
  const home = makeHome();
  const book = install040(home, "print('0.4.0')\n");

  const result = runInstaller(repo, home, "codex");

  assert.equal(result.status, 0, result.stderr);
  assert.equal(existsSync(book), false);
  assert.equal(existsSync(join(flowDirOf(home), "scripts", "paths.ts")), true);
  const manifest = JSON.parse(readFileSync(join(flowDirOf(home), MANIFEST_NAME), "utf8"));
  assert.equal(Object.hasOwn(manifest.files, book), false);
});

test("edited owned python file blocks the upgrade", () => {
  const repo = makeRepo();
  const home = makeHome();
  const book = install040(home, "print('0.4.0')\n");
  writeFileSync(book, "print('edited')\n");
  const before = snapshot(home);

  const result = runInstaller(repo, home, "codex");

  assert.equal(result.status, 1);
  assert.equal(result.stderr, `${book}: changed since install\n`);
  assert.deepEqual(snapshot(home), before);
});

test("fresh install holds no test, node_modules or compiled hook", () => {
  const repo = makeRepo();
  const skill = join(repo, "skills", FLOW_SKILL);
  const unwanted = [
    join(skill, "scripts", "node_modules", "dep", "index.js"),
    join(skill, "compiled", "guard.js"),
  ];
  for (const path of unwanted) {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, "export {};\n");
  }
  const home = makeHome();
  const target = host("codex");

  const result = runInstaller(repo, home, "codex");

  assert.equal(result.status, 0, result.stderr);
  const installed = [join(home, target.skillsHome, FLOW_SKILL), join(home, target.agentsHome)]
    .flatMap((dir) => readdirSync(dir, { recursive: true, encoding: "utf8" }))
    .filter((path) => /(^|\/)(compiled|node_modules|test_[^/]*\.py|[^/]*\.test\.ts)$/.test(path));
  assert.deepEqual(installed, []);
});

test("manifest path with sibling prefix is foreign", () => {
  const repo = makeRepo();
  const home = makeHome();
  assert.equal(runInstaller(repo, home, "codex").status, 0);
  const sibling = join(home, ".agents", "skills", `${FLOW_SKILL}-x`, "f");
  mkdirSync(dirname(sibling));
  writeFileSync(sibling, "mine\n");
  const manifestFile = addManifestFile(home, sibling);
  const before = snapshot(home);
  const refusal = `${manifestFile}: invalid manifest: ${sibling} is outside the host dirs\n`;

  const install = runInstaller(repo, home, "codex");
  const uninstall = runInstaller(repo, home, "codex", "--uninstall");

  assert.deepEqual([install.status, install.stderr], [2, refusal]);
  assert.deepEqual([uninstall.status, uninstall.stderr], [2, refusal]);
  assert.deepEqual(snapshot(home), before);
});

test("missing home exits 2", () => {
  const cwd = tempDir();
  const before = snapshot(cwd);

  const result = runNode(join(makeRepo(), "hosts", "host_install.ts"), ["codex"], {
    cwd,
    env: { PATH: process.env.PATH },
  });

  assert.equal(result.status, 2);
  assert.equal(result.stderr, "HOME is not set\n");
  assert.deepEqual(snapshot(cwd), before);
});

test("failed write leaves no temp file", () => {
  const dir = tempDir();
  const target = join(dir, "target");
  mkdirSync(join(target, "occupied"), { recursive: true });

  assert.throws(() => writeAtomically(target, bytes("content\n")), { code: "EISDIR" });
  assert.deepEqual(readdirSync(dir), ["target"]);
});

test("exit codes", () => {
  const repo = makeRepo();
  const conflictHome = makeHome();
  mkdirSync(join(conflictHome, ".codex", "agents"));
  writeFileSync(join(conflictHome, ".codex", "agents", "agentic-team-tech-writer.toml"), "mine\n");
  const legs: ReadonlyArray<[string, string, string, number]> = [
    ["install", makeHome(), "codex", 0],
    ["conflict", conflictHome, "codex", 1],
    ["bad host", makeHome(), "claude", 2],
    ["bad HOME", join(tempDir(), "missing"), "codex", 2],
  ];

  const statuses = legs.map(([leg, home, hostName]) => [
    leg,
    runInstaller(repo, home, hostName).status,
  ]);

  assert.deepEqual(
    statuses,
    legs.map(([leg, , , status]) => [leg, status]),
  );
});
