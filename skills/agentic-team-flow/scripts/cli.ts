import { randomBytes } from "node:crypto";

export interface CliIo {
  now(): Date;
  out(line: string): void;
  err(line: string): void;
}

export type CliMain = (argv: readonly string[], io: CliIo) => number | Promise<number>;

const HELP_FLAGS: ReadonlySet<string> = new Set(["-h", "--help"]);
const HEREDOC_PREFIX = "TICK_EOF_";
const HEREDOC_TOKEN_BYTES = 8;

export const processIo: CliIo = {
  now: () => new Date(),
  out: (line) => {
    process.stdout.write(`${line}\n`);
  },
  err: (line) => {
    process.stderr.write(`${line}\n`);
  },
};

export function wantsHelp(argv: readonly string[]): boolean {
  return argv.some((arg) => HELP_FLAGS.has(arg));
}

export function heredocWord(): string {
  return `${HEREDOC_PREFIX}${randomBytes(HEREDOC_TOKEN_BYTES).toString("hex")}`;
}

export async function runCli(main: CliMain): Promise<void> {
  process.exitCode = await main(process.argv.slice(2), processIo);
}
