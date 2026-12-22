import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmodSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { performance } from "node:perf_hooks";
import { describe, test } from "node:test";
import { fileURLToPath } from "node:url";
import {
  MAX_MANIFEST_BYTES,
  proseCommands,
} from "../skills/agentic-team-flow/scripts/stack_core.ts";
import { main } from "../skills/agentic-team-flow/scripts/stack_shell.ts";
import { GIT_ENV, gitRepo, memoryIo, runNode, tempDir } from "./support.ts";

type Files = Readonly<Record<string, string | Uint8Array>>;
type Scan = {
  readonly code: number;
  readonly outLines: readonly string[];
  readonly errLines: readonly string[];
};

const STACK_SCRIPT = fileURLToPath(
  new URL("../skills/agentic-team-flow/scripts/stack.ts", import.meta.url),
);
const WALL_BUDGET_MS = 1_000;
const P95_RUNS = 20;
const P95_RANK = Math.ceil(0.95 * P95_RUNS);
const SHORT_GIT_TIMEOUT_MS = 200;
const GIT_LISTING_OVER_BUFFER_BYTES = 64 * 1024 * 1024 + 1;
const DJANGO_PYPROJECT = [
  "[project]",
  'name = "shop"',
  "",
  "[tool.pytest.ini_options]",
  'DJANGO_SETTINGS_MODULE = "shop.settings"',
  "",
  "[tool.ruff]",
  "line-length = 100",
  "",
  "[tool.mypy]",
  "strict = true",
  "",
].join("\n");
const DJANGO_FILES: Files = {
  "manage.py": "#!/usr/bin/env python\nimport sys\n",
  "pyproject.toml": DJANGO_PYPROJECT,
  "shop/__init__.py": "",
  "shop/settings.py": "DEBUG = False\n",
  "shop/views.py": "\n",
};
const DJANGO_PROFILE = [
  "files 5",
  "langs py 4, toml 1",
  "manifest manage.py python",
  "manifest pyproject.toml python",
  "  test pytest (pyproject.toml:4)",
  "  lint ruff check . (pyproject.toml:7)",
  "  types mypy . (pyproject.toml:10)",
];
const GO_MOD = "module example.com/app\n\ngo 1.22\n";
const GO_PROFILE = [
  "manifest go.mod go",
  "  test go test ./... (go.mod:1)",
  "  lint go vet ./... (go.mod:1)",
];

function writeFiles(root: string, files: Files): void {
  for (const [relative, content] of Object.entries(files)) {
    const target = join(root, relative);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, content);
  }
}

function makeRepo(files: Files): { root: string; git: (...args: string[]) => string } {
  const root = tempDir();
  writeFiles(root, files);
  const git = gitRepo(root);
  git("add", "--all");
  return { root, git };
}

function scan(root: string, gitTimeoutMs?: number): Scan {
  const { io, outLines, errLines } = memoryIo(new Date(0));
  const code = main([root], io, gitTimeoutMs);
  return { code, outLines, errLines };
}

function scanRepo(files: Files): Scan {
  return scan(makeRepo(files).root);
}

function scanProcess(root: string): { status: number | null; stdout: string; stderr: string } {
  return runNode(STACK_SCRIPT, [root]);
}

function withPath<T>(path: string, run: () => T): T {
  const original = process.env.PATH;
  process.env.PATH = path;
  try {
    return run();
  } finally {
    process.env.PATH = original;
  }
}

function stdoutOf(lines: readonly string[]): string {
  return lines.map((line) => `${line}\n`).join("");
}

function bytes(text: string, ...tail: number[]): Uint8Array {
  return Buffer.concat([Buffer.from(text), Buffer.from(tail)]);
}

