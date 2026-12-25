import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after } from "node:test";
import type { CliIo } from "../skills/agentic-team-flow/scripts/cli.ts";

const CHILD_TIMEOUT_MS = 60_000;

export const GIT_ENV = {
  GIT_AUTHOR_NAME: "Test",
  GIT_AUTHOR_EMAIL: "test@example.com",
  GIT_COMMITTER_NAME: "Test",
  GIT_COMMITTER_EMAIL: "test@example.com",
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_CONFIG_NOSYSTEM: "1",
};

const tempDirs: string[] = [];

after(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

export function tempDir(parent: string = tmpdir()): string {
  const dir = realpathSync(mkdtempSync(join(parent, "agentic-team-")));
  tempDirs.push(dir);
  return dir;
}

export function runNode(
  script: string,
  args: readonly string[],
  options: { cwd?: string; env?: NodeJS.ProcessEnv; input?: string } = {},
): { status: number | null; stdout: string; stderr: string } {
  const { status, stdout, stderr, error } = spawnSync(process.execPath, [script, ...args], {
    ...options,
    encoding: "utf8",
    timeout: CHILD_TIMEOUT_MS,
  });
  if (error) throw error;
  return { status, stdout, stderr };
}

export function memoryIo(now: Date): { io: CliIo; outLines: string[]; errLines: string[] } {
  const outLines: string[] = [];
  const errLines: string[] = [];
  const io: CliIo = {
    now: () => new Date(now),
    out: (line) => {
      outLines.push(line);
    },
    err: (line) => {
      errLines.push(line);
    },
  };
  return { io, outLines, errLines };
}

export function gitRepo(dir: string): (...args: string[]) => string {
  const git = (...args: string[]): string =>
    execFileSync("git", ["-C", dir, ...args], {
      env: { ...process.env, ...GIT_ENV },
      encoding: "utf8",
      stdio: "pipe",
      timeout: CHILD_TIMEOUT_MS,
    }).trim();
  git("init", "--quiet", "--initial-branch", "main");
  return git;
}
