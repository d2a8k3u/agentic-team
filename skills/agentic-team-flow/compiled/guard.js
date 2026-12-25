import { writeSync } from "node:fs";
import { drain, readUpTo } from "./atomic_file.js";
import { failureReply, HOOK_INPUT_MAX_BYTES, replyTo } from "./guard_shell.js";
import { isSystemError } from "./paths.js";
const STDIN = 0;
const STDOUT = 1;
const STDERR = 2;
const PROJECT_DIR_ENV = "CLAUDE_PROJECT_DIR";
function hookReply() {
    try {
        const bytes = readUpTo(STDIN, HOOK_INPUT_MAX_BYTES + 1);
        if (bytes.length > HOOK_INPUT_MAX_BYTES)
            drainWhileReadable(STDIN);
        return replyTo(bytes, process.env[PROJECT_DIR_ENV] ?? process.cwd(), new Date());
    }
    catch (error) {
        return failureReply(error);
    }
}
function drainWhileReadable(descriptor) {
    try {
        drain(descriptor);
    }
    catch (error) {
        if (!isSystemError(error))
            throw error;
    }
}
function writeAll(descriptor, text) {
    const bytes = Buffer.from(text, "utf8");
    let written = 0;
    while (written < bytes.length)
        written += writeSync(descriptor, bytes, written);
}
const reply = hookReply();
writeAll(STDOUT, reply.out);
writeAll(STDERR, reply.err);