describe("ProfileTest", () => {
  test("django profile", () => {
    assert.deepEqual(scanRepo(DJANGO_FILES), { code: 0, outLines: DJANGO_PROFILE, errLines: [] });
  });

  test("manage py without pytest config runs django tests", () => {
    const { outLines } = scanRepo({ "manage.py": "import sys\n", "setup.cfg": "[flake8]\n" });

    assert.deepEqual(outLines, [
      "files 2",
      "langs cfg 1, py 1",
      "manifest manage.py python",
      "  test python manage.py test (manage.py:1)",
      "manifest setup.cfg python",
    ]);
  });

  test("node ts profile", () => {
    const packageJson = [
      "{",
      '  "name": "web",',
      '  "scripts": {',
      '    "build": "tsc -b",',
      '    "test": "vitest run",',
      '    "lint": "eslint .",',
      '    "typecheck": "tsc --noEmit"',
      "  }",
      "}",
      "",
    ].join("\n");

    const profile = scanRepo({
      "package.json": packageJson,
      "pnpm-lock.yaml": "lockfileVersion: '9.0'\n",
      "src/a.ts": "export const a = 1\n",
      "src/b.ts": "export const b = 2\n",
    });

    assert.deepEqual(profile, {
      code: 0,
      outLines: [
        "files 4",
        "langs ts 2, json 1, yaml 1",
        "manifest package.json node",
        "  test pnpm test (package.json:5)",
        "  lint pnpm run lint (package.json:6)",
        "  types pnpm run typecheck (package.json:7)",
      ],
      errLines: [],
    });
  });

  test("go profile", () => {
    const { outLines } = scanRepo({ "go.mod": GO_MOD, "main.go": "package main\n" });

    assert.deepEqual(outLines, ["files 2", "langs go 1, mod 1", ...GO_PROFILE]);
  });

  test("rust and make profile", () => {
    const { outLines } = scanRepo({
      "Cargo.toml": '[workspace]\nmembers = ["core"]\n\n[package]\nname = "app"\n',
      Makefile: "build:\n\tcargo build\nlint:\n\tcargo clippy\ntest:\n\tcargo test\n",
    });

    assert.deepEqual(outLines, [
      "files 2",
      "langs toml 1",
      "manifest Cargo.toml rust",
      "  test cargo test (Cargo.toml:4)",
      "  lint cargo clippy (Cargo.toml:4)",
      "manifest Makefile make",
      "  test make test (Makefile:5)",
      "  lint make lint (Makefile:3)",
    ]);
  });

  test("monorepo profile", () => {
    const { outLines } = scanRepo({
      "pnpm-lock.yaml": "lockfileVersion: '9.0'\n",
      "web/package.json":
        '{\n  "scripts": {\n    "test": "jest",\n    "lint": "eslint ."\n  }\n}\n',
      "web/yarn.lock": "# yarn lockfile v1\n",
      "services/api/pyproject.toml": "[tool.pytest.ini_options]\naddopts = '-q'\n",
    });

    assert.deepEqual(outLines, [
      "files 4",
      "langs json 1, lock 1, toml 1, yaml 1",
      "manifest web/package.json node",
      "  test yarn test (web/package.json:3)",
      "  lint yarn lint (web/package.json:4)",
      "manifest services/api/pyproject.toml python",
      "  test pytest (services/api/pyproject.toml:1)",
    ]);
  });

  test("no manifest profile", () => {
    assert.deepEqual(scanRepo({ "README.md": "# Notes\n", "notes.txt": "todo\n" }), {
      code: 0,
      outLines: ["files 2", "langs md 1, txt 1", "manifests none"],
      errLines: [],
    });
  });

  test("control characters in paths are escaped", () => {
    const { outLines } = scanRepo({ "bad\nmanifest fake node/package.json": "{}" });

    assert.deepEqual(outLines, [
      "files 1",
      "langs json 1",
      "manifest bad\\nmanifest fake node/package.json node",
    ]);
  });

  test("runs are identical", () => {
    const { root } = makeRepo(DJANGO_FILES);

    const first = scanProcess(root);
    const second = scanProcess(root);

    assert.deepEqual([first.status, first.stdout], [0, stdoutOf(DJANGO_PROFILE)]);
    assert.deepEqual([second.status, second.stdout], [first.status, first.stdout]);
  });
});

