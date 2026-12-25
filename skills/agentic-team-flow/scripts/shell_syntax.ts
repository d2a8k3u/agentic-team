import { spawnSync } from "node:child_process";
import { isSystemError } from "./paths.ts";

const ABSENT_CODE = "ENOENT";
const SYNTAX_CHECK_TIMEOUT_MS = 10_000;
const SYNTAX_CHECKS: readonly SyntaxCheck[] = [
  { shell: "bash", parseOnlyFlags: ["-n"] },
  { shell: "zsh", parseOnlyFlags: ["-fn"] },
];

type SyntaxVerdict = "complete" | "refused" | "not-installed";

interface SyntaxCheck {
  readonly shell: string;
  readonly parseOnlyFlags: readonly string[];
}

export function parsesAsShell(command: string): boolean {
  const verdicts = SYNTAX_CHECKS.map((check) => syntaxVerdict(check, command)).filter(
    (verdict) => verdict !== "not-installed",
  );
  if (verdicts.length === 0) throw new Error("no shell is installed to check the command with");
  return verdicts.every((verdict) => verdict === "complete");
}

function syntaxVerdict({ shell, parseOnlyFlags }: SyntaxCheck, command: string): SyntaxVerdict {
  const { error, status } = spawnSync(shell, parseOnlyFlags, {
    input: command,
    shell: false,
    stdio: ["pipe", "ignore", "ignore"],
    timeout: SYNTAX_CHECK_TIMEOUT_MS,
  });
  if (isSystemError(error) && error.code === ABSENT_CODE) return "not-installed";
  if (error !== undefined) throw error;
  return status === 0 ? "complete" : "refused";
}
