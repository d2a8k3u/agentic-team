import { runCli } from "./cli.ts";
import { main, readCandidates } from "./retro_shell.ts";

runCli((argv, io) => main(argv, { ...io, input: readCandidates }));