describe("UnparsedTest", () => {
  test("malformed manifests are unparsed", () => {
    const { code, outLines } = scanRepo({
      "package.json": '{"scripts": {"test": }\n',
      "pyproject.toml": "[tool.ruff\n",
      "go.mod": GO_MOD,
    });

    assert.equal(code, 0);
    assert.deepEqual(outLines.slice(0, 5), [
      "files 3",
      "langs json 1, mod 1, toml 1",
      ...GO_PROFILE,
    ]);
    assert.match(outLines[5]!, /^unparsed package\.json invalid json: \S/);
    assert.equal(
      outLines[6],
      "unparsed pyproject.toml invalid toml: expected ']' after a table name (at line 1)",
    );
    assert.equal(outLines.length, 7);
  });

  test("binary undecodable and oversized are unparsed", () => {
    const header = "[tool.ruff]\n";

    const profile = scanRepo({
      "package.json": '{"name": "x"\u0000}',
      Makefile: bytes("test:\n\t", 0xff, 0x0a),
      "pyproject.toml": "#".repeat(MAX_MANIFEST_BYTES + 1),
      "ok/pyproject.toml": header + "#".repeat(MAX_MANIFEST_BYTES - header.length),
    });

    assert.deepEqual(profile, {
      code: 0,
      outLines: [
        "files 4",
        "langs toml 2, json 1",
        "manifest ok/pyproject.toml python",
        "  lint ruff check . (ok/pyproject.toml:1)",
        "unparsed Makefile not utf-8",
        "unparsed package.json binary content",
        "unparsed pyproject.toml over 1 MB",
      ],
      errLines: [],
    });
  });

  test("deep nesting is unparsed", () => {
    const depth = 100_000;

    const profile = scanRepo({
      "package.json": "[".repeat(depth) + "]".repeat(depth),
      "pyproject.toml": `a = ${"{b = ".repeat(depth)}1${"}".repeat(depth)}\n`,
    });

    assert.deepEqual(profile, {
      code: 0,
      outLines: [
        "files 2",
        "langs json 1, toml 1",
        "unparsed package.json nesting too deep",
        "unparsed pyproject.toml nesting too deep",
      ],
      errLines: [],
    });
  });

  test("non regular files are never read", () => {
    const outside = tempDir();
    writeFiles(outside, {
      "pyproject.toml": "[tool.pytest.ini_options]\n",
      "package.json": '{"scripts": {"test": "jest"}}',
    });
    const { root, git } = makeRepo({ Makefile: "test:\n", "sub/package.json": "{}" });
    symlinkSync("/dev/zero", join(root, "package.json"));
    symlinkSync(join(outside, "pyproject.toml"), join(root, "pyproject.toml"));
    git("add", "package.json", "pyproject.toml");
    rmSync(join(root, "Makefile"));
    execFileSync("mkfifo", [join(root, "Makefile")]);
    rmSync(join(root, "sub"), { recursive: true });
    symlinkSync(outside, join(root, "sub"));

    const started = performance.now();
    const result = scanProcess(root);
    const elapsedMs = performance.now() - started;

    assert.deepEqual(
      [result.status, result.stdout],
      [
        0,
        stdoutOf([
          "files 4",
          "langs json 2, toml 1",
          "unparsed Makefile not a regular file",
          "unparsed package.json not a regular file",
          "unparsed pyproject.toml not a regular file",
          "unparsed sub/package.json behind a symlink",
        ]),
      ],
    );
    assert.ok(elapsedMs <= WALL_BUDGET_MS, `scan took ${elapsedMs} ms`);
  });

  test("tracked manifest missing from worktree is unreadable", () => {
    const { root } = makeRepo({ "package.json": "{}", "go.mod": GO_MOD });
    rmSync(join(root, "package.json"));

    assert.deepEqual(scan(root), {
      code: 0,
      outLines: [
        "files 2",
        "langs json 1, mod 1",
        ...GO_PROFILE,
        "unparsed package.json unreadable",
      ],
      errLines: [],
    });
  });
});

