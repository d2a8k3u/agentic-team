import { runCli } from "./cli.ts";
import { main, readFailureText } from "./tick_shell.ts";

runCli((argv, io) => main(argv, { ...io, input: readFailureText }));
