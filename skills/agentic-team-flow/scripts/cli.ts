export interface CliIo {
  now(): Date;
  out(line: string): void;
  err(line: string): void;
}

export type CliMain = (argv: readonly string[], io: CliIo) => number;

export const processIo: CliIo = {
  now: () => new Date(),
  out: (line) => {
    process.stdout.write(`${line}\n`);
  },
  err: (line) => {
    process.stderr.write(`${line}\n`);
  },
};

export function runCli(main: CliMain): void {
  process.exitCode = main(process.argv.slice(2), processIo);
}
