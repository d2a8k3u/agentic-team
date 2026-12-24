import { copyFileSync, mkdirSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { STATUS_LINE_SHIM, shimSource } from "../skills/agentic-team-flow/scripts/usage_core.ts";
import { runNode, tempDir } from "./support.ts";

const REPO = join(import.meta.dirname, "..");
const SKILL_PATH = join("skills", "agentic-team-flow");
const REPO_SCRIPTS = join(REPO, SKILL_PATH, "scripts");

export interface Plugin {
  readonly root: string;
  readonly plugin: string;
  readonly skillDir: string;
  readonly statusLineScript: string;
  readonly hook: string;
  readonly projectDir: string;
  readonly dataDir: string;
  readonly shim: string;
  readonly shimSource: string;
}

export function pluginCopy(): Plugin {
  const root = tempDir();
  const plugin = join(root, "plugin");
  const skillDir = join(plugin, SKILL_PATH);
  const scripts = join(skillDir, "scripts");
  const statusLineScript = join(scripts, "statusline.ts");
  mkdirSync(scripts, { recursive: true });
  for (const name of readdirSync(REPO_SCRIPTS)) {
    if (name.endsWith(".ts") || name === "package.json") {
      copyFileSync(join(REPO_SCRIPTS, name), join(scripts, name));
    }
  }
  const dataDir = join(tempDir(), "data", "agentic-team-marketplace");
  return {
    root,
    plugin,
    skillDir,
    statusLineScript,
    hook: join(scripts, "statusline_shim.ts"),
    projectDir: tempDir(),
    dataDir,
    shim: join(dataDir, STATUS_LINE_SHIM),
    shimSource: shimSource(pathToFileURL(statusLineScript).href, skillDir),
  };
}

export function hookEnv(copy: Plugin): { CLAUDE_PLUGIN_DATA: string; CLAUDE_PROJECT_DIR: string } {
  return { CLAUDE_PLUGIN_DATA: copy.dataDir, CLAUDE_PROJECT_DIR: copy.projectDir };
}

export function pluginInsideProjectEnv(copy: Plugin): Record<string, string> {
  return { ...hookEnv(copy), CLAUDE_PROJECT_DIR: copy.root };
}

export function runHook(
  copy: Plugin,
  env: Record<string, string> = hookEnv(copy),
  cwd: string = copy.projectDir,
): { status: number | null; stdout: string; stderr: string } {
  return runNode(copy.hook, [], { cwd, env: { PATH: process.env.PATH, ...env } });
}