describe("CapTest", () => {
  test("depth order keeps root manifest", () => {
    const packages = Object.fromEntries(
      Array.from({ length: 599 }, (_, index) => [`pkg/p${index}/package.json`, "{}"]),
    );

    const { outLines } = scanRepo({ "pyproject.toml": "[tool.mypy]\n", ...packages });

    assert.deepEqual(outLines.slice(2, 4), [
      "manifest pyproject.toml python",
      "  types mypy . (pyproject.toml:1)",
    ]);
    assert.equal(outLines.filter((line) => line.startsWith("manifest ")).length, 500);
    assert.equal(outLines.at(-1), "skipped 100 manifests over 500");
  });

  test("prose cap and order", () => {
    const readmes = Object.fromEntries(
      Array.from({ length: 600 }, (_, index) => [`docs/d${index}/README.md`, "Run `pytest -q`.\n"]),
    );

    const { outLines } = scanRepo({ "pyproject.toml": "[tool.mypy]\n", ...readmes });

    assert.deepEqual(outLines, [
      "files 601",
      "langs md 600, toml 1",
      "manifest pyproject.toml python",
      "  types mypy . (pyproject.toml:1)",
      "prose pytest -q (docs/d0/README.md:1) unverified",
      "skipped 500 prose over 100",
    ]);
  });
});

describe("ProseTest", () => {
  test("prose command is unverified", () => {
    const profile = scanRepo({
      "README.md": "# Tool\nEdit `config.yaml` or `makefile`.\nRun `npm test` first.\n",
    });

    assert.deepEqual(profile, {
      code: 0,
      outLines: [
        "files 1",
        "langs md 1",
        "manifests none",
        "prose npm test (README.md:3) unverified",
      ],
      errLines: [],
    });
  });

  test("prose kind follows the command", () => {
    const content = "`mypy src` `npx tsc --noEmit` `ruff check .` `go vet ./...` `uv run pytest`\n";

    assert.deepEqual(proseCommands("CLAUDE.md", Buffer.from(content)), [
      { kind: "types", cmd: "mypy src", source: "CLAUDE.md:1", proven: false },
      { kind: "types", cmd: "npx tsc --noEmit", source: "CLAUDE.md:1", proven: false },
      { kind: "lint", cmd: "ruff check .", source: "CLAUDE.md:1", proven: false },
      { kind: "lint", cmd: "go vet ./...", source: "CLAUDE.md:1", proven: false },
      { kind: "test", cmd: "uv run pytest", source: "CLAUDE.md:1", proven: false },
    ]);
  });
});

describe("GitFailureTest", () => {
  test("not a repo missing git and git timeout exit 2", () => {
    const { root } = makeRepo({ "go.mod": GO_MOD });
    const plain = tempDir();
    const emptyBin = tempDir();
    const slowBin = tempDir();
    writeFileSync(join(slowBin, "git"), "#!/bin/sh\nexec sleep 5\n");
    chmodSync(join(slowBin, "git"), 0o755);

    const notARepo = scan(plain);
    const missingGit = withPath(emptyBin, () => scan(root));
    const slowGit = withPath(`${slowBin}:/bin`, () => scan(root, SHORT_GIT_TIMEOUT_MS));

    assert.deepEqual(notARepo, {
      code: 2,
      outLines: [],
      errLines: [`error: not a git repository: ${plain}`],
    });
    assert.deepEqual(missingGit, { code: 2, outLines: [], errLines: ["error: git not found"] });
    assert.deepEqual(slowGit, {
      code: 2,
      outLines: [],
      errLines: ["error: git ls-files timed out"],
    });
  });
});

describe("PerformanceTest", () => {
  test("scan 10000 files p95", (t) => {
    const manifests = Object.fromEntries(
      Array.from({ length: 20 }, (_, index) => [
        `svc${index}/pyproject.toml`,
        "[tool.pytest.ini_options]\n",
      ]),
    );
    const sources = Object.fromEntries(
      Array.from({ length: 9_980 }, (_, index) => [
        `src/m${Math.floor(index / 100)}/f${index}.py`,
        "x = 1\n",
      ]),
    );
    const { root } = makeRepo({ ...manifests, ...sources });

    const durationsMs = Array.from({ length: P95_RUNS }, () => {
      const started = performance.now();
      const result = scanProcess(root);
      const durationMs = performance.now() - started;
      assert.equal(result.status, 0);
      assert.ok(result.stdout.startsWith("files 10000\nlangs py 9980, toml 20\n"), result.stdout);
      return durationMs;
    });
    const p95Ms = durationsMs.toSorted((a, b) => a - b)[P95_RANK - 1]!;

    t.diagnostic(`p95 ${Math.round(p95Ms)} ms over ${P95_RUNS} runs`);
    assert.ok(p95Ms <= WALL_BUDGET_MS, `p95 ${p95Ms} ms`);
  });
});

