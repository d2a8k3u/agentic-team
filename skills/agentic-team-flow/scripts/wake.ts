import { watch } from "./wake_shell.ts";

await watch(process.cwd(), process.argv[2]);
