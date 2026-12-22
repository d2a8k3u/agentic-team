export interface CliIo {
  now(): Date;
  out(line: string): void;
  err(line: string): void;
}

export type CliMain = (argv: readonly string[], io: CliIo) => number | Promise<number>;

const HELP_FLAGS: ReadonlySet<string> = new Set(["-h", "--help"]);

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

export async function runCli(main: CliMain): Promise<void> {
  process.exitCode = await main(process.argv.slice(2), processIo);
}
