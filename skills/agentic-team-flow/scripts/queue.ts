import { runCli } from "./cli.ts";
import { main, readSteerText } from "./queue_cli.ts";

runCli((argv, io) => main(argv, { ...io, input: readSteerText }));