test("redefinition is refused", () => {
  const profile = scanRepo({
    "pyproject.toml": "[tool.ruff]\nline-length = 100\n[tool.ruff]\nline-length = 80\n",
  });

  assert.deepEqual(profile, {
    code: 0,
    outLines: [
      "files 1",
      "langs toml 1",
      "unparsed pyproject.toml invalid toml: table redefined (at line 3)",
    ],
    errLines: [],
  });
});

test("package scripts prototype keys give no fact", () => {
  const prototypeKeys = Object.getOwnPropertyNames(Object.prototype);

  const profile = scanRepo({
    "package.json":
      '{"scripts": {"__proto__": {"test": "jest", "lint": "eslint ."}, "constructor": {"typecheck": "tsc"}}}',
    "second/package.json": '{"scripts": {"build": "tsc -b"}}',
  });

  assert.deepEqual(profile, {
    code: 0,
    outLines: [
      "files 2",
      "langs json 2",
      "manifest package.json node",
      "manifest second/package.json node",
    ],
    errLines: [],
  });
  assert.deepEqual(Object.getOwnPropertyNames(Object.prototype), prototypeKeys);
});

test("invalid utf-8 or nul is unparsed", () => {
  const profile = scanRepo({
    "pyproject.toml": bytes("[tool.ruff]\n", 0xff),
    "sub/pyproject.toml": bytes("[tool.ruff]\n", 0x00),
  });

  assert.deepEqual(profile, {
    code: 0,
    outLines: [
      "files 2",
      "langs toml 2",
      "unparsed pyproject.toml not utf-8",
      "unparsed sub/pyproject.toml binary content",
    ],
    errLines: [],
  });
});

test("tracked path that is not utf-8 is never read", () => {
  const lossyDirectory = "b\uFFFD";
  const { root, git } = makeRepo({
    [`${lossyDirectory}/package.json`]: '{"scripts": {"test": "jest"}}',
  });
  const blob = git("rev-parse", `:${lossyDirectory}/package.json`);
  execFileSync("git", ["-C", root, "update-index", "--index-info"], {
    input: bytes(`100644 ${blob}\tb`, 0xff, ...Buffer.from("/package.json\n")),
    env: { ...process.env, ...GIT_ENV },
  });

  assert.deepEqual(scan(root), {
    code: 0,
    outLines: [
      "files 2",
      "langs json 2",
      `unparsed ${lossyDirectory}/package.json path not utf-8`,
      `unparsed ${lossyDirectory}/package.json path not utf-8`,
    ],
    errLines: [],
  });
});

test("exit codes", () => {
  const { root } = makeRepo({ "go.mod": GO_MOD });
  const plain = tempDir();

  const repo = scanProcess(root);
  const notARepo = scanProcess(plain);
  const noArguments = runNode(STACK_SCRIPT, []);

  assert.deepEqual(repo, {
    status: 0,
    stdout: stdoutOf(["files 1", "langs mod 1", ...GO_PROFILE]),
    stderr: "",
  });
  assert.deepEqual(notARepo, {
    status: 2,
    stdout: "",
    stderr: `error: not a git repository: ${plain}\n`,
  });
  assert.deepEqual(noArguments, { status: 2, stdout: "", stderr: "usage: stack.ts ROOT\n" });
});

test("git listing over the output buffer exits 2", () => {
  const { root } = makeRepo({ "go.mod": GO_MOD });
  const floodBin = tempDir();
  writeFileSync(
    join(floodBin, "git"),
    `#!/bin/sh\nexec head -c ${GIT_LISTING_OVER_BUFFER_BYTES} /dev/zero\n`,
  );
  chmodSync(join(floodBin, "git"), 0o755);

  const flooded = withPath(`${floodBin}:/usr/bin:/bin`, () => scan(root));

  assert.deepEqual(flooded, {
    code: 2,
    outLines: [],
    errLines: ["error: git ls-files output over 64 MiB"],
  });
});
